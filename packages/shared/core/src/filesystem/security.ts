import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { hasSuspiciousWindowsPathPattern } from '../permissions/filesystem.js';
import { collectShellRestrictionCommands, parseShellCommand } from '../shell-ast.js';
import { splitLiteralBash } from '../shell/bashReadOnly.js';
import {
  isProtectedDirectoryCreation, isProtectedWriteTarget,
} from './protected-paths.js';

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'DANGEROUS';

export interface SecurityAuditResult {
  allowed: boolean;
  riskLevel: RiskLevel;
  reason?: string;
  suggestion?: string;
}

/**
 * Mature Security Engine - Inspired by Claude Code
 * Responsible for path validation and command auditing.
 */
/** Host filesystem evidence for permission path resolution. The
 * default is the real filesystem; a host may supply its own view
 * (for example a case-insensitive volume) — model input never can. */
export interface SecurityPathFs {
  realpath(target: string): Promise<string>;
  lstat(target: string): Promise<{
    dev: number; ino: number; nlink: number;
    isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean;
  }>;
}

export class SecurityEngine {
  private workspaceRoot: string;
  private readonly pathFs: SecurityPathFs;

  constructor(workspaceRoot: string = process.cwd(), private readonly additionalWorkingDirectories: readonly string[] = [],
    private readonly authorizeExactExternalTarget?: (lexical: string, resolved: string) => boolean,
    pathFs?: SecurityPathFs) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.pathFs = pathFs ?? fs;
  }

  /**
   * Validates if a path is within the workspace boundary.
   * Prevents path traversal attacks.
   */
  public validatePath(targetPath: string): { isValid: boolean; resolvedPath: string } {
    const absolutePath = path.resolve(this.workspaceRoot, targetPath);
    const relative = path.relative(this.workspaceRoot, absolutePath);
    const isValid = relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
    
    return {
      isValid,
      resolvedPath: absolutePath
    };
  }

  /** Resolve an existing path or a new file path while enforcing the real workspace boundary. */
  public async resolveWorkspacePath(targetPath: string): Promise<string> {
    if (!targetPath.trim()) throw new Error('Path must not be empty');
    const workspace = await this.pathFs.realpath(this.workspaceRoot);
    const lexical = path.resolve(workspace, targetPath);
    const inside = (root: string, candidate: string) => {
      const relative = path.relative(root, candidate);
      return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    };
    // Additional roots are already canonical, explicitly authorized by the
    // Host. A root replaced by a symlink must not inherit its old grant.
    const roots = [workspace];
    for (const candidate of this.additionalWorkingDirectories) {
      if (!path.isAbsolute(candidate) || candidate === path.parse(candidate).root) continue;
      try {
        if (await this.pathFs.realpath(candidate) === candidate && (await this.pathFs.lstat(candidate)).isDirectory()) roots.push(candidate);
      } catch { /* Missing or inaccessible roots grant nothing. */ }
    }
    const root = roots.find(candidate => inside(candidate, lexical));
    if (!root && !this.authorizeExactExternalTarget) throw new Error(`Access denied: path is outside workspace (${targetPath})`);

    const resolved = await this.resolvePathForPermissionCheck(lexical);
    if (!root) {
      if (lexical === resolved && this.authorizeExactExternalTarget?.(lexical, resolved)) return resolved;
      throw new Error(`Access denied: path is outside workspace (${targetPath})`);
    }
    if (!inside(root, resolved)) throw new Error(`Access denied: path resolves outside workspace (${targetPath})`);
    return resolved;
  }

  /** Metadata-only path evidence; this is not permission to open or mutate it.
   * Never probe UNC or ambiguous Windows paths while preparing an approval.
   */
  public async resolvePathForPermissionCheck(targetPath: string): Promise<string> {
    if (!targetPath.trim() || targetPath.includes('\0') || hasSuspiciousWindowsPathPattern(targetPath) ||
        targetPath.startsWith('//') || targetPath.startsWith('\\\\')) throw new Error('Unsafe filesystem path.');
    const lexical = path.resolve(await this.pathFs.realpath(this.workspaceRoot), targetPath);
    let ancestor = lexical;
    const suffix: string[] = [];
    while (true) {
      try {
        const realAncestor = await this.pathFs.realpath(ancestor);
        return path.resolve(realAncestor, ...suffix.reverse());
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        // A dangling symlink is not proof of a new file at the lexical path.
        try {
          if ((await this.pathFs.lstat(ancestor)).isSymbolicLink()) throw new Error('Cannot resolve dangling symlink.');
        } catch (failure) {
          if ((failure as NodeJS.ErrnoException).code !== 'ENOENT') throw failure;
        }
        const parent = path.dirname(ancestor);
        if (parent === ancestor) throw error;
        suffix.push(path.basename(ancestor));
        ancestor = parent;
      }
    }
  }

  /** Keep common credential files out of model-visible file and search results. */
  public async resolveReadablePath(targetPath: string): Promise<string> {
    const resolved = await this.resolveWorkspacePath(targetPath);
    this.assertReadablePath(resolved);
    return resolved;
  }

  /** Check credential exposure without reading file contents. */
  public assertReadablePath(resolved: string): void {
    const segments = resolved.split(path.sep).map((part) => part.toLowerCase());
    const base = segments.at(-1) ?? '';
    const sensitiveDirectory = segments.some((part) => ['.ssh', '.aws', '.azure', '.gnupg'].includes(part));
    const envSecret = /^\.env(?:\..+)?$/.test(base) && !/^\.env\.(?:example|sample|template)$/.test(base);
    const keyMaterial = /^(?:id_rsa|id_ed25519|id_ecdsa|credentials\.json|secrets?\.json|service-account.*\.json)$/.test(base)
      || /\.(?:pem|p12|pfx|key)$/.test(base);
    if (sensitiveDirectory || envSecret || keyMaterial) {
      throw new Error(`Access denied: credential-like file is not exposed to the model (${resolved})`);
    }
  }

  /** Explicit pathspec-only git diff; no revisions, options, globbing, or
   * shell operators. The execution boundary checks resolved credential paths. */
  public environmentTemplateDiffPaths(command: string): string[] {
    const parsed = parseShellCommand(command);
    if (parsed.type !== 'command') return [];
    const [git, diff, separator, ...paths] = parsed.words;
    if (git !== 'git' || diff !== 'diff' || separator !== '--' || !paths.length) return [];
    if (paths.some(arg => !/^[a-zA-Z0-9_./-]+$/.test(arg) || arg.startsWith('/') ||
        arg.split('/').includes('..') || arg.startsWith('-'))) return [];
    const templates = paths.filter(arg => /^(?:[a-zA-Z0-9_.-]+\/)*\.env\.(?:example|sample|template)$/i.test(arg) &&
      !arg.split('/').slice(0,-1).some(part => /\.env/i.test(part)));
    if (paths.some(arg => /\.env/i.test(arg) && !templates.includes(arg))) return [];
    return templates;
  }

  /**
   * Literal shell write targets that hit a protected path (docs/specs/permissions-and-approval.md): the same `.git`/`.ocean` segment rule and the same
   * root-only `.ocean/launch.json` exemption as the file tools, so
   * shell cannot bypass what the checkpoint layer refuses. Nested
   * literal shells (`bash -c '…'`, `eval …`), assignment and wrapper
   * prefixes (`FOO=1 bash -c '…'`, `env FOO=1 tee …`, `sudo …`,
   * `xargs …`, `time …`, `flock FILE …`, `watch …`,
   * `script -qc '…'`, `busybox …`) and the write forms
   * below are unwrapped and judged where they land. Only literal
   * targets are classified; dynamic targets (variables, globs,
   * substitutions, interpreter code, archive contents) stay with
   * approval/classifier/sandbox and are never claimed as blocked
   * here. Version-control commands maintaining their own `.git` are
   * not write forms of this audit, except literal forms that name a
   * protected file directly (`git config --file …`, restore/rm/mv
   * pathspecs, init/clone/worktree targets).
   */
  public protectedShellWriteTargets(
    command: string,
    initialDir: string = this.workspaceRoot,
    depth = 0,
  ): string[] {
    const roots = [this.workspaceRoot, ...this.additionalWorkingDirectories];
    const blocked: string[] = [];
    const dynamic = (target: string): boolean =>
      !target || target === '/dev/null' || /[$`*?[\]{}~]/.test(target);
    const check = (target: string, effectiveDir: string,
      kind: 'file' | 'dir-create' | 'dir-write' = 'file') => {
      if (dynamic(target)) return;
      const absolute = path.resolve(effectiveDir, target);
      const hit = kind === 'dir-create'
        ? isProtectedDirectoryCreation(absolute, roots)
        : kind === 'dir-write'
          ? isProtectedWriteTarget(path.join(absolute, '.ocean-probe'), roots)
          : isProtectedWriteTarget(absolute, roots);
      if (hit) blocked.push(target);
    };
    /** Destination-directory forms (`cp -t DIR src…`, `tar -C DIR`):
     * the file that lands is DIR/basename(src), so copying a literal
     * launch.json into the root `.ocean` stays exempt while any other
     * name landing there blocks. Unknown contents (archives) judge
     * the directory itself. */
    const checkDestDir = (dir: string, effectiveDir: string,
      sources: readonly string[] = []) => {
      if (dynamic(dir)) return;
      const literal = sources.filter(source => !dynamic(source));
      if (!literal.length) { check(dir, effectiveDir, 'dir-write'); return; }
      for (const source of literal) {
        check(path.join(dir, path.basename(source)), effectiveDir);
      }
    };
    // Redirect targets, including forms the literal segment parser
    // refuses (write redirects end literal parsing by design). The scan
    // is quote-aware so quoted text mentioning a redirect is not a
    // write, and tracks a literal `cd` per compound part so
    // `cd .ocean && echo x > settings.json` resolves where it lands.
    // `>|`, `&>`, `>&file` are file writes; `>&1`/`>&-` are not.
    {
      let dir = initialDir;
      let quote = '';
      for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        if (quote) {
          if (ch === quote) quote = '';
          continue;
        }
        if (ch === "'" || ch === '"') { quote = ch; continue; }
        if (ch === '\\') { i++; continue; }
        const cd = /^(?:^|[;&|(]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)\s*(?:&&|;|\|\|)/.exec(command.slice(Math.max(0, i - 1)));
        if (cd && (i === 0 || /[;&|(]/.test(command[i - 1]))) {
          const target = cd[1].replace(/^["']|["']$/g, '');
          if (!dynamic(target)) dir = path.resolve(dir, target);
        }
        if (ch !== '>') continue;
        let j = i + 1;
        if (command[j] === '>') j++;
        if (command[j] === '|') j++; // >| clobber redirect
        if (command[j] === '&') {
          const after = command[j + 1] ?? '';
          if (/[0-9-]/.test(after)) continue; // fd duplication
          j++; // >&file writes the file
        }
        while (command[j] === ' ' || command[j] === '\t') j++;
        const targetMatch = /^("[^"]+"|'[^']+'|[^\s;&|<>]+)/.exec(command.slice(j));
        if (targetMatch) {
          check(targetMatch[1].replace(/^["']|["']$/g, ''), dir);
          i = j + targetMatch[1].length - 1;
        }
      }
    }
    if (depth > 4) return blocked;
    // Literal segments first; AST-collected commands cover forms the
    // literal parser refuses (substitutions, nesting) for argv-based
    // write forms. Restriction-only: this never grants anything.
    // An assignment prefix (`FOO=1 bash -c '…'`) makes the literal
    // parser refuse the whole command and the AST form loses the
    // script's quoting, so strip segment-leading assignments and
    // retry: they only set the following command's environment.
    const stripAssignments = (text: string): string => {
      let result = '';
      let quote = '';
      let segmentStart = true;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
          result += ch;
          if (ch === quote) quote = '';
          continue;
        }
        if (segmentStart) {
          const rest = text.slice(i);
          const assignment = /^\s*[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&|()]*)\s+/
            .exec(rest);
          if (assignment) {
            i += assignment[0].length - 1;
            continue;
          }
          if (/\s/.test(ch)) { result += ch; continue; }
          segmentStart = false;
        }
        if (ch === "'" || ch === '"') quote = ch;
        if (ch === ';' || ch === '&' || ch === '|' || ch === '(') {
          segmentStart = true;
        }
        result += ch;
      }
      return result;
    };
    const literal = splitLiteralBash(command, true)
      ?? splitLiteralBash(stripAssignments(command), true);
    const astSegments = collectShellRestrictionCommands(command)
      .flatMap(text => {
        const parsed = parseShellCommand(text);
        return parsed.type === 'command'
          ? [{ text, words: parsed.words, operator: undefined as string | undefined }]
          : [];
      });
    const segments = literal
      ? [...literal, ...astSegments.filter(segment =>
        !literal.some(item => item.words.join('\0') === segment.words.join('\0')))]
      : astSegments;
    const exeName = (word: string): string =>
      path.posix.basename(word.replace(/\\/g, '/')).toLowerCase()
        .replace(/\.(?:exe|bat|cmd)$/, '');
    /** Unwrap assignment/`env`/`sudo`/`xargs`-style prefixes to the
     * real command, tracking a literal directory change
     * (`env -C DIR …`). Prefixes that run a literal script through a
     * shell (`flock FILE -c …`, `watch …`, `script -qc …`) return it
     * in `scripts` for the same audit; a prefix's own literal write
     * operand (lock file, timing/output log, typescript) returns in
     * `writes` and is judged like any other write target. */
    const unwrap = (words: readonly string[], dir: string):
      { words: string[]; dir: string; scripts: string[];
        writes: string[] } => {
      let rest = [...words];
      let effective = dir;
      const scripts: string[] = [];
      const writes: string[] = [];
      for (let guard = 0; guard < 8 && rest.length; guard++) {
        // Assignment prefix (`FOO=1 bash -c …`): the assignments set
        // the environment of the command that follows, they are not
        // the command. A bare assignment runs nothing.
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0])) {
          rest = rest.slice(1);
          continue;
        }
        const exe = exeName(rest[0]);
        const args = rest.slice(1);
        const skipOptions = (valueOptions: ReadonlySet<string>): string[] => {
          let index = 0;
          while (index < args.length) {
            const arg = args[index];
            if (arg === '--') { index++; break; }
            if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) { index++; continue; }
            if (!arg.startsWith('-') || arg === '-') break;
            const name = arg.split('=')[0];
            index += valueOptions.has(name) && !arg.includes('=') ? 2 : 1;
          }
          return args.slice(index);
        };
        if (exe === 'env') {
          let index = 0;
          while (index < args.length) {
            const arg = args[index];
            if (arg === '--') { index++; break; }
            if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) { index++; continue; }
            if (arg === '-C' || arg === '--chdir') {
              const target = args[index + 1];
              if (target && !dynamic(target)) {
                effective = path.resolve(effective, target);
              }
              index += 2; continue;
            }
            if (arg.startsWith('--chdir=')) {
              const target = arg.slice('--chdir='.length);
              if (!dynamic(target)) {
                effective = path.resolve(effective, target);
              }
              index++; continue;
            }
            if (arg === '-u' || arg === '--unset') { index += 2; continue; }
            if (arg.startsWith('-')) { index++; continue; }
            break;
          }
          rest = args.slice(index);
        } else if (exe === 'sudo' || exe === 'doas') {
          rest = skipOptions(new Set(['-u', '-g', '-h', '-p', '-C', '-T', '-t',
            '--user', '--group', '--host', '--prompt', '--chdir']));
        } else if (['command', 'builtin', 'exec', 'nohup', 'setsid']
          .includes(exe)) {
          rest = skipOptions(new Set());
        } else if (exe === 'nice') {
          rest = skipOptions(new Set(['-n', '--adjustment']));
        } else if (exe === 'stdbuf') {
          rest = skipOptions(new Set(['-i', '-o', '-e',
            '--input', '--output', '--error']));
        } else if (exe === 'timeout') {
          const after = skipOptions(new Set(['-k', '-s',
            '--kill-after', '--signal']));
          rest = after.slice(1); // duration operand
        } else if (exe === 'xargs') {
          rest = skipOptions(new Set(['-I', '-i', '-n', '-P', '-s', '-L',
            '-d', '-a', '-E', '--replace', '--max-args', '--max-procs',
            '--max-chars', '--max-lines', '--delimiter', '--arg-file',
            '--eof']));
          if (!rest.length) rest = ['echo'];
        } else if (exe === 'busybox') {
          // `busybox tee …` / `busybox sh -c …`: the applet is the
          // real command.
          rest = args[0] === '--' ? args.slice(1) : args;
        } else if (exe === 'time') {
          // Shell keyword and external timer alike: `time tee …`,
          // `time -p tee …`. An output log is its own write target
          // in every form: `-o FILE`, `-oFILE`, clustered `-poFILE`,
          // `--output FILE`, `--output=FILE`. A format (`-f FMT`,
          // `-fFMT`) consumes its value, so an `o` inside the format
          // string is not an output log.
          let index = 0;
          while (index < args.length) {
            const arg = args[index];
            if (arg === '--') { index++; break; }
            if (arg === '--output') {
              if (args[index + 1]) writes.push(args[index + 1]);
              index += 2; continue;
            }
            if (arg.startsWith('--output=')) {
              writes.push(arg.slice('--output='.length));
              index++; continue;
            }
            if (arg === '--format') { index += 2; continue; }
            if (arg.startsWith('--')) { index++; continue; }
            if (arg.startsWith('-') && arg !== '-') {
              const cluster = arg.slice(1);
              let consumedNext = false;
              for (let at = 0; at < cluster.length; at++) {
                const flag = cluster[at];
                if (flag !== 'o' && flag !== 'f') continue;
                const attached = cluster.slice(at + 1);
                const value = attached || args[index + 1];
                if (flag === 'o' && value) writes.push(value);
                consumedNext = !attached;
                break;
              }
              index += consumedNext ? 2 : 1;
              continue;
            }
            break;
          }
          rest = args.slice(index);
        } else if (exe === 'flock') {
          // `flock [opts] FILE command…` runs the command under a
          // lock on FILE (opened for writing); `flock FILE -c '…'`
          // runs the script through a shell.
          let index = 0;
          let script: string | undefined;
          while (index < args.length) {
            const arg = args[index];
            if (arg === '-c' || arg === '--command') {
              script = args[index + 1];
              index += 2; break;
            }
            if (arg.startsWith('--command=')) {
              script = arg.slice('--command='.length);
              index++; break;
            }
            if (['-w', '--timeout', '-E', '--conflict-exit-code']
              .includes(arg)) { index += 2; continue; }
            if (arg.startsWith('-') && arg !== '-') { index++; continue; }
            break;
          }
          if (script !== undefined) {
            scripts.push(script);
            rest = [];
          } else if (index < args.length) {
            // First operand is the lock file; the rest is the command
            // (or `-c script` after the lock file).
            writes.push(args[index]);
            const tail = args.slice(index + 1);
            if (tail[0] === '-c' || tail[0] === '--command') {
              if (tail[1]) scripts.push(tail[1]);
              rest = [];
            } else rest = tail;
          } else rest = [];
        } else if (exe === 'watch') {
          // `watch [opts] command…` re-runs the command through a
          // shell unless `--exec`/`-x` runs it directly.
          let index = 0;
          let exec = false;
          while (index < args.length) {
            const arg = args[index];
            if (arg === '--') { index++; break; }
            if (arg === '-x' || arg === '--exec') {
              exec = true; index++; continue;
            }
            if (arg === '-n' || arg === '--interval') {
              index += 2; continue;
            }
            if (arg.startsWith('-') && arg !== '-') {
              if (/^-[a-z]*x/.test(arg)) exec = true;
              index++; continue;
            }
            break;
          }
          const tail = args.slice(index);
          if (!tail.length) rest = [];
          else if (exec) rest = tail;
          else {
            scripts.push(tail.join(' '));
            rest = [];
          }
        } else if (exe === 'script') {
          // `script -qc '…' [typescript]`: the script runs through a
          // shell and the typescript/log operands are write targets.
          // Log options take their file separated, attached or
          // clustered (`-O FILE`, `-OFILE`, `-qOFILE`, and likewise
          // `-I`/`-B`/`-T`); `-t`/`--timing` take an optional
          // attached file only (`-tFILE`, `-t=FILE`,
          // `--timing=FILE`) and consume nothing when bare, so a
          // following `-c` script is still audited.
          let script: string | undefined;
          const positionals: string[] = [];
          for (let index = 0; index < args.length; index++) {
            const arg = args[index];
            if (arg === '--') {
              positionals.push(...args.slice(index + 1));
              break;
            }
            if (arg === '--command') {
              script = args[index + 1];
              index++; continue;
            }
            if (arg.startsWith('--command=')) {
              script = arg.slice('--command='.length);
              continue;
            }
            if (['--log-out', '--log-in', '--log-io', '--log-timing']
              .includes(arg)) {
              if (args[index + 1]) writes.push(args[index + 1]);
              index++; continue;
            }
            if (/^--log-(?:out|in|io|timing)=/.test(arg)) {
              writes.push(arg.split('=').slice(1).join('='));
              continue;
            }
            if (arg.startsWith('--timing=')) {
              writes.push(arg.slice('--timing='.length));
              continue;
            }
            if (['--echo', '--logging-format', '--output-limit',
              '--shell'].includes(arg)) {
              index++; continue;
            }
            if (arg.startsWith('--')) continue;
            if (arg.startsWith('-') && arg !== '-') {
              const cluster = arg.slice(1);
              let consumedNext = false;
              for (let at = 0; at < cluster.length; at++) {
                const flag = cluster[at];
                const attached = cluster.slice(at + 1);
                if ('OIBT'.includes(flag)) {
                  const value = attached || args[index + 1];
                  if (value) writes.push(value);
                  consumedNext = !attached;
                  break;
                }
                if (flag === 't') {
                  const value = attached.replace(/^=/, '');
                  if (value) writes.push(value);
                  break;
                }
                if (flag === 'c') {
                  script = attached || args[index + 1];
                  consumedNext = !attached;
                  break;
                }
                if ('EmoFs'.includes(flag)) {
                  // Value options that are not write targets; their
                  // value must not be read as the typescript operand.
                  consumedNext = !attached;
                  break;
                }
                // No-value flags (`-aefq…`) and unknown letters keep
                // scanning the cluster for a log/command option.
              }
              if (consumedNext) index++;
              continue;
            }
            positionals.push(arg);
          }
          if (script !== undefined) scripts.push(script);
          // The typescript operand (default `typescript`) is written.
          if (positionals[0]) writes.push(positionals[0]);
          rest = [];
        } else break;
      }
      return { words: rest, dir: effective, scripts, writes };
    };
    const optionValue = (args: readonly string[],
      names: readonly string[]): string | undefined => {
      for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        for (const name of names) {
          if (arg === name) return args[index + 1];
          if (arg.startsWith(name + '=')) return arg.slice(name.length + 1);
          if (name.length === 2 && arg.startsWith(name) && arg.length > 2
            && !arg.startsWith('--')) return arg.slice(2);
        }
      }
      return undefined;
    };
    const operandsOf = (args: readonly string[],
      valueOptions: ReadonlySet<string> = new Set()): string[] => {
      const operands: string[] = [];
      let options = true;
      for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (options && arg === '--') { options = false; continue; }
        if (options && arg.startsWith('-') && arg !== '-') {
          const name = arg.split('=')[0];
          if (valueOptions.has(name) && !arg.includes('=')) index++;
          else if (name.length > 2 && !name.startsWith('--')
            && [...valueOptions].some(option =>
              option.length === 2 && name.startsWith(option))) {
            // Attached value (`-tDIR`): nothing more to consume.
          }
          continue;
        }
        operands.push(arg);
      }
      return operands;
    };
    let effectiveDir = initialDir;
    for (const segment of segments) {
      const unwrapped = unwrap(segment.words, effectiveDir);
      for (const target of unwrapped.writes) {
        check(target, unwrapped.dir);
      }
      for (const script of unwrapped.scripts) {
        blocked.push(...this.protectedShellWriteTargets(
          script, unwrapped.dir, depth + 1));
      }
      const [rawExe, ...args] = unwrapped.words;
      if (!rawExe) continue;
      const exe = exeName(rawExe);
      const dir = unwrapped.dir;
      const operands = operandsOf(args);
      if (exe === 'cd' || exe === 'pushd') {
        if (operands.length === 1 && segment.operator !== '|'
          && !dynamic(operands[0])) {
          effectiveDir = path.resolve(dir, operands[0]);
        }
        continue;
      }
      // Nested literal shells judge their script where it lands.
      if (['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash'].includes(exe)) {
        const flagIndex = args.findIndex(arg =>
          arg === '-c' || /^-[a-z]*c[a-z]*$/.test(arg));
        const script = flagIndex >= 0 ? args[flagIndex + 1] : undefined;
        if (script) {
          blocked.push(...this.protectedShellWriteTargets(
            script, dir, depth + 1));
        }
        continue;
      }
      if (exe === 'eval') {
        blocked.push(...this.protectedShellWriteTargets(
          args.join(' '), dir, depth + 1));
        continue;
      }
      if (exe === 'powershell' || exe === 'pwsh') {
        const script = optionValue(args,
          ['-Command', '-command', '-c', '/c']);
        if (script && !this.auditPowerShellCommand(script).allowed) {
          blocked.push(script);
        }
        continue;
      }
      if (exe === 'git') {
        let index = 0;
        let gitDir = dir;
        while (index < args.length && args[index].startsWith('-')) {
          if (args[index] === '-C' && args[index + 1]) {
            if (!dynamic(args[index + 1])) {
              gitDir = path.resolve(gitDir, args[index + 1]);
            }
            index += 2;
          } else if (args[index] === '-c') index += 2;
          else index++;
        }
        const [sub, ...subArgs] = args.slice(index);
        if (sub === 'config') {
          const file = optionValue(subArgs, ['--file', '-f']);
          if (file) check(file, gitDir);
        } else if (sub === 'init' || sub === 'clone'
          || (sub === 'worktree' && subArgs[0] === 'add')) {
          const targets = operandsOf(
            sub === 'worktree' ? subArgs.slice(1) : subArgs,
            new Set(['-b', '-B', '--branch', '--template', '--depth',
              '--origin', '-o', '--config', '-c']));
          const target = sub === 'clone' ? targets[1] : targets[0];
          if (target) check(target, gitDir, 'dir-write');
        } else if (['restore', 'checkout', 'rm', 'mv', 'clean']
          .includes(sub)) {
          const separator = subArgs.indexOf('--');
          const paths = separator >= 0
            ? subArgs.slice(separator + 1)
            : operandsOf(subArgs).filter(operand =>
              operand.includes('/') || operand.startsWith('.'));
          paths.forEach(target => check(target, gitDir));
        }
        continue;
      }
      if (exe === 'tee' || exe === 'sponge') {
        operands.forEach(target => check(target, dir));
      } else if (exe === 'sed' && args.some(arg =>
        arg === '--in-place' || arg.startsWith('--in-place=')
        || /^-[a-z]*i/.test(arg))) {
        const scriptFlags = args.some(arg =>
          arg === '-e' || arg === '-f' || arg.startsWith('--expression')
          || arg.startsWith('--file'));
        (scriptFlags ? operands : operands.slice(1))
          .forEach(target => check(target, dir));
      } else if (['perl', 'ruby'].includes(exe)
        && args.some(arg => /^-[a-z]*i/.test(arg))) {
        const hasScript = args.some(arg => /^-[a-z]*e/.test(arg));
        (hasScript ? operands : operands.slice(1))
          .forEach(target => check(target, dir));
      } else if (exe === 'awk' || exe === 'gawk') {
        if (args.some(arg => arg === 'inplace' || arg.includes('inplace'))) {
          operands.slice(1).forEach(target => check(target, dir));
        }
      } else if (['cp', 'install', 'ln', 'mv', 'rsync'].includes(exe)) {
        if (exe === 'install' && args.some(arg =>
          arg === '-d' || arg === '--directory')) {
          operands.forEach(target => check(target, dir, 'dir-create'));
          continue;
        }
        const destDir = optionValue(args,
          ['-t', '--target-directory']);
        const valueOptions = new Set(['-t', '--target-directory',
          '-m', '--mode', '-o', '--owner', '-g', '--group',
          '-S', '--suffix', '--backup', '--exclude', '--include',
          '--files-from', '-e', '--rsh', '--rsync-path', '--chmod',
          '--chown', '--out-format', '--log-file']);
        const files = operandsOf(args, valueOptions);
        if (destDir !== undefined) {
          checkDestDir(destDir, dir, files);
        } else if (files.length >= 2) {
          const dest = files[files.length - 1];
          const sources = files.slice(0, -1);
          // A protected directory named as the destination is the
          // directory form (`cp launch.json .ocean` lands
          // `.ocean/launch.json`), judged by what lands inside it —
          // the same as the `-t` form and the trailing-slash form.
          const destBase = path.posix.basename(
            dest.replace(/\\/g, '/').replace(/\/+$/, '')).toLowerCase();
          if (sources.length > 1 || dest.endsWith('/')
            || destBase === '.ocean' || destBase === '.git') {
            checkDestDir(dest, dir, sources);
          } else check(dest, dir);
          if (exe === 'mv') {
            sources.forEach(target => check(target, dir));
          }
        } else if (files.length === 1 && exe === 'rsync') {
          check(files[0], dir);
        }
      } else if (['rm', 'rmdir', 'touch', 'truncate', 'shred']
        .includes(exe)) {
        operands.forEach(target => check(target, dir));
      } else if (exe === 'mkdir') {
        operands.forEach(target => check(target, dir, 'dir-create'));
      } else if (exe === 'chmod' || exe === 'chown'
        || exe === 'chgrp' || exe === 'setfacl') {
        operands.slice(1).forEach(target => check(target, dir));
      } else if (exe === 'dd') {
        args.filter(arg => arg.startsWith('of='))
          .forEach(arg => check(arg.slice(3), dir));
      } else if (exe === 'curl' || exe === 'wget') {
        args.forEach((arg, index) => {
          if (['-o', '--output', '-O', '--output-document']
            .includes(arg) && args[index + 1]) {
            check(args[index + 1], dir);
          } else if (arg.startsWith('--output=')) {
            check(arg.slice(9), dir);
          }
        });
        const prefix = optionValue(args,
          ['-P', '--directory-prefix', '--output-dir']);
        if (prefix) check(prefix, dir, 'dir-write');
      } else if (exe === 'find') {
        const predicateIndex = args.findIndex(arg =>
          arg.startsWith('-') || arg === '(' || arg === '!');
        const findRoots = predicateIndex === -1
          ? operands : args.slice(0, predicateIndex);
        const predicates = predicateIndex === -1
          ? [] : args.slice(predicateIndex);
        const deletes = predicates.includes('-delete');
        const execIndex = predicates.findIndex(arg =>
          arg === '-exec' || arg === '-execdir');
        const execWords = execIndex >= 0
          ? unwrap(predicates.slice(execIndex + 1)
            .filter(arg => arg !== ';' && arg !== '+'), dir).words
          : [];
        const execWrites = execWords.length > 0 && [
          'rm', 'mv', 'cp', 'tee', 'touch', 'truncate', 'shred',
          'chmod', 'chown', 'install', 'ln',
        ].includes(exeName(execWords[0]));
        if (deletes || execWrites) {
          findRoots.forEach(target => check(target, dir));
          predicates.forEach((arg, index) => {
            if ((arg === '-path' || arg === '-wholename')
              && predicates[index + 1]) {
              check(predicates[index + 1], dir);
            }
          });
        }
        predicates.forEach((arg, index) => {
          if (['-fprintf', '-fprint', '-fls'].includes(arg)
            && predicates[index + 1]) {
            check(predicates[index + 1], dir);
          }
        });
      } else if (exe === 'tar') {
        const modeArg = args.find(arg =>
          /^-[a-z]*[xc][a-z]*$/.test(arg) || arg === '--extract'
          || arg === '--create' || /^[a-z]+$/.test(arg)
            && /[xc]/.test(arg) && args.indexOf(arg) === 0);
        const extracting = modeArg !== undefined
          && (modeArg.includes('x') || modeArg === '--extract');
        const creating = modeArg !== undefined
          && (modeArg.includes('c') || modeArg === '--create');
        const destDir = optionValue(args, ['-C', '--directory']);
        if (extracting && destDir) check(destDir, dir, 'dir-write');
        if (creating) {
          const archive = optionValue(args, ['-f', '--file'])
            ?? operands[0];
          if (archive) check(archive, dir);
        }
      } else if (exe === 'unzip' || exe === 'unrar' || exe === '7z'
        || exe === '7za') {
        const destDir = exe === 'unzip'
          ? optionValue(args, ['-d'])
          : exe === 'unrar'
            ? operands[operands.length - 1]
            : args.find(arg => arg.startsWith('-o'))?.slice(2);
        const extracting = exe === 'unzip'
          || ['x', 'e'].includes(args[0] ?? '');
        if (extracting && destDir
          && !(exe === 'unrar' && operands.length < 2)) {
          check(destDir, dir, 'dir-write');
        }
        if (exe === '7z' || exe === '7za') {
          if (args[0] === 'a' && operands[0]) check(operands[0], dir);
        }
      } else if (exe === 'zip') {
        if (operands[0]) check(operands[0], dir);
      } else if (['vi', 'vim', 'nvim', 'nano', 'emacs', 'ed', 'ex',
        'code', 'codium'].includes(exe)) {
        operands.forEach(target => check(target, dir));
      } else if (exe === 'rename') {
        operands.slice(1).forEach(target => check(target, dir));
      }
    }
    return [...new Set(blocked)];
  }

  /**
   * Audits a shell command for dangerous patterns.
   */
  public auditCommand(command: string): SecurityAuditResult {
    const cmd = command.trim().toLowerCase();

    // Reference Bash path validation: inspect literal argv, not substring
    // exceptions in arbitrary command text. Keep complex scripts fail-closed.
    const templates = this.environmentTemplateDiffPaths(command);
    const credentialScan = templates.length
      ? cmd.replace(/\.env\.(?:example|sample|template)(?=$|[\s"'])/g, 'env-template')
      : cmd;

    // 1. Dangerous Commands (Strict Block). Substring and token checks
    // only: no backtracking patterns on uncontrolled command text.
    const tokens = cmd.split(/[\s;&|]+/).filter(Boolean);
    const hasToken = (...names: string[]) =>
      tokens.some(token => names.includes(token));
    const dangerous = hasToken('mkfs', 'chown', 'visudo', 'passwd')
      || cmd.includes('.ssh/')
      || tokens.some((token, index) => token === 'dd'
        && (tokens[index + 1] ?? '').startsWith('if='))
      || tokens.some((token, index) => token === 'chmod'
        && tokens[index + 1] === '777')
      || tokens.some((token, index) => token === 'rm'
        && /^-[a-z]*[rf]/.test(tokens[index + 1] ?? '')
        && tokens.slice(index + 2).some(arg => arg.includes('/')))
      || cmd.replace(/\s+/g, '').includes('>/dev/sd');

    if (/\.env/.test(credentialScan)) {
      return { allowed: false, riskLevel: 'DANGEROUS', reason: 'Command references a protected environment file.', suggestion: 'Use explicit project template paths; real credential files remain protected.' };
    }
    const protectedWrites = this.protectedShellWriteTargets(command);
    if (protectedWrites.length) {
      return { allowed: false, riskLevel: 'DANGEROUS', reason: `Command writes to a protected path (${protectedWrites[0]}). Protected configuration cannot be changed through the shell.`, suggestion: 'Use the settings interface for protected configuration; .ocean/launch.json remains writable.' };
    }
    if (dangerous) {
      return {
        allowed: false,
        riskLevel: 'DANGEROUS',
        reason: 'Command contains dangerous patterns targeting system files or disk devices.',
        suggestion: 'Refactor the command to only target project-specific files.'
      };
    }

    // 2. High Risk (Requires explicit confirmation). Linear checks:
    // word-boundary prefixes and index scans, no backtracking patterns
    // on uncontrolled command text.
    const startsWithWord = (word: string) =>
      cmd.startsWith(word)
      && (cmd.length === word.length || cmd[word.length] === ' '
        || cmd[word.length] === '\t');
    const pipeToBash = startsWithWord('curl') && (() => {
      const pipe = cmd.indexOf('|');
      return pipe >= 0 && cmd.slice(pipe + 1).trimStart().startsWith('bash');
    })();
    const setsEnv = (() => {
      let at = cmd.indexOf('set');
      while (at >= 0) {
        const before = at === 0 || cmd[at - 1] === ' ' || cmd[at - 1] === '\t'
          || cmd[at - 1] === ';' || cmd[at - 1] === '&';
        const after = cmd[at + 3];
        if (before && (after === ' ' || after === '\t')
            && cmd.indexOf('=', at + 3) >= 0) return true;
        at = cmd.indexOf('set', at + 1);
      }
      return false;
    })();
    const highRisk = startsWithWord('rm')
      || (startsWithWord('git') && cmd.slice(3).trimStart().startsWith('push'))
      || (startsWithWord('npm') && cmd.slice(3).trimStart().startsWith('publish'))
      || pipeToBash || setsEnv;

    if (highRisk) {
        return {
          allowed: true, // Still allowed but high risk
          riskLevel: 'HIGH',
          reason: 'This command can modify or delete critical resources.'
        };
    }

    // 3. Medium Risk (Structural changes)
    if (cmd.startsWith('git ') || cmd.startsWith('npm ') || cmd.startsWith('pnpm ')) {
      return { allowed: true, riskLevel: 'MEDIUM' };
    }

    // 4. Low Risk (Read-only)
    return { allowed: true, riskLevel: 'LOW' };
  }

  /** PowerShell gets a separate check because its verbs, aliases and switches differ from POSIX shells. */
  public auditPowerShellCommand(command: string): SecurityAuditResult {
    const normalized = command
      .toLowerCase()
      .replace(/`/g, '')
      .replace(/[\u2012-\u2015]/g, '-');
    const deny = (reason: string): SecurityAuditResult => ({
      allowed: false,
      riskLevel: 'DANGEROUS',
      reason,
      suggestion: 'Use Ocean file tools for workspace files, and keep shell commands scoped to the project.',
    });

    if (/(?:^|\s|\/)-(?:encodedcommand|enc)(?:\s|:|$)/i.test(normalized)) {
      return deny('Encoded PowerShell commands are blocked because their behavior cannot be reviewed.');
    }
    if (/\b(?:invoke-expression|iex)\b/i.test(normalized)) {
      return deny('Invoke-Expression can execute dynamically constructed code and is blocked.');
    }
    if (/\b(?:clear-disk|format-volume|initialize-disk|stop-computer|restart-computer|set-executionpolicy)\b/i.test(normalized)) {
      return deny('PowerShell command targets system security or disk state and is blocked.');
    }
    // Linear token scan for Start-Process -Verb RunAs (no backtracking
    // pattern on uncontrolled command text).
    const psTokens = normalized.split(/[\s;]+/).filter(Boolean);
    const elevation = psTokens.some((token, index) => {
      if (token !== 'start-process') return false;
      const rest = psTokens.slice(index + 1);
      return rest.some((arg, argIndex) => arg === '-verb'
        && (rest[argIndex + 1] ?? '').replace(/^[:"']+/, '') === 'runas'
        || arg.startsWith('-verb:runas') || arg === '-verb:'
        && (rest[argIndex + 1] ?? '').replace(/^["']+/, '') === 'runas');
    });
    if (elevation) {
      return deny('PowerShell privilege elevation is blocked.');
    }
    const secretPath = /(?:^|[\\/\s"'=])\.env(?!\.(?:example|sample|template)(?:$|[\\/\s"']))(?:\.[\w-]+)?(?=$|[\\/\s"'])|\.ssh[\\/]|\.aws[\\/](?:credentials|config)|\.azure[\\/]|\.gnupg[\\/]|(?:id_rsa|id_ed25519|id_ecdsa)(?:$|[\\/\s"'])|\.(?:pem|p12|pfx|key)(?:$|[\\/\s"'])/i.test(normalized);
    if (secretPath) return deny('PowerShell command references a credential or private-key path.');
    // Same protected-path write rule as POSIX shell (docs/specs/permissions-and-approval.md),
    // judged per statement against the real working roots: only a
    // root's own `.ocean/launch.json` is exempt, a nested or foreign
    // same-named tail is not. Nested literal PowerShell
    // (`powershell -Command '…'`) is audited as its own command.
    const roots = [this.workspaceRoot,
      ...this.additionalWorkingDirectories];
    const protectedTarget = (raw: string): boolean => {
      const target = raw.replace(/^["']|["']$/g, '')
        .replace(/\\/g, '/');
      if (!target || /[$`*?[\]{}~]/.test(target)) return false;
      if (/^[a-z]:\//.test(target)) {
        const rootMatch = roots.some(root =>
          target === root.replace(/\\/g, '/').toLowerCase()
            + '/.ocean/launch.json');
        return !rootMatch && target.split('/')
          .some(segment => segment === '.ocean' || segment === '.git');
      }
      return isProtectedWriteTarget(
        path.resolve(this.workspaceRoot, target), roots);
    };
    for (const nested of normalized.matchAll(
      /\b(?:powershell|pwsh)(?:\.exe)?\b[^;\r\n]*?-(?:command|c)\s+(?:"([^"]+)"|'([^']+)')/g)) {
      const script = nested[1] ?? nested[2];
      if (script && !this.auditPowerShellCommand(script).allowed) {
        return deny('PowerShell command writes to a protected path. Protected configuration cannot be changed through the shell.');
      }
    }
    const writeVerbs = new Set([
      'set-content', 'add-content', 'out-file', 'tee-object',
      'copy-item', 'move-item', 'remove-item', 'new-item',
      'rename-item', 'clear-content', 'expand-archive',
      'compress-archive', 'sc', 'ac', 'cp', 'mv', 'rm', 'ri', 'ni',
      'del', 'erase', 'rd', 'rmdir', 'tee', 'mkdir', 'md',
    ]);
    for (const statement of normalized.split(/[;\r\n]+/)) {
      const tokens = [...statement.matchAll(/"([^"]*)"|'([^']*)'|([^\s|]+)/g)]
        .map(match => ({
          text: match[1] ?? match[2] ?? match[3],
          quoted: match[1] !== undefined || match[2] !== undefined,
        }));
      const verbIndex = tokens.findIndex(token =>
        writeVerbs.has(token.text.replace(/^[&.(]+/, '')));
      const redirect = />>?\s*["']?([^\s;|>"']+)/.exec(statement);
      const dotNetWrite = /\[(?:system\.)?io\.file\]::(?:writealltext|appendalltext|writeallbytes|create|delete|move|copy)\s*\(\s*["']([^"']+)["']/.exec(statement);
      const candidates: string[] = [];
      if (redirect) candidates.push(redirect[1]);
      if (dotNetWrite) candidates.push(dotNetWrite[1]);
      let verb = '';
      const positionals: string[] = [];
      if (verbIndex >= 0) {
        verb = tokens[verbIndex].text.replace(/^[&.(]+/, '');
        for (let index = verbIndex + 1; index < tokens.length; index++) {
          const token = tokens[index];
          if (/^-(?:path|literalpath|destination|destinationpath|filepath|newname)(?::|=)?$/.test(token.text)
            || /^-(?:path|literalpath|destination|destinationpath|filepath|newname)[:=]/.test(token.text)) {
            const inline = token.text.split(/[:=]/).slice(1).join(':');
            candidates.push(inline || tokens[index + 1]?.text || '');
            if (!inline) index++;
            continue;
          }
          if (token.text.startsWith('-')) {
            // Switches with a separate value are not path candidates;
            // the value token that follows is skipped as a positional
            // only when it cannot be a protected path itself.
            continue;
          }
          if (token.text === '|') break;
          positionals.push(token.text);
        }
        // Copy/move read their first positional; the rest are writes.
        candidates.push(...(verb === 'copy-item' || verb === 'move-item'
          || verb === 'cp' || verb === 'mv'
          ? positionals.slice(1) : positionals));
      }
      // Creating a root's `.ocean` directory is the launch.json
      // parent step, and copying a literal launch.json into that
      // directory lands the exempt file: neither is a protected
      // write, matching the POSIX shell forms. Anything else
      // landing there stays protected.
      const exemptCandidate = (candidate: string): boolean => {
        const target = candidate.replace(/^["']|["']$/g, '')
          .replace(/\\/g, '/').replace(/\/+$/, '');
        if (!target || /[$`*?[\]{}~]/.test(target)) return false;
        const absolute = path.resolve(this.workspaceRoot, target);
        const isRootOceanDir = !isProtectedDirectoryCreation(absolute, roots)
          && path.basename(absolute).toLowerCase() === '.ocean';
        if (!isRootOceanDir) return false;
        if (verb === 'mkdir' || verb === 'md') return true;
        if ((verb === 'new-item' || verb === 'ni')
          && /-(?:itemtype|type)[:=\s]+["']?directory\b/.test(statement)) {
          return true;
        }
        if (['copy-item', 'move-item', 'cp', 'mv'].includes(verb)
          && positionals[0]) {
          const source = positionals[0].replace(/\\/g, '/');
          return path.posix.basename(source) === 'launch.json';
        }
        return false;
      };
      if (candidates.some(candidate => candidate
        && !exemptCandidate(candidate)
        && protectedTarget(candidate))) {
        return deny('PowerShell command writes to a protected path. Protected configuration cannot be changed through the shell.');
      }
    }
    for (const statement of normalized.split(/[;\r\n|]+/)) {
      if (!/^\s*(?:remove-item|ri|rm|del|erase|rd|rmdir)\b/.test(statement)) continue;
      const recursive = /(?:^|\s)-(?:recurse|r|rf)(?:\s|:|$)/.test(statement);
      const rootTarget = /(?:^|\s)(?:"(?:[a-z]:\\|\\|\/)?"|(?:[a-z]:\\|\\|\/))(?=\s|$)/.test(statement);
      if (recursive && rootTarget) return deny('Recursive deletion of a filesystem root is blocked.');
    }

    // Shell execution remains approval-gated. This audit only blocks high-confidence hazards.
    return { allowed: true, riskLevel: 'HIGH', reason: 'PowerShell execution requires an explicit per-command approval.' };
  }
}

export const security = new SecurityEngine();
