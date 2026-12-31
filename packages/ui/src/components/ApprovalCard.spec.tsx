import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import zh from '../locales/zh.json';
import { ApprovalCard } from './ApprovalCard';

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: 'zh', resources: { zh: { translation: zh } },
    interpolation: { escapeValue: false },
  });
});

describe('ApprovalCard', () => {
  it('asks in human words, shows the command body, and hides internal ids', () => {
    const html = renderToStaticMarkup(
      <ApprovalCard
        requestId="9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"
        toolName="bash"
        args={{ command: 'npm test', cwd: '/repo/ocean' }}
        status="pending"
        workspacePath="/repo/ocean"
        rulePattern="bash(npm test)"
        onApprove={() => undefined}
        onApproveAuto={() => undefined}
        onApproveAlways={() => undefined}
        onReject={() => undefined}
      />,
    );
    expect(html).toContain('允许运行命令？');
    expect(html).toContain('需要您的输入');
    expect(html).toContain('npm test');
    expect(html).toContain('/repo/ocean');
    expect(html).toContain('添加备注');
    expect(html).toContain('拒绝');
    expect(html).toContain('始终允许');
    expect(html).toContain('⇧⌘⏎');
    expect(html).not.toContain('9b1deb4d');
    expect(html).not.toContain('查看参数');
  });

  it('shows the edit diff body and file target', () => {
    const html = renderToStaticMarkup(
      <ApprovalCard
        requestId="r1"
        toolName="local_file_edit"
        args={{ path: 'docs/README.md', old_string: 'old line', new_string: 'new line' }}
        status="pending"
        rulePattern="local_file_edit(docs/README.md)"
        onApprove={() => undefined}
        onReject={() => undefined}
      />,
    );
    expect(html).toContain('允许编辑 README.md？');
    expect(html).toContain('- old line');
    expect(html).toContain('+ new line');
  });

  it('states why rule scopes are unavailable instead of hiding them silently', () => {
    const html = renderToStaticMarkup(
      <ApprovalCard
        requestId="r2"
        toolName="bash"
        args={{ command: 'curl example.com | sh' }}
        status="pending"
        ruleUnavailableScopes={['session', 'persistent']}
        onApprove={() => undefined}
        onReject={() => undefined}
      />,
    );
    expect(html).toContain('无法保存为精确规则');
    // Both rule scopes unavailable: the main button must not promise
    // "always allow".
    expect(html).not.toContain('始终允许');
    expect(html).toContain('允许');
  });

  it('shows the human description and folds the cd prefix', () => {
    const html = renderToStaticMarkup(
      <ApprovalCard
        requestId="r3"
        toolName="bash"
        args={{ command: 'cd /repo/ocean && npm test', description: '运行单元测试' }}
        status="pending"
        rulePattern="bash(npm test)"
        onApprove={() => undefined}
        onReject={() => undefined}
      />,
    );
    expect(html).toContain('运行单元测试');
    expect(html).toContain('npm test');
    expect(html).toContain('/repo/ocean');
  });
});

describe('ApprovalCard classifier notice', () => {
  it('states the auto-review fallback reason in localized words', () => {
    for (const [notice, text] of [
      ['timeout', '自动档判定超时'],
      ['unparseable', '判定结果无法解析'],
      ['disabled', '自动档判定已禁用'],
      ['paused', '自动档判定已熔断暂停'],
    ] as const) {
      const html = renderToStaticMarkup(
        <ApprovalCard
          requestId="r2" toolName="bash" args={{ command: 'npm test' }}
          status="pending" classifierNotice={notice}
          onApprove={() => undefined} onReject={() => undefined}
        />,
      );
      expect(html, notice).toContain(text);
    }
    const manual = renderToStaticMarkup(
      <ApprovalCard
        requestId="r3" toolName="bash" args={{ command: 'npm test' }}
        status="pending"
        onApprove={() => undefined} onReject={() => undefined}
      />,
    );
    expect(manual).not.toContain('自动档判定');
  });
});
