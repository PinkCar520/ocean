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
 * at this file when __filename exists (CommonJS hosts and tests, where
 * node_modules lookup starts beside Core or the bundle), otherwise walk
 * up from the working directory and the entry script (ESM hosts), also
 * probing the monorepo Core location at each level.
 */
function loadGetEncoding(): typeof import('tiktoken').get_encoding {
  if (!getEncoding) {
    const anchors: string[] = [];
    if (typeof __filename !== 'undefined') anchors.push(__filename);
    const starts = [process.cwd(), process.argv[1] ? dirname(process.argv[1]) : undefined];
    for (const start of starts) {
      if (!start) continue;
      let dir = start;
      for (;;) {
        anchors.push(join(dir, 'ocean-tokenizer.js'));
        anchors.push(join(dir, 'packages', 'shared', 'core', 'dist', 'tokenizer.js'));
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
    let lastError: unknown;
    for (const anchor of anchors) {
      try {
        const require = createRequire(pathToFileURL(anchor).href);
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
