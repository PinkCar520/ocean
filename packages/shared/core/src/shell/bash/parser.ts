// Adapt the reference parser.ts host boundary to Node (no Bun feature gates
// or Claude analytics). The complete reference parser and AST walker are
// retained in bashParser.ts and ast.ts.
import { getParserModule, ensureParserInitialized, type TsNode } from './bashParser.js';
export type Node = TsNode;
export const PARSE_ABORTED = Symbol('parse-aborted');
export function parseCommandRawSync(command: string): Node | null | typeof PARSE_ABORTED {
  if (!command || command.length > 10000) return null;
  const mod = getParserModule();
  if (!mod) return null;
  try { return mod.parse(command) ?? PARSE_ABORTED; }
  catch { return PARSE_ABORTED; }
}
export async function parseCommandRaw(command: string): Promise<Node | null | typeof PARSE_ABORTED> {
  await ensureParserInitialized();
  return parseCommandRawSync(command);
}
