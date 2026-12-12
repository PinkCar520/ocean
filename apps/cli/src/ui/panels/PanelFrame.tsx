import React, { type ReactNode } from 'react';
import { Box, Text } from 'ink';
import { cliColors } from '../design/tokens.js';

interface PanelFrameProps {
  /** Title rendered in a notch cut into the top border. */
  title: string;
  /** Terminal width; the header is padded to the full frame width. */
  columns: number;
  /** Optional hint row pinned to the bottom inside the frame. */
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * Shared full-width panel chrome: a round border whose top edge carries the
 * panel title, so every modal panel keeps one visual language.
 */
export function PanelFrame({ title, columns, footer, children }: PanelFrameProps) {
  // The notch is `╭`, the ruled run, ` Title ` and `──╮`.
  const ruledColumns = columns - title.length - 6;
  const showBorderTitle = columns >= 10 && ruledColumns >= 0;
  return <Box flexDirection="column" width="100%" marginBottom={1}>
    {showBorderTitle && <Text wrap="truncate-end">
      <Text color={cliColors.muted}>{'╭' + '─'.repeat(ruledColumns)}</Text>
      <Text color={cliColors.info}>{` ${title} `}</Text>
      <Text color={cliColors.muted}>{'──╮'}</Text>
    </Text>}
    <Box flexDirection="column" width="100%" borderStyle="round" borderTop={!showBorderTitle} borderColor={cliColors.muted} paddingRight={1}>
      {children}
      {footer}
    </Box>
  </Box>;
}
