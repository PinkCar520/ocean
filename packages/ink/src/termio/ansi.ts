// ECMA-48 escape sequence introducers.
export const escape = '\u{1B}';
export const csiPrefix = escape + '[';

export const csi = (body: string): string => csiPrefix + body;
