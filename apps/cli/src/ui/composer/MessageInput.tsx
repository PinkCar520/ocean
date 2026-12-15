import { cliSymbols, terminalRule } from '../design/symbols.js';
import { cliColors } from '../design/tokens.js';
import React, { useMemo, useState, useEffect, useRef, useLayoutEffect } from 'react';
import { Box, Text } from 'ink';
import { useTerminalStdout as useStdout } from '../terminal/useTerminalStdout.js';
import { Cursor } from '../../utils/input/Cursor.js';
import { editCursor } from '../../utils/input/editCursor.js';
import { CursorText } from '../terminal/CursorText.js';
import { useOceanInput, type OceanInputHandler } from '../../hooks/useOceanInput.js';
import { resolveCommandEnter } from '../commands/commandEnter.js';
import { PromptInputFooterSuggestions, type SuggestionItem } from './PromptInputFooterSuggestions.js';
import { useArrowKeyHistory } from '../../hooks/useArrowKeyHistory.js';
import { useHistorySearch } from '../../hooks/useHistorySearch.js';
import { HistorySearchDialog } from './HistorySearchDialog.js';
import { resolveApiKey } from '../../utils/auth.js';
import { startMicrophoneCapture, transcribeCapturedPcm, insertVoiceTranscript } from '../../voice/microphoneCapture.js';
import { finishVoiceOwner, HoldReleaseTimer, isVoiceSpace, SpaceHoldDetector, type VoiceOwner } from '../../voice/pushToTalk.js';
import { requestCliVoiceSession, streamMicrophoneTranscript } from '../../voice/realtimeMicrophone.js';

import { unifiedReferenceSuggestions, type ReferenceExtra } from '../references/referenceExtras.js';
import { FileSuggestionIndex } from '../references/fileSuggestionIndex.js';
import { shellTarget,shellCompletionValue,shellNames,shellHistoryMatch } from './shellCompletion.js';

type InputSuggestion = SuggestionItem;

interface MessageInputProps {
  isWaiting: boolean;
  isThinking: boolean;
  onSubmit: (input: string) => void;
  queueWhileBusy?: boolean;
  onRecallQueuedInput?: () => string | undefined;
  onEmptyCtrlD?: () => void;
  history?: string[];
  loadHistory?: () => readonly string[];
  loadSearchHistory?: () => readonly string[];
  /** 整个 Ink 帧的高度（由 App 通过 measureElement 传入），用于给输入法定位光标 */
  frameHeight?: number;
  /** 输入行之下、除输入框自带底部边框外的行数（如 Ctrl-C 提示） */
  rowsBelowInput?: number;
  /** When false, the input ignores keystrokes (e.g. while an approval prompt is active). */
  isActive?: boolean;
  inputRouter?: React.MutableRefObject<OceanInputHandler | null>;
  stageCommandRef?: React.MutableRefObject<((command: string) => void) | null>;
  onOpenHelp?: (query?: string) => void;
  voiceCancelRef?: React.MutableRefObject<(() => boolean) | null>;
  voiceEnabled?: boolean;
  listReferenceFiles?: (onProgress?: (files: string[]) => void, signal?: AbortSignal) => Promise<string[]>;
  listReferenceExtras?: (onProgress?: (items: ReferenceExtra[]) => void, signal?: AbortSignal) => Promise<ReferenceExtra[]>;
  skillCommands?: readonly CommandDescriptor[];
  listMcpCommands?: (signal?: AbortSignal)=>Promise<CommandDescriptor[]>;
  commandUsage?: ReadonlyMap<string,number>;
  listCommandArguments?: (target:CommandArgumentTarget['command'],signal?:AbortSignal,query?:string)=>Promise<{value:string;label:string;description:string}[]>;
}

import { commandSuggestions, commandArgumentHint, type CommandDescriptor } from '../commands/slashCommands.js';
import { activeReference, completeReferenceAt, formatReference } from '../references/contextReferences.js';
import { findMidInputSlashCommand, replaceCompletionToken, extendReferencePrefix, commandArgumentTarget, type CommandArgumentTarget } from './typeaheadTokens.js';


