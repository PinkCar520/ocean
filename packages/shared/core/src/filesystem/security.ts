import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { hasSuspiciousWindowsPathPattern } from '../permissions/filesystem.js';
import { parseShellCommand } from '../shell-ast.js';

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
export class SecurityEngine {
  private workspaceRoot: string;

  constructor(workspaceRoot: string = process.cwd(), private readonly additionalWorkingDirectories: readonly string[] = [],
    private readonly authorizeExactExternalTarget?: (lexical: string, resolved: string) => boolean) {
    this.workspaceRoot = path.resolve(workspaceRoot);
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
    const workspace = await fs.realpath(this.workspaceRoot);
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
        if (await fs.realpath(candidate) === candidate && (await fs.lstat(candidate)).isDirectory()) roots.push(candidate);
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
    const lexical = path.resolve(await fs.realpath(this.workspaceRoot), targetPath);
    let ancestor = lexical;
    const suffix: string[] = [];
    while (true) {
      try {
        const realAncestor = await fs.realpath(ancestor);
        return path.resolve(realAncestor, ...suffix.reverse());
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        // A dangling symlink is not proof of a new file at the lexical path.
        try {
          if ((await fs.lstat(ancestor)).isSymbolicLink()) throw new Error('Cannot resolve dangling symlink.');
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

    // 1. Dangerous Commands (Strict Block)
    const dangerousPatterns = [
      /rm\s+-[rf].*\//,           // rm -rf /
      />\s*\/dev\/sd/,            // Overwriting disk devices
      /mkfs/,                     // Formatting
      /dd\s+if=/,                 // Low-level disk ops
      /chmod\s+777/,              // Insecure permissions
      /chown/,                    // Ownership change
      /visudo/,                   // Sudoers edit
      /passwd/,                   // Password change
      /\.ssh\//,                  // Accessing SSH keys
    ];

    if (/\.env/.test(credentialScan)) {
      return { allowed: false, riskLevel: 'DANGEROUS', reason: 'Command references a protected environment file.', suggestion: 'Use explicit project template paths; real credential files remain protected.' };
    }
    for (const pattern of dangerousPatterns) {
      if (pattern.test(cmd)) {
        return {
          allowed: false,
          riskLevel: 'DANGEROUS',
          reason: 'Command contains dangerous patterns targeting system files or disk devices.',
          suggestion: 'Refactor the command to only target project-specific files.'
        };
      }
    }

    // 2. High Risk (Requires explicit confirmation)
    const highRiskPatterns = [
      /^rm\s+/,                   // Any deletion
      /^git\s+push/,              // Pushing code
      /^npm\s+publish/,           // Publishing
      /^curl\s+.*\|\s*bash/,      // Piping web scripts to bash
      /set\s+.*=/,                // Setting env vars
    ];

    for (const pattern of highRiskPatterns) {
      if (pattern.test(cmd)) {
        return {
          allowed: true, // Still allowed but high risk
          riskLevel: 'HIGH',
          reason: 'This command can modify or delete critical resources.'
        };
      }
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
    if (/\bstart-process\b[^;\r\n]*-verb\s*:?\s*["']?runas\b/i.test(normalized)) {
      return deny('PowerShell privilege elevation is blocked.');
    }
    const secretPath = /(?:^|[\\/\s"'=])\.env(?!\.(?:example|sample|template)(?:$|[\\/\s"']))(?:\.[\w-]+)?(?=$|[\\/\s"'])|\.ssh[\\/]|\.aws[\\/](?:credentials|config)|\.azure[\\/]|\.gnupg[\\/]|(?:id_rsa|id_ed25519|id_ecdsa)(?:$|[\\/\s"'])|\.(?:pem|p12|pfx|key)(?:$|[\\/\s"'])/i.test(normalized);
    if (secretPath) return deny('PowerShell command references a credential or private-key path.');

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
