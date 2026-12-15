import type { DOMElement } from 'ink';
import type { CursorDeclaration } from './DeclaredCursor.js';

type Layout = { getComputedLeft(): number; getComputedTop(): number; getComputedWidth(): number; getComputedHeight(): number };
type LayoutNode = { parentNode?: LayoutNode; yogaNode?: Layout; style?: { display?: string }; internal_static?: boolean };
export type TerminalPoint = { x: number; y: number };
export const HIDE_CURSOR = '\x1b[?25l';
export const SHOW_CURSOR = '\x1b[?25h';

/** Equivalent of the reference renderer's nodeCache rect lookup for Ocean's
 * non-scrollable Ink/Yoga tree. Coordinates are relative to the active frame. */
export function resolveCursorDeclaration(declaration: CursorDeclaration | null, root: DOMElement): TerminalPoint | undefined {
  if (!declaration) return;
  let node: LayoutNode | undefined = declaration.node as unknown as LayoutNode;
  const { relativeX, relativeY } = declaration;
  const layout = node.yogaNode;
  if (!layout || !Number.isFinite(relativeX) || !Number.isFinite(relativeY) || relativeX < 0 || relativeY < 0 ||
      relativeX >= layout.getComputedWidth() || relativeY >= layout.getComputedHeight()) return;
  let x = relativeX, y = relativeY;
  while (node) {
    if (node.style?.display === 'none' || node.internal_static) return;
    if (node.yogaNode) {
      if (node.yogaNode.getComputedWidth() <= 0 || node.yogaNode.getComputedHeight() <= 0) return;
      x += node.yogaNode.getComputedLeft();
      y += node.yogaNode.getComputedTop();
    }
    if (node === (root as unknown as LayoutNode)) {
      if (Number.isFinite(x) && Number.isFinite(y)) return { x: Math.floor(x), y: Math.floor(y) };
      return;
    }
    node = node.parentNode;
  }
  // Detached nodes must never park the cursor.
}

/** Stock Ink emits DECTCEM show in its cursor suffix. Preserve movement and
 * translate only visibility, independently of position. */
export function filterNativeCursorOutput(data: string, nativeVisible: boolean): string {
  return nativeVisible ? data : data.replaceAll(SHOW_CURSOR, HIDE_CURSOR);
}
