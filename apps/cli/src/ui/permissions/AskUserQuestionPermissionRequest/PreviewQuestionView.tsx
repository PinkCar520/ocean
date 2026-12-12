import React from 'react'
import { Box, Text } from 'ink'
import { cliColors } from '../../design/tokens.js'
import { cliSymbols } from '../../design/symbols.js'
import { PreviewBox } from './PreviewBox.js'
import { QuestionNavigationBar } from './QuestionNavigationBar.js'
import type { QuestionViewProps } from './QuestionView.js'
import { useTerminalSize } from './useTerminalSize.js'
import { safeQuestionText as safe } from './questionLayout.js'

/** Reference side-by-side preview layout; the existing approval router owns
 * all keyboard input. Notes/attachments require a separate trusted contract. */
export function PreviewQuestionView({
  question, questions, currentQuestionIndex, answers, questionState, focusedIndex, isInTextInput,
}: QuestionViewProps): React.ReactNode {
  const allOptions = question.options
  const focusedOption = allOptions[focusedIndex]
  const selectedValue = questionState?.selectedValue
  const previewContent = focusedOption?.preview || null
  const LEFT_PANEL_WIDTH = 30
  const GAP = 4
  const { columns, rows } = useTerminalSize()
  const sideBySide = columns >= 78
  const previewMaxWidth = sideBySide ? columns - LEFT_PANEL_WIDTH - GAP - 6 : columns - 8
  const previewMaxLines = Math.max(1, Math.min(20, rows - 15))
  return (
    <Box flexDirection="column">
      <QuestionNavigationBar questions={questions} currentQuestionIndex={currentQuestionIndex} answers={answers} />
      <Text bold>{safe(question.question)}</Text>
      <Box marginTop={1} flexDirection={sideBySide ? 'row' : 'column'} gap={sideBySide ? GAP : 1}>
        <Box flexDirection="column" width={sideBySide ? LEFT_PANEL_WIDTH : undefined}>
          {allOptions.map((option, index) => {
            const isFocused = focusedIndex === index
            const isSelected = selectedValue === option.label
            return (
              <Box key={option.label} flexDirection="column">
                <Box flexDirection="row">
                  <Text color={isFocused ? cliColors.permission : undefined}>{isFocused ? cliSymbols.selection : ' '}</Text>
                  <Text dimColor> {index + 1}.</Text>
                  <Text color={isSelected ? cliColors.success : isFocused ? cliColors.permission : undefined} bold={isFocused}> {safe(option.label)}</Text>
                  {isSelected && <Text color={cliColors.success}> ✓</Text>}
                </Box>
                <Box marginLeft={4}><Text dimColor>{safe(option.description)}</Text></Box>
              </Box>
            )
          })}
          <Text color={focusedIndex === allOptions.length ? cliColors.permission : undefined}>
            {focusedIndex === allOptions.length ? cliSymbols.selection : ' '} {allOptions.length + 1}. Other
          </Text>
          {isInTextInput && <Text>{safe(questionState?.textInputValue ?? '')}<Text color={cliColors.permission}>▏</Text></Text>}
        </Box>
        <Box flexDirection="column" flexGrow={1}>
          <PreviewBox content={previewContent || 'No preview available'} maxLines={previewMaxLines}
            minWidth={Math.max(0, Math.min(40, previewMaxWidth - 4))} maxWidth={previewMaxWidth} />
        </Box>
      </Box>
      <Box marginTop={1}>
        <Text dimColor>{isInTextInput ? 'Type your answer · Enter to continue' : 'Enter to select · ↑↓ to navigate'}
          {questions.length > 1 && <> · Tab to switch questions</>} · Esc to dismiss</Text>
      </Box>
    </Box>
  )
}
