/** Runs inside the unprivileged preview guest. No host APIs are exposed. */
export function inspectElement(): Promise<string | null> {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    Object.assign(overlay.style, {
      position: 'fixed', pointerEvents: 'none', zIndex: '2147483647',
      border: '2px solid #3985f7', background: 'rgba(57,133,247,.12)',
      display: 'none', boxSizing: 'border-box',
    });
    document.documentElement.appendChild(overlay);
    let selected: Element | null = null;
    const move = (event: MouseEvent) => {
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (!target || target === overlay) return;
      selected = target;
      const rect = target.getBoundingClientRect();
      Object.assign(overlay.style, {
        display: 'block', left: rect.left + 'px', top: rect.top + 'px',
        width: rect.width + 'px', height: rect.height + 'px',
      });
    };
    const cleanup = () => {
      overlay.remove();
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', scroll, true);
      delete (window as unknown as Record<string, unknown>).__oceanInspectCancel;
    };
    const scroll = () => { overlay.style.display = 'none'; selected = null; };
    const click = (event: MouseEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const target = selected || document.elementFromPoint(event.clientX, event.clientY);
      if (!target) return;
      const parts: string[] = [];
      let node: Element | null = target;
      while (node && parts.length < 6) {
        let part = node.tagName.toLowerCase();
        if (node.id) { parts.unshift(part + '#' + CSS.escape(node.id)); break; }
        const parent: Element | null = node.parentElement;
        if (parent) part += ':nth-of-type(' +
          (Array.from(parent.children).filter(el => el.tagName === node!.tagName).indexOf(node) + 1) + ')';
        parts.unshift(part);
        node = parent;
      }
      const style = getComputedStyle(target);
      const rect = target.getBoundingClientRect();
      const reactKey = Object.keys(target).find(key => key.startsWith('__reactFiber$'));
      const fiber = reactKey ? (target as unknown as Record<string, any>)[reactKey] : null;
      let component = fiber;
      while (component && typeof component.type !== 'function') component = component.return;
      const result = JSON.stringify({
        selector: parts.join(' > '),
        html: target.outerHTML.slice(0, 4000),
        styles: Object.fromEntries(['display', 'position', 'color', 'backgroundColor',
          'fontSize', 'fontFamily', 'fontWeight', 'margin', 'padding', 'border']
          .map(key => [key, style[key as keyof CSSStyleDeclaration]])),
        bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        component: component?.type?.displayName || component?.type?.name || undefined,
      }, null, 2);
      cleanup();
      resolve(result);
    };
    const cancel = () => { cleanup(); resolve(null); };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); cancel(); }
    };
    (window as unknown as Record<string, unknown>).__oceanInspectCancel = cancel;
    document.addEventListener('mousemove', move, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', scroll, true);
  });
}

export type BrowserMark = {
  kind: 'pen' | 'rect' | 'text';
  points: Array<{ x: number; y: number }>;
  text?: string;
};

export function drawBrowserMarks(ctx: CanvasRenderingContext2D, marks: BrowserMark[]) {
  ctx.strokeStyle = '#e34c35';
  ctx.fillStyle = '#e34c35';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  for (const mark of marks) {
    const first = mark.points[0];
    const last = mark.points[mark.points.length - 1];
    if (!first || !last) continue;
    if (mark.kind === 'rect') ctx.strokeRect(first.x, first.y, last.x - first.x, last.y - first.y);
    else if (mark.kind === 'text') {
      ctx.font = 'bold 16px sans-serif';
      ctx.fillText(mark.text ?? '', first.x, first.y);
    } else {
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      for (const point of mark.points) ctx.lineTo(point.x, point.y);
      ctx.stroke();
    }
  }
}
