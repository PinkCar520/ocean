// Reference FileReadTool/UI.tsx, with Ocean receipt and Ink host boundaries.
// Raw model or file text must not introduce terminal control sequences.
import * as React from 'react';
import { Box, Text } from 'ink';
import { formatFileSize } from '@ocean/local-tools/utils/format.js';
import { cliColors } from '../../ui/design/tokens.js';
import type { Input } from '@ocean/local-tools/tools/FileReadTool/FileReadTool.js';

type Output =
  | { type: 'text'; file: { numLines: number; truncated: boolean } }
  | { type: 'image'; file: { originalSize: number } }
  | { type: 'notebook'; file: { cellCount: number } }
  | { type: 'parts'; file: { count: number } }
  | { type: 'file_unchanged' };

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const safe = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, char => char === '\r' ? ' ' : '\\x' + char.charCodeAt(0).toString(16).padStart(2, '0'));

/** Project only fields supported by real Host receipts; never decode image
 * bytes, expose temporary files or infer counts from arbitrary JSON. */
export function readPresentationOutput(receipt: unknown): Output | undefined {
  const value = record(receipt);
  if (value.error || value.success === false) return undefined;
  const data = record(value.data);
  if (data.kind === 'image') {
    const size = data.originalSize ?? data.size;
    return count(size) ? { type:'image', file:{ originalSize:size } } : undefined;
  }
  if (data.kind === 'notebook') return count(data.cellCount) ? { type:'notebook',file:{cellCount:data.cellCount} } : undefined;
  if (data.kind === 'pdf_pages' && count(data.firstPage) && count(data.lastPage) && data.firstPage > 0 && data.lastPage >= data.firstPage) {
    return { type:'parts',file:{count:data.lastPage-data.firstPage+1} };
  }
  if (count(data.linesRead)) return { type:'text',file:{numLines:data.linesRead,truncated:data.truncated===true} };
  return undefined;
}

function MessageResponse({children,height}: {children:React.ReactNode;height?:number}) {
  return <Box paddingLeft={2} height={height}><Text dimColor>└ </Text><Box flexShrink={1}>{children}</Box></Box>;
}
function FilePathLink({children}: {filePath:string;children:React.ReactNode}) {
  // No OSC 8 escape insertion for untrusted model-supplied paths.
  return <>{children}</>;
}
function getDisplayPath(path: string) { return safe(path).slice(0,160); }

export function renderToolUseMessage({
  path,
  offset,
  limit,
  pages
}: Partial<Input>, {
  verbose
}: {
  verbose: boolean;
}): React.ReactNode {
  if (!path) {
    return null;
  }

  const displayPath = verbose ? safe(path).slice(0, 2000) : getDisplayPath(path);
  if (pages) {
    return <>
        <FilePathLink filePath={path}>{displayPath}</FilePathLink>
        {` · pages ${safe(pages).slice(0,32)}`}
      </>;
  }
  if (verbose && (offset !== undefined || limit !== undefined)) {
    const startLine = (offset ?? 0) + 1;
    const lineRange = limit ? `lines ${startLine}-${startLine + limit - 1}` : `from line ${startLine}`;
    return <>
        <FilePathLink filePath={path}>{displayPath}</FilePathLink>
        {` · ${lineRange}`}
      </>;
  }
  return <FilePathLink filePath={path}>{displayPath}</FilePathLink>;
}
/** Expanded transcript rendering consumes only the confirmed text receipt.
 * Never expose binary data or raw terminal controls. The compact result
 * remains the reference one-line summary. */
export function expandedReadPreview(receipt: unknown, verbose: boolean): string | undefined {
  if (!verbose || readPresentationOutput(receipt)?.type !== 'text') return undefined;
  const content = record(record(receipt).data).content;
  if (typeof content !== 'string' || !content) return undefined;
  const text = safe(content);
  return text.length > 2000 ? text.slice(0, 2000) + '…' : text;
}

export function renderToolResultMessage(output: Output, receipt?: unknown, verbose = false): React.ReactNode {
  // TODO: Render recursively
  switch (output.type) {
    case 'image':
      {
        const {
          originalSize
        } = output.file;
        const formattedSize = formatFileSize(originalSize);
        return <MessageResponse height={1}>
          <Text>Read image ({formattedSize})</Text>
        </MessageResponse>;
      }
    case 'notebook':
      {
        const {
          cellCount
        } = output.file;
        if (cellCount < 1) {
          return <MessageResponse><Text color={cliColors.danger}>No cells found in notebook</Text></MessageResponse>;
        }
        return <MessageResponse height={1}>
          <Text>
            Read <Text bold>{cellCount}</Text> cells
          </Text>
        </MessageResponse>;
      }
    case 'parts':
      {
        return <MessageResponse height={1}>
          <Text>
            Read <Text bold>{output.file.count}</Text>{' '}
            {output.file.count === 1 ? 'page' : 'pages'}
          </Text>
        </MessageResponse>;
      }
    case 'text':
      {
        const {
          numLines
        } = output.file;
        const preview = expandedReadPreview(receipt, verbose);
        return <MessageResponse height={preview === undefined ? 1 : undefined}>
          <Box flexDirection="column">
            <Text>
              Read <Text bold>{numLines}{output.file.truncated ? '+' : ''}</Text>{' '}
              {numLines === 1 ? 'line' : 'lines'}
            </Text>
            {preview !== undefined && <Text dimColor>{preview}</Text>}
          </Box>
        </MessageResponse>;
      }
    case 'file_unchanged':
      {
        return <MessageResponse height={1}>
          <Text dimColor>Unchanged since last read</Text>
        </MessageResponse>;
      }
  }
}
export function renderToolUseErrorMessage(result: unknown, {verbose}: {verbose:boolean}): React.ReactNode {
  const message = typeof result === 'string' ? result : 'Tool execution failed';
  if (!verbose && /(?:File does not exist|ENOENT|File not found)/i.test(message)) {
    return <MessageResponse><Text color={cliColors.danger}>File not found</Text></MessageResponse>;
  }
  return <MessageResponse><Text color={cliColors.danger}>{safe(message).slice(0,verbose?2000:320)}</Text></MessageResponse>;
}
export function userFacingName(_input: Partial<Input> | undefined): string { return 'Read'; }
export function getToolUseSummary(input: Partial<Input> | undefined): string | null {
  return input?.path ? getDisplayPath(input.path) : null;
}
