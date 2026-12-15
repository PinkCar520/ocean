import React, { type ReactNode } from 'react'
import { Box, Text } from 'ink'
import { cliColors } from '../../design/tokens.js'
import { CursorText } from '../../terminal/CursorText.js'
import type { OptionWithDescription } from './option-types.js'
import type { SelectInputEditor } from './input-editor.js'
import { SelectOption } from './select-option.js'

type Props<T> = {
  option: Extract<OptionWithDescription<T>, { type: 'input' }>
  isFocused: boolean
  isSelected: boolean
  shouldShowDownArrow: boolean
  shouldShowUpArrow: boolean
  maxIndexWidth: number
  index: number
  editor?: SelectInputEditor<T>
  layout: 'compact' | 'expanded'
  children?: ReactNode
  showLabel?: boolean
}

/** Reference SelectInputOption text rendering. The owning interaction
 * supplies its editor state and routes keys through shared Cursor/editCursor.
 * No independent useInput, clipboard IO, or external-editor side effects. */
export function SelectInputOption<T>({
  option, isFocused, isSelected, shouldShowDownArrow, shouldShowUpArrow,
  maxIndexWidth, index, editor, layout, children, showLabel: showLabelProp = false,
}: Props<T>): React.ReactNode {
  const inputValue = editor && editor.value === option.value ? editor.text : option.initialValue ?? ''
  const isEditing = isFocused && !!editor && editor.value === option.value && editor.active
  const showLabel = showLabelProp || option.showLabelWithValue === true
  const descriptionPaddingLeft = layout === 'expanded' ? maxIndexWidth + 3 : maxIndexWidth + 4
  const placeholder = option.placeholder || (typeof option.label === 'string' ? option.label : undefined)
  const input = isEditing && editor
    ? <CursorText value={inputValue} offset={editor.offset} columns={Math.max(2, editor.columns)}
        active={true} maxLines={3} placeholder={placeholder} />
    : <Text color={inputValue ? undefined : cliColors.muted}>{inputValue || placeholder || option.label}</Text>

  return (
    <Box flexDirection="column" flexShrink={0}>
      <SelectOption
        isFocused={isFocused}
        isSelected={isSelected}
        shouldShowDownArrow={shouldShowDownArrow}
        shouldShowUpArrow={shouldShowUpArrow}
        declareCursor={!isEditing}
      >
        <Box flexDirection="row" flexShrink={layout === 'compact' ? 0 : undefined}>
          <Text dimColor>{`${index}.`.padEnd(maxIndexWidth + 2)}</Text>
          {children}
          {showLabel ? (
            <>
              <Text color={isFocused ? cliColors.permission : undefined}>{option.label}</Text>
              {isEditing || inputValue ? (
                <>
                  <Text color={isFocused ? cliColors.permission : undefined}>{option.labelValueSeparator ?? ', '}</Text>
                  {input}
                </>
              ) : null}
            </>
          ) : input}
        </Box>
      </SelectOption>
      {option.description && (
        <Box paddingLeft={descriptionPaddingLeft}>
          <Text dimColor={option.dimDescription !== false}
            color={isSelected ? cliColors.success : isFocused ? cliColors.permission : undefined}>
            {option.description}
          </Text>
        </Box>
      )}
      {layout === 'expanded' && <Text> </Text>}
    </Box>
  )
}
