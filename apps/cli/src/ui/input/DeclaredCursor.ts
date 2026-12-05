import { useLayoutEffect, useRef } from 'react';
import { useCursor, useStdout, type DOMElement } from 'ink';

type LayoutNode = { parentNode?: LayoutNode; yogaNode?: { getComputedLeft(): number; getComputedTop(): number; getComputedWidth(): number; getComputedHeight(): number } };
const owners = new WeakMap<object, object>();

/** Stock Ink adapter for the reference node-relative cursor declaration.
 * The measured input box, rather than the full transcript height, owns the caret. */
export function useDeclaredCursor(line: number, column: number, active: boolean) {
  const ref = useRef<DOMElement>(null);
  const owner = useRef({});
  const { stdout } = useStdout();
  const { setCursorPosition } = useCursor();
  const setter = useRef(setCursorPosition);
  setter.current = setCursorPosition;
  useLayoutEffect(() => {
    if (!active || !ref.current) {
      if (owners.get(stdout) === owner.current) {
        owners.delete(stdout); setter.current(undefined);
      }
      return;
    }
    let x = column, y = line;
    let node: LayoutNode | undefined = ref.current as unknown as LayoutNode;
    if (!node.yogaNode || node.yogaNode.getComputedWidth() <= 0 || node.yogaNode.getComputedHeight() <= 0) return;
    while (node) {
      x += node.yogaNode?.getComputedLeft() ?? 0;
      y += node.yogaNode?.getComputedTop() ?? 0;
      node = node.parentNode;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    owners.set(stdout, owner.current);
    setter.current({ x: Math.max(0, Math.floor(x)), y: Math.max(0, Math.floor(y)) });
  });
  useLayoutEffect(() => () => {
    if (owners.get(stdout) === owner.current) {
      owners.delete(stdout); setter.current(undefined);
    }
  }, [stdout]);
  return ref;
}