export function MessageInput({
  isWaiting,
  isThinking,
  onSubmit,
  queueWhileBusy = false,
  onRecallQueuedInput,
  onEmptyCtrlD,
  history = [],
  loadHistory,
  loadSearchHistory,
  isActive = true,
  inputRouter,
  stageCommandRef,
  onOpenHelp,
  voiceCancelRef,
  voiceEnabled = false,
  listReferenceFiles,
  listReferenceExtras,
  skillCommands = [],
  listMcpCommands,
  commandUsage,
  listCommandArguments,
}: MessageInputProps) {
  // Selection is updated synchronously before any subsequent key handler.
  // React state mirrors this model for rendering; callbacks never read a stale index.
  const selectionRef = useRef<{ index: number; start: number; key?: string }>({ index: 0, start: 0 });
  const [selection, setSelection] = useState(selectionRef.current);
  const dismissedRef = useRef<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const resetSelection = () => {
    if (dismissedRef.current !== null) { dismissedRef.current = null; setDismissed(null); }
    if (selectionRef.current.index === 0 && selectionRef.current.start === 0 && !selectionRef.current.key) return;
    const next = { index: 0, start: 0 };
    selectionRef.current = next;
    setSelection(next);
  };
  // Suppress the accepted candidate until the next text edit, even when a
  // middle-token replacement leaves the cursor next to a valid reference.
  const dismissFor = (value: string) => { dismissedRef.current = value; setDismissed(value); };
  const selectedFor = (items: readonly InputSuggestion[], current = selectionRef.current) => {
    if (!current.key) return Math.min(current.index, Math.max(0, items.length - 1));
    const preserved = items.findIndex(item => item.name === current.key);
    return preserved < 0 ? 0 : preserved;
  };
  const MAX_VISIBLE = 10;
  const historyNav = useArrowKeyHistory(() => loadHistory?.() ?? [...history].reverse());
  const historySearch = useHistorySearch(() => loadSearchHistory?.() ?? loadHistory?.() ?? [...history].reverse());
  const searchRecall = useRef(false);

  // 分隔线宽度必须小于终端总宽：写满整行会触发终端自动换行，
  // Ink 按估算行数回退光标时就会错位，表现为每次按键界面整体跳动。
  const { stdout } = useStdout();
  const readColumns = () => {
    const columns = stdout?.columns;
    return columns && columns > 0 ? columns : 80;
  };
  const [terminalColumns, setTerminalColumns] = useState(readColumns);
  const [terminalRows, setTerminalRows] = useState(() => stdout?.rows || 24);
  useEffect(() => {
    if (!stdout) return;
    const handleResize = () => { setTerminalColumns(readColumns()); setTerminalRows(stdout.rows || 24); };
    handleResize();
    stdout.on('resize', handleResize);
    return () => {
      stdout.off('resize', handleResize);
    };
  }, [stdout]);
  const rule = terminalRule(terminalColumns);
  // 输入内容区留 1 列余量（前缀 3 列），避免末行写满整行触发终端自动换行
  const inputWidth = Math.max(1, terminalColumns - 4);

  const referenceFilesRef = useRef<string[]>([]);
  const fileSuggestionIndex = useRef(new FileSuggestionIndex([]));
  const [referenceFiles, renderReferenceFiles] = useState<string[]>([]);
  const setReferenceFiles = (files: string[]) => {
    const previous = referenceFilesRef.current;
    if (previous.length === files.length && previous.every((file,i)=>file===files[i])) return;
    referenceFilesRef.current = files;
    if (!files.length) {
      fileSuggestionIndex.current = new FileSuggestionIndex([]);
      renderReferenceFiles(files);
      return;
    }
    const {index,queryable,done}=FileSuggestionIndex.progressive(files);
    fileSuggestionIndex.current=index;
    renderReferenceFiles(files);
    const publish=()=> {
      if (fileSuggestionIndex.current===index) renderReferenceFiles([...files]);
    };
    // The source index can be queried as soon as its first chunk is ready.
    // Each stage publishes only if it is still the currently owned index.
    void queryable.then(publish).catch(()=>{});
    void done.then(publish).catch(()=>{
      if (fileSuggestionIndex.current===index) {
        fileSuggestionIndex.current=new FileSuggestionIndex([]);
        referenceFilesRef.current=[];
        renderReferenceFiles([]);
      }
    });
  };
  const extraReferencesRef = useRef<ReferenceExtra[]>([]);
  const [extraReferences, renderExtraReferences] = useState<ReferenceExtra[]>([]);
  const setExtraReferences = (items: ReferenceExtra[]) => { extraReferencesRef.current = items; renderExtraReferences(items); };
  const mcpCommandsRef = useRef<CommandDescriptor[]>([]);
  const [mcpCommands, setMcpCommands] = useState<CommandDescriptor[]>([]);
  const argumentsRef=useRef<{command:string;query?:string;items:{value:string;label:string;description:string}[]}>({command:'',items:[]});
  const [argumentItems,setArgumentItems]=useState(argumentsRef.current);
  const shellMatchesRef=useRef<{key:string;items:InputSuggestion[]}>({key:'',items:[]});
  const [shellMatches,setShellMatches]=useState(shellMatchesRef.current);
  // Real filtered suggestions logic
  const getMatches = (val: string, offset: number): InputSuggestion[] => {
    if (historyNav.isActive() || searchRecall.current || dismissedRef.current === val) return [];
    if(val.startsWith('!'))return shellMatchesRef.current.key===JSON.stringify([val,offset])?shellMatchesRef.current.items:[];
    const argument=commandArgumentTarget(val,offset);
    if(argument){
      if(argumentsRef.current.command!==argument.command || (argument.command==='/add-dir'&&argumentsRef.current.query!==argument.query))return [];
      const q=argument.query.toLowerCase();
      return argumentsRef.current.items.filter(item=>argument.command==='/resume'
        ? item.label.toLowerCase().includes(q)||item.value.toLowerCase().startsWith(q)
        : argument.command==='/add-dir' || item.value.toLowerCase().startsWith(q))
        .slice(0,15).map(item=>({name:item.label,desc:item.description,completionValue:argument.command+' '+item.value}));
    }
    const reference = activeReference(val, offset);
    if (reference) {
      return unifiedReferenceSuggestions(fileSuggestionIndex.current.searchWithScores(reference.query,15),extraReferencesRef.current,reference.query)
        .map(item=>({name:formatReference(item.path),desc:item.description,path:item.path,referenceKind:item.kind}));
    }
    const midCommand = findMidInputSlashCommand(val, offset);
    if (!midCommand && (!val.startsWith('/') || val.includes(' ') || offset !== val.length)) return [];
    const search = midCommand ? '/' + midCommand.partialCommand : val;
    return commandSuggestions(search, [...skillCommands,...mcpCommandsRef.current], !!midCommand, commandUsage);
  };

  const updateScroll = (newIndex: number, items: readonly InputSuggestion[]) => {
    const previousStart = selectionRef.current.start;
    const start = newIndex < previousStart ? newIndex
      : newIndex >= previousStart + MAX_VISIBLE ? newIndex - MAX_VISIBLE + 1 : previousStart;
    const next = { index: newIndex, start, key: items[newIndex]?.name };
    selectionRef.current = next;
    setSelection(next);
  };

  const voiceOwner = useRef<VoiceOwner | null>(null);
  const holdDetector = useRef(new SpaceHoldDetector());
  const [voiceNotice, setVoiceNotice] = useState('');
  const cancelVoice = () => {
    const owner = voiceOwner.current;
    if (!owner) return false;
    voiceOwner.current = null;
    owner.hold?.cancel();
    holdDetector.current.reset();
    owner.controller.abort();
    setVoiceNotice('');
    return true;
  };
  useLayoutEffect(() => {
    if (voiceCancelRef) voiceCancelRef.current = cancelVoice;
    return () => {
      if (voiceCancelRef) voiceCancelRef.current = null;
      const owner = voiceOwner.current;
      voiceOwner.current = null;
      owner?.hold?.cancel();
      holdDetector.current.reset();
      owner?.controller.abort();
    };
  }, [voiceCancelRef]);
  useLayoutEffect(() => {
    if (!isActive || !isWaiting || isThinking) { holdDetector.current.reset(); cancelVoice(); }
  }, [isActive, isWaiting, isThinking]);
  useLayoutEffect(() => {
    holdDetector.current.reset();
    if (!voiceEnabled && voiceOwner.current?.hold) cancelVoice();
  }, [voiceEnabled]);

  // 1. Core State & Logic using our Hook
  const { value, cursorOffset, setValue, setCursorOffset } = useOceanInput({
    isActive,
    columns: inputWidth,
    onEmptyCtrlD,
    inputRouter,
    onChange: resetSelection,
    onKey: (input, key, currentValue, offset) => {
      const activeVoice = voiceOwner.current;
      if (activeVoice) {
        if (key.escape || (key.ctrl && input === 'c')) cancelVoice();
        else if (activeVoice.hold && !activeVoice.finishRequested && isVoiceSpace(input, key)) activeVoice.hold.pulse();
        else if (key.return && !activeVoice.finishRequested) {
          const result = finishVoiceOwner(activeVoice);
          if (result !== 'ignored') setVoiceNotice(result === 'early' ? 'Microphone was not ready. Start recording again.' : 'Transcribing… Esc to cancel');
        }
        // Lock the anchored draft while recording/finalizing; Enter never submits.
        return true;
      }
      const search = historySearch.current();
      if (search) {
        if (key.escape || (key.ctrl && input === 'c')) historySearch.cancel();
        else if (key.return) {
          const match = historySearch.accept();
          if (match !== undefined) { historyNav.reset(); searchRecall.current = true; setValue(match); setCursorOffset(match.length); }
        } else if (key.upArrow || (key.ctrl && input === 'p')) historySearch.move(-1);
        else if (key.downArrow || (key.ctrl && ['r', 'n'].includes(input))) historySearch.move(1);
        else if (!key.tab) {
          const next = editCursor(Cursor.fromText(search.query, Math.max(2, terminalColumns - 17), search.offset), input, key, { maxLength: 4096 });
          if (next) historySearch.query(next.text, next.offset);
        }
        return true;
      }
      let anchor: { value: string; offset: number } | undefined;
      let held = false;
      if (voiceEnabled && isWaiting && !isThinking && isVoiceSpace(input, key)) {
        const decision = holdDetector.current.press(input, { value: currentValue, offset }, performance.now());
        if (decision.kind === 'suppress') return true;
        if (decision.kind === 'start') {
          anchor = decision.draft;
          held = true;
          setValue(anchor.value);
          setCursorOffset(anchor.offset);
        }
      } else {
        holdDetector.current.reset();
      }
      if (!anchor && isWaiting && !isThinking && key.ctrl && input === 'x') anchor = { value: currentValue, offset };
      if (anchor) {
        const draft = anchor;
        const owner: VoiceOwner = { controller: new AbortController(), finishRequested: false };
        voiceOwner.current = owner;
        const finish = () => {
          if (voiceOwner.current !== owner) return;
          const result = finishVoiceOwner(owner);
          if (result !== 'ignored') setVoiceNotice(result === 'early' ? 'Microphone was not ready. Start recording again.' : 'Transcribing… Esc to cancel');
        };
        if (held) {
          owner.hold = new HoldReleaseTimer(finish);
          owner.hold.pulse();
        }
        setVoiceNotice('Opening microphone… Esc to cancel');
        void (async () => {
          try {
            const apiKey = await resolveApiKey();
            owner.controller.signal.throwIfAborted();
            if (!apiKey) throw new Error('Voice input requires authentication. Run ocean login first.');
            if (owner.finishRequested) throw new Error('Release detected before microphone was ready. Hold Space again.');
            const signal = owner.controller.signal;
            const token = await requestCliVoiceSession(apiKey, signal);
            signal.throwIfAborted();
            if (owner.finishRequested) throw new Error('Release detected before microphone was ready. Hold Space again.');
            const recordingNotice = held ? 'Recording… Release Space to finish · Esc to cancel' : 'Recording… Enter to finish · Esc to cancel';
            let transcript: string;
            if (token) {
              transcript = await streamMicrophoneTranscript(token, signal, {
                onReady: stop => {
                  if (voiceOwner.current !== owner || signal.aborted || owner.finishRequested) {
                    owner.controller.abort();
                    return;
                  }
                  owner.stop = stop;
                  setVoiceNotice(recordingNotice);
                },
                onPartial: text => {
                  if (voiceOwner.current === owner && !signal.aborted && !owner.finishRequested)
                    setVoiceNotice(text ? recordingNotice + ' · ' + text : recordingNotice);
                },
                onFinalizing: () => {
                  if (voiceOwner.current !== owner || signal.aborted) return;
                  owner.hold?.cancel();
                  owner.finishRequested = true;
                  owner.stop = undefined;
                  setVoiceNotice('Transcribing… Esc to cancel');
                },
              });
            } else {
              const capture = startMicrophoneCapture(signal);
              owner.stop = capture.stop;
              setVoiceNotice(recordingNotice);
              const pcm = await capture.result;
              owner.hold?.cancel();
              owner.finishRequested = true;
              owner.stop = undefined;
              signal.throwIfAborted();
              setVoiceNotice('Transcribing… Esc to cancel');
              transcript = await transcribeCapturedPcm(pcm, apiKey, signal);
            }
            if (voiceOwner.current !== owner || owner.controller.signal.aborted) return;
            const next = insertVoiceTranscript(draft.value, draft.offset, transcript);
            setValue(next.value);
            setCursorOffset(next.offset);
            setVoiceNotice('');
          } catch (error) {
            if (voiceOwner.current === owner && !owner.controller.signal.aborted) {
              setVoiceNotice(error instanceof Error ? error.message : 'Voice input failed.');
            }
          } finally {
            owner.hold?.cancel();
            if (voiceOwner.current === owner) voiceOwner.current = null;
            owner.controller.abort();
          }
        })();
        return true;
      }
      if (input === '?' && !key.ctrl && !key.meta && !currentValue && onOpenHelp) {
        onOpenHelp();
        return true;
      }
      if (voiceNotice) setVoiceNotice('');
      if (isWaiting && key.ctrl && input === 'r') { historySearch.open(); return true; }
      if (key.escape && getMatches(currentValue, offset).length) {
        resetSelection(); dismissedRef.current = currentValue; setDismissed(currentValue); return true;
      }
      return false;
    },
    onEnter: (val, offset) => {
      if (!isWaiting) {
        const help = /^\/help(?:\s+(.*))?$/i.exec(val.trim());
        if (onOpenHelp && help) { onOpenHelp(help[1]); return; }
        if (!queueWhileBusy) return true;
      }
      const matches = getMatches(val, offset);
      const selected = matches[selectedFor(matches)] ?? matches[0];
      if(val.startsWith('!')){
        if(val.slice(1).trim()){historyNav.reset();searchRecall.current=false;onSubmit(val);}
        return;
      }
      const argument=commandArgumentTarget(val,offset);
      if(argument?.command==='/resume'&&selected?.completionValue&&(matches.length===1||selectionRef.current.key)){
        historyNav.reset();searchRecall.current=false;onSubmit(selected.completionValue);return;
      }
      if(argument){
        historyNav.reset();searchRecall.current=false;onSubmit(val);return;
      }
      if (activeReference(val, offset) && selected && typeof selected.path === 'string') {
        const completed = completeReferenceAt(val, selected.path, offset);
        setValue(completed.value); setCursorOffset(completed.cursorOffset); dismissFor(completed.value);
        return true;
      }
      const midCommand = findMidInputSlashCommand(val, offset);
      if (midCommand && selected) {
        const completed = replaceCompletionToken(val, midCommand, selected.name);
        setValue(completed.value); setCursorOffset(completed.cursorOffset); dismissFor(completed.value);
        return true;
      }
      if (selected?.argNames?.length && val.startsWith('/')) {
        const completed=selected.name+' ';
        setValue(completed);setCursorOffset(completed.length);
        return true;
      }
      const action = resolveCommandEnter(val, matches, selectedFor(matches));
      if (action.value.trim()) {
        historyNav.reset();
        searchRecall.current = false;
        onSubmit(action.value);
      }
    },
    onTab: (val, offset) => {
      if(val.startsWith('!')){
        const previous=offset===val.length?shellHistoryMatch(val,loadSearchHistory?.()??loadHistory?.()??[...history].reverse()):undefined;
        if(previous&&!selectionRef.current.key){setValue(previous);setCursorOffset(previous.length);dismissFor(previous);return;}
        const target=shellTarget(val,offset),items=getMatches(val,offset);
        const candidate=items[selectedFor(items)]?.completionValue;
        if(target&&candidate){
          const completed=shellCompletionValue(val,target,candidate);
          if(completed){setValue(completed.value);setCursorOffset(completed.offset);dismissFor(completed.value);}
        }
        return;
      }
      const ms = getMatches(val, offset);
      if (ms.length > 0) {
        const selected = ms[selectedFor(ms)] || ms[0];
        if(selected.completionValue){
          const completed=selected.completionValue;
          setValue(completed);setCursorOffset(completed.length);
          if(commandArgumentTarget(val,offset)?.command==='/resume')dismissFor(completed);
          return;
        }
        if(selected.referenceKind==='file'&&!selectionRef.current.key&&ms.every(item=>item.referenceKind==='file')){
          const partial=extendReferencePrefix(val,offset,ms.map(item=>item.path!));
          if(partial){setValue(partial.value);setCursorOffset(partial.cursorOffset);return;}
        }
        const midCommand = findMidInputSlashCommand(val, offset);
        if (typeof selected.path === 'string' || midCommand) {
          const completed = typeof selected.path === 'string'
            ? completeReferenceAt(val, selected.path, offset)
            : replaceCompletionToken(val, midCommand!, selected.name);
          setValue(completed.value); setCursorOffset(completed.cursorOffset); dismissFor(completed.value);
          return;
        }
        return selected.name + ' ';
      }
      return;
    },
    onUp: (currentValue, offset) => {
      const ms = getMatches(currentValue, offset);
      if (ms.length > 0) {
        const index = selectedFor(ms);
        const nextIndex = index > 0 ? index - 1 : ms.length - 1;
        updateScroll(nextIndex, ms);
        return;
      }
      if (!currentValue && onRecallQueuedInput) {
        const queued=onRecallQueuedInput();
        if(queued!==undefined){historyNav.reset();setValue(queued);setCursorOffset(queued.length);dismissFor(queued);return;}
      }
      if (!isWaiting) return;
      const moved = verticalOffset(currentValue, offset, inputWidth, -1);
      if (moved !== undefined) { setCursorOffset(moved); return; }
      const previous = historyNav.up(currentValue, offset);
      if (previous) { setValue(previous.value); setCursorOffset(previous.offset); }
    },
    onDown: (currentValue, offset) => {
      const ms = getMatches(currentValue, offset);
      if (ms.length > 0) {
        const index = selectedFor(ms);
        const nextIndex = index < ms.length - 1 ? index + 1 : 0;
        updateScroll(nextIndex, ms);
        return;
      }
      if (!isWaiting) return;
      const moved = verticalOffset(currentValue, offset, inputWidth, 1);
      if (moved !== undefined) { setCursorOffset(moved); return; }
      const next = historyNav.down();
      if (next) { setValue(next.value); setCursorOffset(next.offset); }
    }
  });

  useLayoutEffect(() => {
    if (!stageCommandRef) return;
    const stage = (command: string) => {
      historyNav.reset();
      searchRecall.current = false;
      setValue(command);
      setCursorOffset(command.length);
      dismissFor(command);
    };
    stageCommandRef.current = stage;
    return () => { if (stageCommandRef.current === stage) stageCommandRef.current = null; };
  });

  const shellMode=value.startsWith('!');
  const shellKey=JSON.stringify([value,cursorOffset]);
  useEffect(()=>{
    const controller=new AbortController();
    const publish=(items:InputSuggestion[])=>{if(!controller.signal.aborted){const next={key:shellKey,items};shellMatchesRef.current=next;setShellMatches(next);}};
    publish([]);
    const target=shellTarget(value,cursorOffset);
    if(!shellMode||!target||!isActive||!isWaiting||historyNav.active)return ()=>controller.abort();
    const timer=setTimeout(()=>{void (async()=>{
      try{
        let names:string[]=[];
        if(target.kind==='file'&&listReferenceFiles){
          const files=await listReferenceFiles(undefined,controller.signal);
          const prefix=target.prefix.replace(/^\.\//,'');
          const candidates=new Set<string>();
          for(const file of files){const path=file.replace(/^\.\//,'');const parts=path.split('/');for(let i=1;i<parts.length;i++)candidates.add(parts.slice(0,i).join('/')+'/');candidates.add(path);}
          names=[...candidates].filter(path=>path.startsWith(prefix)).sort().slice(0,15).map(path=>target.prefix.startsWith('./')?'./'+path:path);
        }else if(target.kind!=='file')names=await shellNames(target.kind,target.prefix,controller.signal);
        publish(names.map(name=>({name,desc:target.kind,completionValue:name})));
      }catch{publish([]);}
    })();},100);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[shellKey,shellMode,isActive,isWaiting,historyNav.active,listReferenceFiles]);
  const referenceActive = !shellMode && !historyNav.active && !searchRecall.current && !!activeReference(value, cursorOffset);
  useEffect(() => {
    const controller = new AbortController();
    const publish = (files: string[]) => { if (!controller.signal.aborted) setReferenceFiles(files); };
    setReferenceFiles([]);
    let timer:ReturnType<typeof setTimeout>|undefined;
    const refresh=async()=>{
      if(controller.signal.aborted||!listReferenceFiles)return;
      try{
        // On refresh keep the current index until the fresh authorization-
        // filtered list arrives. Only the initial load publishes tracked-first
        // partial results so unchanged snapshots do not rebuild twice.
        const initial=!referenceFilesRef.current.length;
        publish(await listReferenceFiles(initial?publish:undefined,controller.signal));
      }catch{publish([]);}
      if(!controller.signal.aborted)timer=setTimeout(()=>void refresh(),5_000);
    };
    if (referenceActive && isActive && listReferenceFiles) void refresh();
    return () => {controller.abort();if(timer!==undefined)clearTimeout(timer);};
  }, [referenceActive, isActive, listReferenceFiles]);
  useEffect(() => {
    const controller = new AbortController();
    const publish = (items: ReferenceExtra[]) => { if (!controller.signal.aborted) setExtraReferences(items); };
    setExtraReferences([]);
    if (referenceActive && isActive && listReferenceExtras) {
      void listReferenceExtras(publish, controller.signal).then(publish).catch(() => publish([]));
    }
    return () => controller.abort();
  }, [referenceActive, isActive, listReferenceExtras]);
  const commandActive = !historyNav.active && !searchRecall.current && (value.startsWith('/') || !!findMidInputSlashCommand(value,cursorOffset));
  useEffect(()=>{
    const controller=new AbortController();
    const publish=(items:CommandDescriptor[])=>{if(!controller.signal.aborted){mcpCommandsRef.current=items;setMcpCommands(items);}};
    publish([]);
    if (commandActive && isActive && listMcpCommands) void listMcpCommands(controller.signal).then(publish).catch(()=>publish([]));
    return ()=>controller.abort();
  },[commandActive,isActive,listMcpCommands]);
  const argumentTarget=commandArgumentTarget(value,cursorOffset);
  const argumentCommand=argumentTarget?.command;
  const directoryQuery=argumentCommand==='/add-dir'?argumentTarget?.query:undefined;
  useEffect(()=>{
    const controller=new AbortController();
    const publish=(items:{value:string;label:string;description:string}[])=>{
      if(!controller.signal.aborted){const next={command:argumentCommand??'',query:directoryQuery,items};argumentsRef.current=next;setArgumentItems(next);}
    };
    publish([]);
    const refresh=()=>{if(argumentCommand&&isActive&&listCommandArguments)void listCommandArguments(argumentCommand,controller.signal,directoryQuery).then(publish).catch(()=>publish([]));};
    // Directory traversal is query-specific. Cancel pending work and debounce
    // rapid typing; session lists are still loaded once per command entry.
    const timer=argumentCommand==='/add-dir'?setTimeout(refresh,100):undefined;
    if(timer===undefined)refresh();
    return ()=>{if(timer!==undefined)clearTimeout(timer);controller.abort();};
  },[argumentCommand,directoryQuery,isActive,listCommandArguments]);
  const activeMatches = useMemo(() => getMatches(value, cursorOffset), [value, cursorOffset, referenceFiles, extraReferences, skillCommands, mcpCommands, commandUsage, argumentItems, shellMatches, historyNav.active, dismissed]);

  const selectedIndex = selectedFor(activeMatches, selection);
  const startIndex = Math.max(0, Math.min(selection.start, selectedIndex, Math.max(0, activeMatches.length - MAX_VISIBLE)));
  const slashSuggestions = activeMatches.length > 0 && typeof activeMatches[0]?.path !== 'string' && !activeMatches[0]?.completionValue;
  const hint = !historyNav.active && !searchRecall.current && dismissed !== value && cursorOffset === value.length
    ? commandArgumentHint(value,[...skillCommands,...mcpCommands]) : undefined;
  const shellGhost=shellMode&&cursorOffset===value.length&&dismissed!==value?shellHistoryMatch(value,loadSearchHistory?.()??loadHistory?.()??[...history].reverse())?.slice(value.length):undefined;
  const ghost = shellGhost??(slashSuggestions && cursorOffset === value.length && activeMatches[selectedIndex]?.name.startsWith(value)
    ? activeMatches[selectedIndex].name.slice(value.length) : hint ?? '');
  const firstSpace = value.indexOf(' ');
  // Accent only a bare command word: `/status这是？` is prose, not an invocation.
  const commandWord = /^\/[a-zA-Z0-9_:-]*/.exec(value)?.[0].length ?? 0;
  const highlightEnd = Math.min(commandWord, firstSpace === -1 ? value.length : firstSpace);
  const maxLines = Math.max(1, Math.floor(terminalRows / 2) - 3);

  if (historySearch.state) return <HistorySearchDialog {...historySearch.state} active={isActive && !isThinking} />;

  return (
    <Box flexDirection="column" marginTop={1}>
      <Box>
        <Text color={cliColors.muted}>{rule}</Text>
      </Box>     
      <Box>
        <Box marginRight={1}>
          <Text bold color={isWaiting ? cliColors.accent : cliColors.muted}>{cliSymbols.selection + ' '}</Text>
        </Box>
        <CursorText value={value} offset={cursorOffset} columns={inputWidth} active={isActive && (!isThinking || queueWhileBusy)}
          maxLines={maxLines} ghost={ghost} highlightEnd={highlightEnd} placeholder={!isThinking ? 'Type your query or /help for commands' : queueWhileBusy ? 'Type a follow-up to queue' : undefined} />
      </Box>
      <Box>
        <Text color={cliColors.muted}>{rule}</Text>
      </Box>

      {(voiceNotice || (voiceEnabled && isWaiting && !isThinking)) && <Text color={cliColors.muted}>{voiceNotice || 'Hold Space to speak · /voice to disable'}</Text>}
      <PromptInputFooterSuggestions items={activeMatches} selected={selectedIndex}
        columns={terminalColumns} rows={terminalRows} variant={slashSuggestions ? 'command' : 'reference'}
        referenceStart={startIndex} />

    </Box>
  );
}

/** Navigation and rendering use the same measured Unicode cell positions. */
export function verticalOffset(value: string, offset: number, width: number, delta: -1 | 1): number | undefined {
  const cursor = Cursor.fromText(value, width, offset);
  const next = delta < 0 ? cursor.up() : cursor.down();
  if (next.offset !== cursor.offset) return next.offset;
  // Outer logical-line boundary is history navigation, not cursor motion.
  const before = value.slice(0, cursor.offset), after = value.slice(cursor.offset);
  if (delta < 0 ? !before.includes('\n') : !after.includes('\n')) return undefined;
  const logical = delta < 0 ? cursor.upLogicalLine() : cursor.downLogicalLine();
  return logical.offset !== cursor.offset ? logical.offset : undefined;
}
