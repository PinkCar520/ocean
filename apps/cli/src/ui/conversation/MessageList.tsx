import { cliSymbols } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React, { useState, useEffect } from 'react';
import { Box, Text, useStdout } from 'ink';
import type { ModelMessage } from 'ai';
import { visibleAssistantText } from '../../llm/messages.js';
import type { StreamMode } from '../../llm/contentStream.js';
import { referencePromptForHistory, referenceSummaries } from '../references/contextReferences.js';
import { ToolCallDisplay, projectToolHistory, groupReadSearchHistory, type DisplayToolCall, type DisplayToolResult } from './ToolCallDisplay.js';
import { Markdown, StreamingMarkdown } from '../markdown/Markdown.js';
import { executionStatusDetails, fitExecutionStatus, type ExecutionProgress } from './executionProgress.js';

// Spinner animation frames for "thinking" state
const SPINNERS = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/** Extract readable text from string or AI SDK content parts. */
function extractText(content: unknown): string {
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string'
          && (parsed.type === 'text' || parsed.type === undefined)) {
          return parsed.text;
        }
      } catch { /* not JSON, render as-is */ }
    }
    return content;
  }
  if (Array.isArray(content)) return content.map(extractText).join('');
  if (content && typeof content === 'object' && (content as { type?: unknown }).type === 'text' && typeof (content as { text?: unknown }).text === 'string') {
    return (content as { text: string }).text;
  }
  return '';
}

interface MessageListProps {
  messages: ModelMessage[];
  streamingText: string;
  pendingAssistant?: ModelMessage;
  uncommittedReply?: string;
  isThinking: boolean;
  toolCalls: DisplayToolCall[];
  toolResults: DisplayToolResult[];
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
  expandToolResults = false,
  approvalCallId,
  commandOutput,
  commandType,
  error,
}: MessageListProps) {
  const pendingText = visibleAssistantText(pendingAssistant);
  const history = React.useMemo(() => projectToolHistory(messages), [messages]);
  const maxMessages = Math.min(messages.length, 20);
  const start = messages.length - maxMessages;
  const displayMessages = messages.slice(start);
  const grouped = React.useMemo(() => groupReadSearchHistory(messages, history, start), [messages, history, start]);

  return (
    <Box flexDirection="column" flexGrow={1}>
      {/* Previous messages */}
      {displayMessages.map((msg, i) => {
        if (msg.role === 'user') {
          return (
            <Box key={i} flexDirection="column" marginBottom={1}>
              <Box>
                <Text bold color={cliColors.success}>
                  {cliSymbols.selection + ' '}
                </Text>
                <Text bold>
                  {referencePromptForHistory(msg.content)}
                </Text>
              </Box>
              {referenceSummaries(msg.content).map((summary, index) => <Box key={index} paddingLeft={2}><Text dimColor>{'└ ' + summary}</Text></Box>)}
            </Box>
          );
        }

        if (msg.role === 'assistant') {
          const index = start + i;
          if (!expandToolResults && grouped.hidden.has(index)) return null;
          const content = extractText(msg.content);
          const group = expandToolResults ? history.get(index) : grouped.groups.get(index);
          if (!content.trim() && !group) return null;

          return (
            <Box key={i} flexDirection="column" marginBottom={1}>
              {!!content.trim() && <Box>
                <Text bold color={cliColors.accent}>{cliSymbols.assistant + ' '}</Text>
                <Box flexDirection="column" flexShrink={1}>
                  <Markdown>{content}</Markdown>
                </Box>
              </Box>}
              {group && <ToolCallDisplay toolCalls={group.calls} toolResults={group.results} historical expanded={expandToolResults} />}
            </Box>
          );
        }

        return null;
      })}

      {/* Completed provider message arrives before its durable receipt.
          Retire the delta buffer in the same state transition. */}
      {!!pendingText && <Box flexDirection="column" marginBottom={1}>
        <Box><Text bold color={cliColors.accent}>{cliSymbols.assistant + ' '}</Text>
          <Box flexDirection="column" flexShrink={1}><Markdown>{pendingText}</Markdown></Box>
        </Box>
      </Box>}

      {/* Active tool calls */}
      {toolCalls.length > 0 && (
        <ToolCallDisplay toolCalls={toolCalls} toolResults={toolResults} expanded={expandToolResults} approvalCallId={approvalCallId} />
      )}

      {!isThinking && !approvalCallId && (history.size > 0 || toolResults.length > 0) &&
        <Text dimColor>Ctrl+O for conversation details</Text>}

      {/* Streaming text itself is the output feedback; no separate cursor row. */}
      {streamingText && (
        <Box flexDirection="column" marginBottom={1}>
          <Box>
            <Text bold color={cliColors.accent}>{cliSymbols.assistant + ' '}</Text>
            <Box flexDirection="column" flexShrink={1}>
              <StreamingMarkdown>{streamingText}</StreamingMarkdown>
            </Box>
          </Box>
        </Box>
      )}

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
