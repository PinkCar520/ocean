import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Tiktoken } from 'tiktoken';

export type TokenEncoding = 'cl100k_base' | 'o200k_base';

const encoders = new Map<TokenEncoding, Tiktoken>();
let getEncoding: typeof import('tiktoken').get_encoding | undefined;

/**
 * tiktoken reads its wasm binary eagerly at module load. Loading it
 * lazily keeps hosts that bundle Core into a single file (Desktop
 * workspace host) from crashing at startup when token counting is never
 * used; the tiktoken package only has to be resolvable when it is.
 *
 * Resolution cannot use import.meta: Gateway tests compile Core sources
 * to CommonJS, where import.meta is a compile error. Anchor the require
 * at this file: __filename in CommonJS hosts, otherwise this module's
 * own stack frame (ESM hosts). Anchoring at the real module location is
 * what makes a packaged install work, where Core sits in a pnpm virtual
 * store and tiktoken is only resolvable from inside Core's own
 * node_modules, not from the entry script or working directory. The
 * cwd/entry walk below remains as a fallback for bundled hosts whose
 * stack frames do not name a real file.
 */
function ownModuleAnchor(): string | undefined {
  const stack = new Error().stack ?? '';
  for (const line of stack.split('\n').slice(1)) {
    const url = line.match(/file:\/\/[^\s)]+/);
    if (url) return url[0].replace(/:\d+:\d+$/, '');
    const plain = line.match(/\((\/[^\s)]+|[A-Za-z]:\\[^\s)]+)\)/);
    if (plain) return pathToFileURL(plain[1].replace(/:\d+:\d+$/, '')).href;
  }
  return undefined;
}

function loadGetEncoding(): typeof import('tiktoken').get_encoding {
  if (!getEncoding) {
    const anchors: string[] = [];
    if (typeof __filename !== 'undefined') anchors.push(pathToFileURL(__filename).href);
    const own = ownModuleAnchor();
    if (own) anchors.push(own);
    const starts = [process.cwd(), process.argv[1] ? dirname(process.argv[1]) : undefined];
    for (const start of starts) {
      if (!start) continue;
      let dir = start;
      for (;;) {
        anchors.push(pathToFileURL(join(dir, 'ocean-tokenizer.js')).href);
        anchors.push(pathToFileURL(join(dir, 'packages', 'shared', 'core', 'dist', 'tokenizer.js')).href);
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
    let lastError: unknown;
    for (const anchor of anchors) {
      try {
        const require = createRequire(anchor);
        getEncoding = (require('tiktoken') as typeof import('tiktoken')).get_encoding;
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!getEncoding) throw lastError;
  }
  return getEncoding;
}

export function countTextTokens(text: string, encoding: TokenEncoding = 'o200k_base'): number {
  if (encoding !== 'cl100k_base' && encoding !== 'o200k_base') throw new Error('Unsupported token encoding');
  let encoder = encoders.get(encoding);
  if (!encoder) { encoder = loadGetEncoding()(encoding); encoders.set(encoding, encoder); }
  return encoder.encode(text, [], []).length;
}
