import React, { type ReactNode } from 'react'
import { Box, Text } from 'ink'
import { useDeclaredCursor } from '../../terminal/DeclaredCursor.js'
import { cursorWidth as stringWidth } from '../../../utils/input/cursorWidth.js'
import { cliColors } from '../../design/tokens.js'
import { cliSymbols } from '../../design/symbols.js'
import { SelectOption } from './select-option.js'
import { SelectInputOption } from './select-input-option.js'
import type { SelectInputEditor } from './input-editor.js'
import type { SelectState } from './use-select-state.js'
export type { OptionWithDescription } from './option-types.js'

const figures = { pointer: cliSymbols.selection, tick: cliSymbols.success, arrowDown: '↓', arrowUp: '↑' }

// Extract text content from ReactNode for width calculation
function getTextContent(node: ReactNode): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (!node) return ''
  if (Array.isArray(node)) return node.map(getTextContent).join('')
  if (React.isValidElement<{ children?: ReactNode }>(node)) {
    return getTextContent(node.props.children)
  }
  return ''
}

export type SelectProps<T> = {
  state: SelectState<T>
  editor?: SelectInputEditor<T>
  isDisabled?: boolean
  hideIndexes?: boolean
  highlightText?: string
  layout?: 'compact' | 'expanded' | 'compact-vertical'
  inlineDescriptions?: boolean
}

/** Reference text-option rendering, driven by the enclosing input owner.
 * Input options render through the same controlled editor port. */
