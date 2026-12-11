import React from 'react';
import { Box, Text } from 'ink';
import { cliSymbols } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import { referencePromptForHistory, referenceSummaries } from '../references/contextReferences.js';
import { ToolCallDisplay } from './ToolCallDisplay.js';
import { Markdown, StreamingMarkdown } from '../markdown/Markdown.js';
import type { RenderableMessage } from './renderableMessage.js';

export interface MessageRowProps {
  message: RenderableMessage;
  verbose: boolean;
  columns: number;
  approvalCallId?: string;
  shellProgress?: import('./messageView.js').MessageView['shellProgress'];
}

/** Reference MessageRow static/streaming decision, adapted to observed Ocean rows. */
export function isMessageStreaming(message:RenderableMessage):boolean {
  return !!message.streaming || !message.historical && message.type === 'assistant';
}
export function allToolsResolved(message:RenderableMessage):boolean {
  return (message.blocks ?? []).every(block => block.kind !== 'tools' || block.group.calls.every(call =>
    block.group.results.some(result => result.id === call.id && result.name === call.name)));
}
export function shouldRenderStatically(message:RenderableMessage):boolean {
  return !isMessageStreaming(message) && allToolsResolved(message);
}

function MessageRowImpl({message:row,verbose:expandToolResults,approvalCallId,shellProgress}:MessageRowProps):React.ReactNode {
  return row.message?.role === 'user'
        ? <Box flexDirection="column" marginBottom={1}>
            <Box>
              <Text bold color={cliColors.success}>{cliSymbols.selection + ' '}</Text>
              <Text bold>{referencePromptForHistory(row.message.content)}</Text>
            </Box>
            {referenceSummaries(row.message.content).map((summary, index) => <Box key={index} paddingLeft={2}><Text dimColor>{'└ ' + summary}</Text></Box>)}
          </Box>
        : <Box flexDirection="column" marginBottom={1}>
            {row.blocks?.map((block, index) => block.kind === 'text'
              ? <Box key={'text:' + index}>
                  <Text bold color={cliColors.accent}>{cliSymbols.assistant + ' '}</Text>
                  <Box flexDirection="column" flexShrink={1}>
                    {row.streaming && index === row.blocks!.length - 1
                      ? <StreamingMarkdown>{block.text}</StreamingMarkdown>
                      : <Markdown>{block.text}</Markdown>}
                  </Box>
                </Box>
              : <ToolCallDisplay key={'tools:' + index} toolCalls={block.group.calls} toolResults={block.group.results}
                  historical={row.historical} expanded={expandToolResults} approvalCallId={row.historical ? undefined : approvalCallId} shellProgress={row.historical ? undefined : shellProgress} />)}
          </Box>;
}

/** Conservative memo boundary: never freeze a pending invocation or streaming row. */
export function areMessageRowPropsEqual(prev:MessageRowProps,next:MessageRowProps):boolean {
  if (prev.message !== next.message || prev.verbose !== next.verbose || prev.columns !== next.columns) return false;
  if (prev.approvalCallId !== next.approvalCallId || prev.shellProgress !== next.shellProgress) return false;
  return shouldRenderStatically(next.message);
}
export const MessageRow = React.memo(MessageRowImpl,areMessageRowPropsEqual);
