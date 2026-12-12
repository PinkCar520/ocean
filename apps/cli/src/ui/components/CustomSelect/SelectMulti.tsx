import React from 'react'
import { Box, Text } from 'ink'
import { cliColors } from '../../design/tokens.js'
import { cliSymbols } from '../../design/symbols.js'
import { SelectOption } from './select-option.js'
import { SelectInputOption } from './select-input-option.js'
import type { SelectInputEditor } from './input-editor.js'
import type { MultiSelectState } from './use-multi-select-state.js'

const figures = { pointer: cliSymbols.selection, tick: cliSymbols.success }

export type SelectMultiProps<T> = {
  state: MultiSelectState<T>
  editor?: SelectInputEditor<T>
  isDisabled?: boolean
  hideIndexes?: boolean
  submitButtonText?: string
  onSubmit?: (values: T[]) => void
}

/** Original multi-select text row and submit rendering with host-owned state. */
export function SelectMulti<T>({
  state, editor, isDisabled = false, hideIndexes = false, submitButtonText, onSubmit,
}: SelectMultiProps<T>): React.ReactNode {
  const options = state.options
  const maxIndexWidth = options.length.toString().length

  return (
    <Box flexDirection="column">
      <Box flexDirection="column">
        {state.visibleOptions.map((option, index) => {
          const isOptionFocused =
            !isDisabled &&
            state.focusedValue === option.value &&
            !state.isSubmitFocused
          const isSelected = state.selectedValues.includes(option.value)

          const isFirstVisibleOption = option.index === state.visibleFromIndex
          const isLastVisibleOption = option.index === state.visibleToIndex - 1
          const areMoreOptionsBelow = state.visibleToIndex < options.length
          const areMoreOptionsAbove = state.visibleFromIndex > 0

          const i = state.visibleFromIndex + index + 1

          if (option.type === 'input') {
            return (
              <Box key={String(option.value)} gap={1}>
                <SelectInputOption option={option} isFocused={isOptionFocused}
                  isSelected={false} shouldShowDownArrow={areMoreOptionsBelow && isLastVisibleOption}
                  shouldShowUpArrow={areMoreOptionsAbove && isFirstVisibleOption}
                  maxIndexWidth={maxIndexWidth} index={i} editor={editor} layout="compact">
                  <Text color={isSelected ? cliColors.success : undefined}>[{isSelected ? figures.tick : ' '}] </Text>
                </SelectInputOption>
              </Box>
            )
          }


          return (
            <Box key={String(option.value)} gap={1}>
              <SelectOption
                isFocused={isOptionFocused}
                isSelected={
                  false /* We show selection state differently for multi-select */
                }
                shouldShowDownArrow={areMoreOptionsBelow && isLastVisibleOption}
                shouldShowUpArrow={areMoreOptionsAbove && isFirstVisibleOption}
                description={option.description}
              >
                {!hideIndexes && (
                  <Text dimColor>{`${i}.`.padEnd(maxIndexWidth)}</Text>
                )}
                <Text color={isSelected ? cliColors.success : undefined}>
                  [{isSelected ? figures.tick : ' '}]
                </Text>
                <Text color={isOptionFocused ? cliColors.permission : undefined}>
                  {option.label}
                </Text>
              </SelectOption>
            </Box>
          )
        })}
      </Box>
      {submitButtonText && onSubmit && (
        <Box marginTop={0} gap={1}>
          {state.isSubmitFocused ? (
            <Text color={cliColors.permission}>{figures.pointer}</Text>
          ) : (
            <Text> </Text>
          )}
          <Box marginLeft={3}>
            <Text
              color={state.isSubmitFocused ? cliColors.permission : undefined}
              bold={true}
            >
              {submitButtonText}
            </Text>
          </Box>
        </Box>
      )}
    </Box>
  )
}