export function Select<T>({
  state, editor, isDisabled = false, hideIndexes = false, highlightText,
  layout = 'compact', inlineDescriptions = false,
}: SelectProps<T>): React.ReactNode {
  const options = state.options
  const renderInput = (option: Extract<(typeof options)[number], { type: 'input' }> & { index: number }, layout: 'compact' | 'expanded') => (
    <SelectInputOption key={String(option.value)} option={option}
      isFocused={!isDisabled && state.focusedValue === option.value}
      isSelected={state.value === option.value}
      shouldShowDownArrow={state.visibleToIndex < options.length && option.index === state.visibleToIndex - 1}
      shouldShowUpArrow={state.visibleFromIndex > 0 && option.index === state.visibleFromIndex}
      maxIndexWidth={options.length.toString().length} index={option.index + 1}
      editor={editor} layout={layout} showLabel={inlineDescriptions} />
  )
  const styles = {
    container: () => ({ flexDirection: 'column' as const }),
    highlightedText: () => ({ bold: true }),
  }

  if (layout === 'expanded') {
    const maxIndexWidth = state.options.length.toString().length

    return (
      <Box {...styles.container()}>
        {state.visibleOptions.map((option, index) => {
          const isFirstVisibleOption = option.index === state.visibleFromIndex
          const isLastVisibleOption = option.index === state.visibleToIndex - 1
          const areMoreOptionsBelow = state.visibleToIndex < options.length
          const areMoreOptionsAbove = state.visibleFromIndex > 0

          const i = state.visibleFromIndex + index + 1

          const isFocused = !isDisabled && state.focusedValue === option.value
          const isSelected = state.value === option.value

          if (option.type === 'input') return renderInput(option, 'expanded')
          // Handle text type options
          let label: ReactNode = option.label

          // Only apply highlight when label is a string
          if (
            typeof option.label === 'string' &&
            highlightText &&
            option.label.includes(highlightText)
          ) {
            const labelText = option.label
            const index = labelText.indexOf(highlightText)

            label = (
              <>
                {labelText.slice(0, index)}
                <Text {...styles.highlightedText()}>{highlightText}</Text>
                {labelText.slice(index + highlightText.length)}
              </>
            )
          }

          const isOptionDisabled = option.disabled === true
          const optionColor = isOptionDisabled
            ? undefined
            : isSelected
              ? cliColors.success
              : isFocused
                ? cliColors.permission
                : undefined

          return (
            <Box
              key={String(option.value)}
              flexDirection="column"
              flexShrink={0}
            >
              <SelectOption
                isFocused={isFocused}
                isSelected={isSelected}
                shouldShowDownArrow={areMoreOptionsBelow && isLastVisibleOption}
                shouldShowUpArrow={areMoreOptionsAbove && isFirstVisibleOption}
              >
                <Text dimColor={isOptionDisabled} color={optionColor}>
                  {label}
                </Text>
              </SelectOption>
              {option.description && (
                <Box paddingLeft={2}>
                  <Text
                    dimColor={
                      isOptionDisabled || option.dimDescription !== false
                    }
                    color={optionColor}
                  >
                    {option.description}
                  </Text>
                </Box>
              )}
              <Text> </Text>
            </Box>
          )
        })}
      </Box>
    )
  }

  if (layout === 'compact-vertical') {
    const maxIndexWidth = hideIndexes
      ? 0
      : state.options.length.toString().length

    return (
      <Box {...styles.container()}>
        {state.visibleOptions.map((option, index) => {
          const isFirstVisibleOption = option.index === state.visibleFromIndex
          const isLastVisibleOption = option.index === state.visibleToIndex - 1
          const areMoreOptionsBelow = state.visibleToIndex < options.length
          const areMoreOptionsAbove = state.visibleFromIndex > 0

          const i = state.visibleFromIndex + index + 1

          const isFocused = !isDisabled && state.focusedValue === option.value
          const isSelected = state.value === option.value

          if (option.type === 'input') return renderInput(option, 'compact')
          // Handle text type options
          let label: ReactNode = option.label

          // Only apply highlight when label is a string
          if (
            typeof option.label === 'string' &&
            highlightText &&
            option.label.includes(highlightText)
          ) {
            const labelText = option.label
            const index = labelText.indexOf(highlightText)

            label = (
              <>
                {labelText.slice(0, index)}
                <Text {...styles.highlightedText()}>{highlightText}</Text>
                {labelText.slice(index + highlightText.length)}
              </>
            )
          }

          const isOptionDisabled = option.disabled === true

          return (
            <Box
              key={String(option.value)}
              flexDirection="column"
              flexShrink={0}
            >
              <SelectOption
                isFocused={isFocused}
                isSelected={isSelected}
                shouldShowDownArrow={areMoreOptionsBelow && isLastVisibleOption}
                shouldShowUpArrow={areMoreOptionsAbove && isFirstVisibleOption}
              >
                <>
                  {!hideIndexes && (
                    <Text dimColor>{`${i}.`.padEnd(maxIndexWidth + 1)}</Text>
                  )}
                  <Text
                    dimColor={isOptionDisabled}
                    color={
                      isOptionDisabled
                        ? undefined
                        : isSelected
                          ? cliColors.success
                          : isFocused
                            ? cliColors.permission
                            : undefined
                    }
                  >
                    {label}
                  </Text>
                </>
              </SelectOption>
              {option.description && (
                <Box paddingLeft={hideIndexes ? 4 : maxIndexWidth + 4}>
                  <Text
                    dimColor={
                      isOptionDisabled || option.dimDescription !== false
                    }
                    color={
                      isOptionDisabled
                        ? undefined
                        : isSelected
                          ? cliColors.success
                          : isFocused
                            ? cliColors.permission
                            : undefined
                    }
                  >
                    {option.description}
                  </Text>
                </Box>
              )}
            </Box>
          )
        })}
      </Box>
    )
  }

  const maxIndexWidth = hideIndexes ? 0 : state.options.length.toString().length

  // Check if any visible options have descriptions (for two-column layout)
  // Also check that there are NO input options, since they're not supported in two-column layout
  // Skip two-column layout when inlineDescriptions is enabled
  const hasInputOptions = state.visibleOptions.some(opt => opt.type === 'input')
  const hasDescriptions =
    !inlineDescriptions &&
    !hasInputOptions &&
    state.visibleOptions.some(opt => opt.description)

  // Pre-compute option data for two-column layout
  const optionData = state.visibleOptions.map((option, index) => {
    const isFirstVisibleOption = option.index === state.visibleFromIndex
    const isLastVisibleOption = option.index === state.visibleToIndex - 1
    const areMoreOptionsBelow = state.visibleToIndex < options.length
    const areMoreOptionsAbove = state.visibleFromIndex > 0
    const i = state.visibleFromIndex + index + 1
    const isFocused = !isDisabled && state.focusedValue === option.value
    const isSelected = state.value === option.value
    const isOptionDisabled = option.disabled === true

    let label: ReactNode = option.label
    if (
      typeof option.label === 'string' &&
      highlightText &&
      option.label.includes(highlightText)
    ) {
      const labelText = option.label
      const idx = labelText.indexOf(highlightText)
      label = (
        <>
          {labelText.slice(0, idx)}
          <Text {...styles.highlightedText()}>{highlightText}</Text>
          {labelText.slice(idx + highlightText.length)}
        </>
      )
    }

    return {
      option,
      index: i,
      label,
      isFocused,
      isSelected,
      isOptionDisabled,
      shouldShowDownArrow: areMoreOptionsBelow && isLastVisibleOption,
      shouldShowUpArrow: areMoreOptionsAbove && isFirstVisibleOption,
    }
  })

  // Calculate max label width for alignment when descriptions exist
  if (hasDescriptions) {
    const maxLabelWidth = Math.max(
      ...optionData.map(data => {
        if (data.option.type === 'input') return 0
        const labelText = getTextContent(data.option.label)
        // Width: indicator (1) + space (1) + index + label + space + checkmark (1)
        const indexWidth = hideIndexes ? 0 : maxIndexWidth + 2
        const checkmarkWidth = data.isSelected ? 2 : 0
        return 2 + indexWidth + stringWidth(labelText) + checkmarkWidth
      }),
    )

    return (
      <Box {...styles.container()}>
        {optionData.map(data => {
          if (data.option.type === 'input') {
            // Input options not supported in two-column layout
            return null
          }
          const labelText = getTextContent(data.option.label)
          const indexWidth = hideIndexes ? 0 : maxIndexWidth + 2
          const checkmarkWidth = data.isSelected ? 2 : 0
          const currentLabelWidth =
            2 + indexWidth + stringWidth(labelText) + checkmarkWidth
          const padding = maxLabelWidth - currentLabelWidth

          return (
            <TwoColumnRow
              key={String(data.option.value)}
              isFocused={data.isFocused}
            >
              {/* Label part - no gap, handle spacing explicitly */}
              <Box flexDirection="row" flexShrink={0}>
                {data.isFocused ? (
                  <Text color={cliColors.permission}>{figures.pointer}</Text>
                ) : data.shouldShowDownArrow ? (
                  <Text dimColor>{figures.arrowDown}</Text>
                ) : data.shouldShowUpArrow ? (
                  <Text dimColor>{figures.arrowUp}</Text>
                ) : (
                  <Text> </Text>
                )}
                <Text> </Text>
                <Text
                  dimColor={data.isOptionDisabled}
                  color={
                    data.isOptionDisabled
                      ? undefined
                      : data.isSelected
                        ? cliColors.success
                        : data.isFocused
                          ? cliColors.permission
                          : undefined
                  }
                >
                  {!hideIndexes && (
                    <Text dimColor>
                      {`${data.index}.`.padEnd(maxIndexWidth + 2)}
                    </Text>
                  )}
                  {data.label}
                </Text>
                {data.isSelected && (
                  <Text color={cliColors.success}> {figures.tick}</Text>
                )}
                {/* Padding to align descriptions */}
                {padding > 0 && <Text>{' '.repeat(padding)}</Text>}
              </Box>
              {/* Description part */}
              <Box flexGrow={1} marginLeft={2}>
                <Text
                  wrap="wrap"
                  dimColor={
                    data.isOptionDisabled ||
                    data.option.dimDescription !== false
                  }
                  color={
                    data.isOptionDisabled
                      ? undefined
                      : data.isSelected
                        ? cliColors.success
                        : data.isFocused
                          ? cliColors.permission
                          : undefined
                  }
                >
                  {data.option.description || ' '}
                </Text>
              </Box>
            </TwoColumnRow>
          )
        })}
      </Box>
    )
  }

  return (
    <Box {...styles.container()}>
      {state.visibleOptions.map((option, index) => {
        if (option.type === 'input') return renderInput(option, 'compact')
        // Handle text type options
        let label: ReactNode = option.label

        // Only apply highlight when label is a string
        if (
          typeof option.label === 'string' &&
          highlightText &&
          option.label.includes(highlightText)
        ) {
          const labelText = option.label
          const index = labelText.indexOf(highlightText)

          label = (
            <>
              {labelText.slice(0, index)}
              <Text {...styles.highlightedText()}>{highlightText}</Text>
              {labelText.slice(index + highlightText.length)}
            </>
          )
        }

        const isFirstVisibleOption = option.index === state.visibleFromIndex
        const isLastVisibleOption = option.index === state.visibleToIndex - 1
        const areMoreOptionsBelow = state.visibleToIndex < options.length
        const areMoreOptionsAbove = state.visibleFromIndex > 0

        const i = state.visibleFromIndex + index + 1

        const isFocused = !isDisabled && state.focusedValue === option.value
        const isSelected = state.value === option.value
        const isOptionDisabled = option.disabled === true

        return (
          <SelectOption
            key={String(option.value)}
            isFocused={isFocused}
            isSelected={isSelected}
            shouldShowDownArrow={areMoreOptionsBelow && isLastVisibleOption}
            shouldShowUpArrow={areMoreOptionsAbove && isFirstVisibleOption}
          >
            <Box flexDirection="row" flexShrink={0}>
              {!hideIndexes && (
                <Text dimColor>{`${i}.`.padEnd(maxIndexWidth + 2)}</Text>
              )}
              <Text
                dimColor={isOptionDisabled}
                color={
                  isOptionDisabled
                    ? undefined
                    : isSelected
                      ? cliColors.success
                      : isFocused
                        ? cliColors.permission
                        : undefined
                }
              >
                {label}
                {inlineDescriptions && option.description && (
                  <Text
                    dimColor={
                      isOptionDisabled || option.dimDescription !== false
                    }
                  >
                    {' '}
                    {option.description}
                  </Text>
                )}
              </Text>
            </Box>
            {!inlineDescriptions && option.description && (
              <Box flexShrink={99} marginLeft={2}>
                <Text
                  wrap="wrap"
                  dimColor={isOptionDisabled || option.dimDescription !== false}
                  color={
                    isOptionDisabled
                      ? undefined
                      : isSelected
                        ? cliColors.success
                        : isFocused
                          ? cliColors.permission
                          : undefined
                  }
                >
                  {option.description}
                </Text>
              </Box>
            )}
          </SelectOption>
        )
      })}
    </Box>
  )
}

// Row container for the two-column (label + description) layout. Unlike
// the other Select layouts, this one doesn't render through SelectOption →
// ListItem, so it declares the native cursor directly. Parks the cursor
// on the pointer indicator so screen readers / magnifiers track focus.
function TwoColumnRow({
  isFocused,
  children,
}: {
  isFocused: boolean
  children: ReactNode
}): React.ReactNode {
  const cursorRef = useDeclaredCursor({
    line: 0,
    column: 0,
    active: isFocused,
  })
  return (
    <Box ref={cursorRef} flexDirection="row">
      {children}
    </Box>
  )
}
