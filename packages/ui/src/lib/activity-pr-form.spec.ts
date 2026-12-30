import { describe, expect, it } from 'vitest';
import {
  initialPrFormState, prFormReducer, type PrFormState,
} from './activity-pr-form';

function filledForm(): PrFormState {
  let state = initialPrFormState;
  state = prFormReducer(state, { type: 'toggle-open' });
  state = prFormReducer(state, { type: 'set-title', title: '会话 A 的标题' });
  state = prFormReducer(state, { type: 'set-body', body: '会话 A 的正文' });
  state = prFormReducer(state, { type: 'set-draft', draft: true });
  state = prFormReducer(state, { type: 'set-confirming', confirming: true });
  return state;
}

describe('Create PR form state isolation', () => {
  it('scope reset clears every field typed in the previous session', () => {
    const filled = filledForm();
    expect(filled).toEqual({
      open: true, title: '会话 A 的标题', body: '会话 A 的正文',
      draft: true, confirming: true,
    });
    // Session switch / back to draft / folder retarget dispatch this.
    expect(prFormReducer(filled, { type: 'reset' }))
      .toEqual(initialPrFormState);
  });

  it('editing after the confirm prompt re-arms confirmation', () => {
    const confirming = filledForm();
    expect(prFormReducer(confirming, { type: 'set-title', title: '改过' })
      .confirming).toBe(false);
    expect(prFormReducer(confirming, { type: 'set-body', body: '改过' })
      .confirming).toBe(false);
    expect(prFormReducer(confirming, { type: 'set-draft', draft: false })
      .confirming).toBe(false);
  });

  it('cancel closes and disarms confirm but keeps this session draft', () => {
    expect(prFormReducer(filledForm(), { type: 'close' })).toEqual({
      open: false, title: '会话 A 的标题', body: '会话 A 的正文',
      draft: true, confirming: false,
    });
  });
});
