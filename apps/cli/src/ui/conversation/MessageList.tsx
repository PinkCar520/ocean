import { cliSymbols } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React, { useState, useEffect } from 'react';
import { Box, Text, useStdout } from 'ink';
import type { ModelMessage } from 'ai';
import type { StreamMode } from '../../llm/contentStream.js';
import { referencePromptForHistory, referenceSummaries } from '../references/contextReferences.js';
import { ToolCallDisplay, projectToolHistory, groupReadSearchHistory, type DisplayToolCall, type DisplayToolResult } from './ToolCallDisplay.js';
import { Markdown, StreamingMarkdown } from '../markdown/Markdown.js';
import { executionStatusDetails, fitExecutionStatus, type ExecutionProgress } from './executionProgress.js';
import { projectAssistantContent, type AssistantContentBlock } from './assistantContent.js';

// Spinner animation frames for "thinking" state
const SPINNERS = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

interface MessageListProps {
  messages: ModelMessage[];
  streamingText: string;
  pendingAssistant?: ModelMessage;
  uncommittedReply?: string;
  isThinking: boolean;
  toolCalls: DisplayToolCall[];
  toolResults: DisplayToolResult[];
  shellProgress?: import('./messageView.js').MessageView['shellProgress'];
  expandToolResults?: boolean;
  approvalCallId?: string;
  commandOutput: string | null;
  commandType: 'help' | 'model' | 'skills' | 'tools' | 'mcp' | 'tasks' | 'error' | null;
  error: string | null;
}

export function MessageList({
  messages,
  streamingText,
  pendingAssistant,
  uncommittedReply,
  isThinking,
  toolCalls,
  toolResults,
  shellProgress,
  expandToolResults = false,
  approvalCallId,
  commandOutput,
  commandType,
  error,
}: MessageListProps) {
  const history = React.useMemo(() => projectToolHistory(messages), [messages]);
  const maxMessages = Math.min(messages.length, 20);
  const start = messages.length - maxMessages;
  const grouped = React.useMemo(() => groupReadSearchHistory(messages, history, start), [messages, history, start]);
  // Use absolute transcript positions, rather than the shifting viewport
  // index. Pending, streaming and committed assistant rows share identity
  // as the observed transcript grows. History window policy is unchanged.
  const rows: Array<{ key: number; message?: ModelMessage; blocks?: AssistantContentBlock[]; historical?: boolean; streaming?: boolean }> = [];
  for (let index = start; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === 'user') rows.push({ key: index, message });
    if (message.role === 'assistant' && (expandToolResults || !grouped.hidden.has(index))) {
      const blocks = projectAssistantContent(message, expandToolResults ? history.get(index) : grouped.groups.get(index));
      if (blocks.length) rows.push({ key: index, blocks, historical: true });
    }
  }
  const liveGroup = { calls: toolCalls, results: toolResults };
  const liveBlocks = pendingAssistant
    ? projectAssistantContent(pendingAssistant, liveGroup)
    : projectAssistantContent(undefined, liveGroup);
  if (streamingText && !pendingAssistant) liveBlocks.push({ kind: 'text', text: streamingText });
  if (liveBlocks.length) rows.push({ key: messages.length, blocks: liveBlocks, streaming: !!streamingText && !pendingAssistant });

  return (
    <Box flexDirection="column" flexGrow={1}>
      {rows.map(row => row.message?.role === 'user'
        ? <Box key={row.key} flexDirection="column" marginBottom={1}>
            <Box>
              <Text bold color={cliColors.success}>{cliSymbols.selection + ' '}</Text>
              <Text bold>{referencePromptForHistory(row.message.content)}</Text>
            </Box>
            {referenceSummaries(row.message.content).map((summary, index) => <Box key={index} paddingLeft={2}><Text dimColor>{'└ ' + summary}</Text></Box>)}
          </Box>
        : <Box key={row.key} flexDirection="column" marginBottom={1}>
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
          </Box>)}

      {!isThinking && !approvalCallId && (history.size > 0 || toolResults.length > 0) &&
        <Text dimColor>Ctrl+O for conversation details</Text>}

      {/* Command output */}
      {commandOutput && (
        <Box flexDirection="column" marginBottom={1}>
          <Box>
            <Text bold
              color={
                commandType === 'error'
                  ? cliColors.warning
                  : commandType === 'help'
                    ? cliColors.foreground
                    : cliColors.success
              }
            >
              {commandOutput}
            </Text>
          </Box>
        </Box>
      )}

      {uncommittedReply && <Box flexDirection="column" marginBottom={1}>
        <Text color={cliColors.warning}>Generated reply — not committed to the session</Text>
        <Markdown>{uncommittedReply}</Markdown>
      </Box>}

      {/* Error */}
      {error && (
        <Box flexDirection="column" marginBottom={1}>
          <Text bold color={cliColors.danger}>{`${cliSymbols.danger} ${error}`}</Text>
        </Box>
      )}
    </Box>
  );
}



/** REPL-owned run status, independent of transcript and composer. */
export function RunStatus({ active, mode, streamingText = '', progress, hasActiveTools = false }: {
  active: boolean; mode?: StreamMode; streamingText?: string; progress?: ExecutionProgress; hasActiveTools?: boolean;
}) {
  // Reference REPL: visible streaming text is the feedback. Ocean retains
  // earlier text across content blocks, so a later thinking/tool phase must
  // still show the run status even when an earlier text block remains visible.
  const visible = active && !(streamingText.trim() && (mode === 'responding' || mode === undefined));
  const { stdout } = useStdout();
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => setFrame(value => (value + 1) % SPINNERS.length), 100);
    return () => clearInterval(timer);
  }, [visible]);
  const label = mode === 'thinking' ? 'Thinking...' : mode === 'responding' ? 'Responding...' : mode === 'tool-input' ? 'Preparing tool...' : mode === 'tool-use' ? 'Running tools...' : 'Working...';
  const { stalled, details, task } = executionStatusDetails(progress, mode, performance.now(), hasActiveTools);
  const presentation = fitExecutionStatus(label, details, task, stdout.columns || 80);
  return visible ? <Box marginBottom={1}><Text color={stalled ? cliColors.warning : cliColors.accent}>{SPINNERS[frame]} {presentation.label}</Text><Text dimColor>{presentation.suffix}</Text></Box> : null;
}
