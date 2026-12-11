import {csi} from './ansi.js';

export const setPrivateMode = (mode: number): string => csi(`?${mode}h`);
export const resetPrivateMode = (mode: number): string => csi(`?${mode}l`);

export const showCursor = setPrivateMode(25);
export const hideCursor = resetPrivateMode(25);
export const enableBracketedPaste = setPrivateMode(2004);
export const disableBracketedPaste = resetPrivateMode(2004);
export const beginSynchronizedOutput = setPrivateMode(2026);
export const endSynchronizedOutput = resetPrivateMode(2026);
export const enterAlternateScreen = setPrivateMode(1049);
export const exitAlternateScreen = resetPrivateMode(1049);
