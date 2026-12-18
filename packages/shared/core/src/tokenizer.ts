import { createRequire } from 'node:module';
import { join } from 'node:path';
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
 */
function loadGetEncoding(): typeof import('tiktoken').get_encoding {
  if (!getEncoding) {
    // Bundled CommonJS hosts have no import.meta.url; anchor resolution
    // at the bundle file so node_modules lookup starts beside it.
    const base = import.meta.url ??
      (typeof __filename !== 'undefined'
        ? pathToFileURL(__filename).href
        : pathToFileURL(join(process.cwd(), 'ocean-tokenizer.js')).href);
    const require = createRequire(base);
    getEncoding = (require('tiktoken') as typeof import('tiktoken')).get_encoding;
  }
  return getEncoding;
}

export function countTextTokens(text: string, encoding: TokenEncoding = 'o200k_base'): number {
  if (encoding !== 'cl100k_base' && encoding !== 'o200k_base') throw new Error('Unsupported token encoding');
  let encoder = encoders.get(encoding);
  if (!encoder) { encoder = loadGetEncoding()(encoding); encoders.set(encoding, encoder); }
  return encoder.encode(text, [], []).length;
}
