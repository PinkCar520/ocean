/**
 * Create PR form state (docs/specs/workspace-panels.md): the draft belongs to one
 * conversation and one workspace. A scope change (session switch,
 * back to a draft, folder retarget) resets every field — open,
 * title, body, draft flag and the manual-tier confirm state — so
 * nothing typed for one conversation can surface, or be submitted,
 * in the next. Editing any field after the confirm prompt re-arms
 * confirmation: what gets confirmed is exactly what gets sent.
 */
export interface PrFormState {
  open: boolean;
  title: string;
  body: string;
  draft: boolean;
  confirming: boolean;
}

export const initialPrFormState: PrFormState = {
  open: false, title: '', body: '', draft: false, confirming: false,
};

export type PrFormAction =
  | { type: 'toggle-open' }
  | { type: 'close' }
  | { type: 'set-title'; title: string }
  | { type: 'set-body'; body: string }
  | { type: 'set-draft'; draft: boolean }
  | { type: 'set-confirming'; confirming: boolean }
  | { type: 'reset' };

export function prFormReducer(
  state: PrFormState, action: PrFormAction,
): PrFormState {
  switch (action.type) {
    case 'toggle-open':
      return { ...state, open: !state.open };
    case 'close':
      // Cancel keeps the typed draft for this conversation; only
      // the open and confirm states clear.
      return { ...state, open: false, confirming: false };
    case 'set-title':
      return { ...state, title: action.title, confirming: false };
    case 'set-body':
      return { ...state, body: action.body, confirming: false };
    case 'set-draft':
      return { ...state, draft: action.draft, confirming: false };
    case 'set-confirming':
      return { ...state, confirming: action.confirming };
    case 'reset':
      return initialPrFormState;
  }
}
