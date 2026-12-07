import ignore from 'ignore';
import { isAbsolute, relative, resolve } from 'node:path';

/** Reference brace expansion with a bounded output and recursion depth. */
function expandBraces(pattern: string, depth = 0): string[] {
  if (depth > 16) throw new Error('Skill path pattern nesting exceeds limit');
  const match = pattern.match(/^([^{]*)\{([^}]+)\}(.*)$/);
  if (!match) return [pattern];
  const out: string[] = [];
  for (const part of match[2].split(',')) {
    out.push(...expandBraces(match[1] + part.trim() + match[3], depth + 1));
    if (out.length > 256) throw new Error('Too many Skill path patterns');
  }
  return out;
}

export function splitPathInFrontmatter(input: string | string[]): string[] {
  if (Array.isArray(input)) {
    return input.flatMap(splitPathInFrontmatter)
  }
  if (typeof input !== 'string') {
    return []
  }
  // Split by comma while respecting braces
  const parts: string[] = []
  let current = ''
  let braceDepth = 0

  for (let i = 0; i < input.length; i++) {
    const char = input[i]

    if (char === '{') {
      braceDepth++
      current += char
    } else if (char === '}') {
      braceDepth--
      current += char
    } else if (char === ',' && braceDepth === 0) {
      // Split here - we're at a comma outside of braces
      const trimmed = current.trim()
      if (trimmed) {
        parts.push(trimmed)
      }
      current = ''
    } else {
      current += char
    }
  }

  // Add the last part
  const trimmed = current.trim()
  if (trimmed) {
    parts.push(trimmed)
  }

  // Expand brace patterns in each part
  return parts
    .filter(p => p.length > 0)
    .flatMap(pattern => expandBraces(pattern))
}

/** Reference loadSkillsDir.ts path normalization. Match-all is unconditional. */
export function parseSkillPaths(value: string | string[] | undefined): string[] | undefined {
  if (!value) return;
  const values = Array.isArray(value) ? value : [value];
  if (values.length > 128 || values.some(item => item.length > 2048))
    throw new Error('Skill path pattern exceeds limit');
  const patterns = splitPathInFrontmatter(value)
    .map(pattern => pattern.endsWith('/**') ? pattern.slice(0, -3) : pattern)
    .filter(Boolean);
  if (patterns.length > 256) throw new Error('Too many Skill path patterns');
  return patterns.length === 0 || patterns.every(p => p === '**') ? undefined : patterns;
}

/** Same gitignore-style matching as reference conditional skills; the caller
 * supplies verified file receipts and the workspace boundary. */
export function matchesSkillPaths(patterns: readonly string[], filePath: string, cwd: string): boolean {
  const relativePath = relative(resolve(cwd), resolve(cwd, filePath));
  if (!relativePath || relativePath === '..' || relativePath.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) || isAbsolute(relativePath)) return false;
  return ignore().add([...patterns]).ignores(relativePath.split('\\').join('/'));
}
