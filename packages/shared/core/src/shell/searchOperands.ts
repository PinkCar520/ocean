import { RIPGREP_READ_ONLY_COMMANDS, validateFlagArgument, type FlagArgType } from './readOnlyValidation.js';

/** The source reference separates flag validation and parsePatternCommand.
 * Keep both in a single pass here: an accepted option must consume exactly
 * the same argv words when extracting search inputs. File-taking flags are
 * separate read operands, never just a pattern or ignored flag value. */
const GREP_FLAGS: Record<string, FlagArgType> = {
  '-e':'string','--regexp':'string','-f':'string','--file':'string',
  '-F':'none','--fixed-strings':'none','-G':'none','--basic-regexp':'none',
  '-E':'none','--extended-regexp':'none','-i':'none','--ignore-case':'none',
  '-v':'none','--invert-match':'none','-w':'none','--word-regexp':'none',
  '-x':'none','--line-regexp':'none','-c':'none','--count':'none',
  '-l':'none','--files-with-matches':'none','-L':'none','--files-without-match':'none',
  '-m':'number','--max-count':'number','-o':'none','--only-matching':'none',
  '-q':'none','--quiet':'none','--silent':'none','-s':'none','--no-messages':'none',
  '-b':'none','--byte-offset':'none','-H':'none','--with-filename':'none',
  '-h':'none','--no-filename':'none','-n':'none','--line-number':'none',
  '-r':'none','--recursive':'none',
  '--include':'string','--exclude':'string','--exclude-dir':'string',
  '-A':'number','--after-context':'number','-B':'number','--before-context':'number',
  '-C':'number','--context':'number','--color':'string','--colour':'string',
};
const RG_FLAGS = RIPGREP_READ_ONLY_COMMANDS.rg.safeFlags;
const RG_EXCLUDED = new Set([
  '-L','--follow','-z','-u','--hidden','--no-ignore','--debug',
  '--type-list','--help','--version','--',
]);
const PATTERN_FLAGS = new Set(['-e','--regexp','-f','--file']);
const FILE_FLAGS = new Set(['-f','--file']);
const COLOR_FLAGS = new Set(['--color','--colour']);

export type SearchOperandEvidence = { paths: string[]; filesOnly: true };
export function literalSearchOperands(exe: 'rg'|'grep', args: string[], safePath: (value: string) => boolean): SearchOperandEvidence | undefined {
  const flags = exe === 'rg' ? RG_FLAGS : GREP_FLAGS;
  let options = true, explicitPattern = false, recursive = false;
  const positionals: string[] = [], patternFiles: string[] = [];
  const accept = (flag: string, value?: string) => {
    const type = Object.hasOwn(flags,flag) ? flags[flag] : undefined;
    if (!type || (exe === 'rg' && RG_EXCLUDED.has(flag))) return false;
    if (type === 'none') {
      if (exe === 'grep' && (flag === '-r' || flag === '--recursive')) recursive = true;
      return value === undefined;
    }
    if (value === undefined || !validateFlagArgument(value,type)) return false;
    if (COLOR_FLAGS.has(flag) && !['never','auto','always'].includes(value)) return false;
    if (PATTERN_FLAGS.has(flag)) {
      explicitPattern = true;
      if (FILE_FLAGS.has(flag)) {
        if (!safePath(value)) return false;
        patternFiles.push(value);
      }
    }
    return true;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    // GNU getopt may permute options, but BSD tools and POSIXLY_CORRECT
    // may interpret them as filenames after the first positional. Only
    // authorize the portable options-before-operands ordering.
    if (options && positionals.length && arg.startsWith('-') && arg !== '-') return;
    if (options && arg === '--') { options = false; continue; }
    if (!options || !arg.startsWith('-') || arg === '-') { positionals.push(arg); continue; }
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=');
      const flag = equal < 0 ? arg : arg.slice(0,equal);
      if (!Object.hasOwn(flags,flag)) return;
      const type = flags[flag];
      const value = equal >= 0 ? arg.slice(equal+1) : type !== 'none' ? args[++i] : undefined;
      if (!accept(flag,value)) return;
      continue;
    }
    // POSIX/GNU short bundles: a value-taking option consumes the entire
    // remainder (or exactly one following argument), ending the bundle.
    for (let j = 1; j < arg.length; j++) {
      const flag = '-' + arg[j];
      if (!Object.hasOwn(flags,flag)) return;
      if (flags[flag] === 'none') { if (!accept(flag)) return; continue; }
      const value = j+1 < arg.length ? arg.slice(j+1) : args[++i];
      if (!accept(flag,value)) return;
      break;
    }
  }
  // Without an explicit -e/-f pattern, the first positional is the pattern.
  if (!explicitPattern && !positionals.length) return;
  const files = explicitPattern ? positionals : positionals.slice(1);
  // Implicit root is path evidence, not traversal authority. The Host
  // still checks filesOnly and asks before raw directory traversal.
  if (!files.length && (exe === 'rg' || recursive)) files.push('.');
  if (!files.length || files.some(value => !safePath(value))) return;
  return { paths: [...new Set([...patternFiles,...files])], filesOnly: true };
}

