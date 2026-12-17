import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { EscalationBarView } from './EscalationBar';
import zh from '../locales/zh.json';

const t = (key: string) => key.split('.').reduce<unknown>(
  (node, part) => (node as Record<string, unknown>)?.[part], zh) as string;
const noop = () => undefined;

describe('EscalationBarView', () => {
  it('shows work scene, first tool, pullback and switch on', () => {
    const html = renderToStaticMarkup(<EscalationBarView t={t} scene="work"
      autoEscalation escalation={{ kind: 'escalate', from: 'chat', to: 'work', trigger: 'model', toolName: 'web_search' }}
      onToggle={noop} onPullback={noop} onPrompt={noop} />);
    expect(html).toContain('任务执行中');
    expect(html).toContain('web_search');
    expect(html).toContain('拉回：只聊天');
    expect(html).toContain('checked=""');
  });
  it('shows chat scene and prompt action while switch is off', () => {
    const html = renderToStaticMarkup(<EscalationBarView t={t} scene="chat"
      autoEscalation={false} escalation={null}
      onToggle={noop} onPullback={noop} onPrompt={noop} />);
    expect(html).toContain('聊天');
    expect(html).toContain('作为任务执行');
    expect(html).not.toContain('checked=""');
  });
});
