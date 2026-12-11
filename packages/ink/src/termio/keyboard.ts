import {csi} from './ansi.js';

export const queryKittyKeyboard = csi('?u');
export const pushKittyKeyboard = (flags: number): string => csi(`>${flags}u`);
export const popKittyKeyboard = csi('<u');
export const bracketedPasteStart = csi('200~');
export const bracketedPasteEnd = csi('201~');
