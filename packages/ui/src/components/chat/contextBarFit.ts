/**
 * The composer context bar stays on one line: as it narrows, labels give way to
 * their icons one at a time — environment, then folder, then branch. How much
 * room they need depends on the folder, branch and model names, so the row is
 * measured instead of switched at fixed widths. The styles keyed on
 * `data-collapse` live in styles/index.css.
 */
export const CONTEXT_BAR_STEPS = [
  '',
  'environment',
  'environment folder',
  // A long branch name truncates, down to a readable minimum, before it goes.
  'environment folder branch-shrink',
  'environment folder branch',
] as const;

/** Keeps the first step at which the model picker still ends inside the row. */
export function fitContextBar(bar: HTMLElement) {
  const model = bar.querySelector<HTMLElement>('[data-context-model]');
  if (!model) return;
  for (const step of CONTEXT_BAR_STEPS) {
    bar.dataset.collapse = step;
    if (model.offsetLeft + model.offsetWidth <= bar.clientWidth) return;
  }
}

/** Ref callback: refits whenever the row is resized or its content changes. */
export function observeContextBar(bar: HTMLElement | null) {
  if (!bar) return;
  const fit = () => fitContextBar(bar);
  fit();
  const size = new ResizeObserver(fit);
  size.observe(bar);
  const content = new MutationObserver(fit);
  content.observe(bar, { subtree: true, childList: true, characterData: true });
  return () => {
    size.disconnect();
    content.disconnect();
  };
}