/** Reference find path/predicate separation. Only a literal starting file
 * or a zero-depth search is proven here. Recursive directory traversal
 * needs per-descendant enforcement, not just approval of the root. */
export function literalFindOperands(args: string[], safePath: (value: string) => boolean): { paths: string[]; filesOnly: boolean } | undefined {
  let i = 0;
  if (args[i] === '-P') i++;
  const roots: string[] = [];
  while (i < args.length && !args[i].startsWith('-')) {
    if (!safePath(args[i])) return;
    roots.push(args[i++]);
  }
  if (!roots.length) return;
  let zeroDepth = false;
  let negated = false;
  for (; i < args.length; i++) {
    const flag = args[i];
    if (flag === '-not') { if (negated) return; negated = true; continue; }
    if (negated && !['-type','-name','-iname','-path','-ipath'].includes(flag)) return;
    negated = false;
    if (flag === '-print' || flag === '-print0') continue;
    if (flag === '-maxdepth' && /^\d{1,6}$/.test(args[i+1] ?? '')) {
      if (args.slice(0,i).includes('-maxdepth')) return;
      zeroDepth = args[i+1] === '0'; i++; continue;
    }
    if (flag === '-type' && /^[fdl]$/.test(args[i+1] ?? '')) { i++; continue; }
    if (['-name','-iname','-path','-ipath'].includes(flag) && !!args[i+1] && !args[i+1].startsWith('-')) { i++; continue; }
    // No -exec/-delete/-fprint, reference-file predicates, link-following,
    // alternate roots or arbitrary expressions in the automatically allowed subset.
    return;
  }
  if (negated) return;
  return { paths: roots, filesOnly: !zeroDepth };
}

/** Directory-search operand evidence, not a recursive-read grant.
 * Recognize portable bounded fd/tree options; path-taking auxiliary flags,
 * symlink-following, execution and output-file flags are deliberately not
 * included. Native recursive execution still requires a separate decision. */
export function literalDirectorySearchOperands(exe: 'fd'|'fdfind'|'tree', args: string[],
  safePath: (value: string) => boolean): { paths: string[]; requiresTraversal: true } | undefined {
  const fd = exe !== 'tree';
  const noValue = new Set(fd
    ? ['-H','--hidden','-I','--no-ignore','-s','--case-sensitive','-i','--ignore-case','-g','--glob','--regex','-F','--fixed-strings','-p','--full-path','-a','--absolute-path','-0','--print0']
    : ['-a','-d','-f','-x','--noreport','--prune','--dirsfirst','--filesfirst']);
  const numeric = new Set(fd ? ['-d','--max-depth','--min-depth','--exact-depth','--max-results'] : ['-L','--filelimit']);
  const valueFlags = new Set(fd ? ['-t','--type','-e','--extension','-E','--exclude'] : ['-P','-I']);
  const positionals: string[] = [];
  let options = true;
  for (let i=0;i<args.length;i++) {
    const arg = args[i];
    if (options && arg === '--') { options=false; continue; }
    if (!options || !arg.startsWith('-')) { positionals.push(arg); continue; }
    if (positionals.length) return;
    if (noValue.has(arg)) continue;
    if (!numeric.has(arg) && !valueFlags.has(arg)) return;
    const value = args[++i];
    if (!value || value.startsWith('-')) return;
    if (numeric.has(arg) && !/^\d{1,6}$/.test(value)) return;
    if (fd && ['-t','--type'].includes(arg) && !['f','file','d','directory','l','symlink'].includes(value)) return;
  }
  const roots = fd ? positionals.slice(1) : positionals;
  if (!roots.length) roots.push('.');
  if (!roots.every(safePath)) return;
  return {paths:roots,requiresTraversal:true};
}
