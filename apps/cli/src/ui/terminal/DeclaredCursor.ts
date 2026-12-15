import { createContext, useCallback, useContext, useLayoutEffect, useRef } from 'react';
import type { DOMElement } from 'ink';

/** Node-relative declaration, resolved by the renderer after layout.
 * Only the current owner may clear a declaration. */
export type CursorDeclaration = { node: DOMElement; relativeX: number; relativeY: number };
export type CursorDeclarationSetter = (declaration: CursorDeclaration | null, clearIfNode?: DOMElement) => void;
export const CursorDeclarationContext = createContext<CursorDeclarationSetter>(() => {});
export const NativeCaretContext = createContext(false);

export function useDeclaredCursor({ line, column, active }: { line: number; column: number; active: boolean }) {
  const declare = useContext(CursorDeclarationContext);
  const node = useRef<DOMElement | null>(null);
  const lastNode = useRef<DOMElement | null>(null);
  const setNode = useCallback((element: DOMElement | null) => {
    if (element) lastNode.current = element;
    node.current = element;
  }, []);
  useLayoutEffect(() => {
    if (active && node.current) declare({ node: node.current, relativeX: column, relativeY: line });
    else if (lastNode.current) declare(null, lastNode.current);
  });
  useLayoutEffect(() => () => {
    if (lastNode.current) declare(null, lastNode.current);
  }, [declare]);
  return setNode;
}
