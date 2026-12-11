import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import { CustomSelect, moveFocus, type SelectOption } from '../components/CustomSelect.js';
import { effortLevels, type ModelEffort } from '../../llm/modelSelection.js';
import type { createModelRouter } from '../../llm/model-router.js';
import { cliColors } from '../design/tokens.js';
import { cliHints } from '../design/symbols.js';
import type { OceanInputHandler } from '../../hooks/useOceanInput.js';

type Router = ReturnType<typeof createModelRouter>;
export function ModelPicker({ router, onSelect, onCancel, inputRouter }: {
  router: Router; onSelect: (model: string | null, effort?: ModelEffort) => void; onCancel: () => void;
  inputRouter?: React.MutableRefObject<OceanInputHandler | null>;
}) {
  const selected = router.getSelection().model;
  const configured = router.listModels();
  const options: SelectOption[] = [
    ...(configured.length ? [{ value: null, label: 'Default (recommended)', description: 'Use ' + router.resolveModel().id }] : []),
    ...configured.map(m => ({ value: m.id, label: m.id, description: '(' + m.provider + ')' })),
  ];
  const [state, setState] = useState(() => ({ index: Math.max(0, options.findIndex(o => o.value === selected)), effort: undefined as ModelEffort | undefined }));
  const live = useRef(state);
  const done = useRef(false);
  const callbacks = useRef({ onSelect, onCancel });
  useLayoutEffect(() => { callbacks.current = { onSelect, onCancel }; }, [onSelect, onCancel]);
  const publish = (next: typeof state) => { live.current = next; setState(next); };
  const handle: OceanInputHandler = (input, key) => {
    if (done.current) return;
    const current = live.current;
    if (key.escape || (key.ctrl && input === 'c')) { done.current = true; callbacks.current.onCancel(); return; }
    if (!options.length) return;
    if (key.upArrow || key.downArrow) {
      publish({ index: moveFocus(current.index, key.upArrow ? -1 : 1, options.length), effort: current.effort });
    } else if (key.leftArrow || key.rightArrow) {
      const effort = router.getEffort(options[current.index].value);
      if (effort) publish({ ...current, effort: effortLevels[moveFocus(effortLevels.indexOf(current.effort ?? effort), key.leftArrow ? -1 : 1, effortLevels.length)] });
    } else if (key.return || /^[1-9]$/.test(input)) {
      const index = key.return ? current.index : Number(input) - 1;
      if (!options[index]) return;
      const model = options[index].value;
      done.current = true;
      callbacks.current.onSelect(model, router.getEffort(model) ? current.effort : undefined);
    }
  };
  const latest = useRef(handle);
  useLayoutEffect(() => { latest.current = handle; });
  const stable = useCallback<OceanInputHandler>((input, key) => latest.current(input, key), []);
  useLayoutEffect(() => {
    if (!inputRouter) return;
    inputRouter.current = stable;
    return () => { if (inputRouter.current === stable) inputRouter.current = null; };
  }, [inputRouter, stable]);
  useInput(stable, { isActive: !inputRouter });
  const { stdout } = useStdout();
  const focused = options[state.index];
  const effort = focused ? router.getEffort(focused.value) : undefined;
  return <Box flexDirection="column">
    <Text bold color={cliColors.permission}>Select model</Text>
    <Text dimColor>Switch between Ocean models. Applies to this session and future interactive sessions.</Text>
    <Box marginTop={1} marginBottom={1} flexDirection="column">
      {options.length ? <CustomSelect options={options} focused={state.index} selected={selected} visibleCount={Math.min(10, Math.max(1, (stdout.rows || 24) - 12))} /> : <Text dimColor>No models configured</Text>}
    </Box>
    {focused && <Text dimColor>{effort ? (state.effort ?? effort) + ' effort · ← → to adjust' : 'Effort not supported for this model'}</Text>}
    <Text dimColor italic>{cliHints.select}</Text>
  </Box>;
}
