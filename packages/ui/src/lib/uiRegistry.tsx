import type { UIKit, UIComponentType } from '../types/ui-protocol';
import type { ComponentType, ReactElement } from 'react';
import { AlertTriangle } from 'lucide-react';
import { parseUIKit, type ParsedUIKit } from './parseUIKit';

// ──────────────────────────────────────────────
// UI Registry — 运行时注册中心
// ──────────────────────────────────────────────

type UIRendererComponent<T extends UIKit = UIKit> = ComponentType<{
  uiKit: T;
  onAction?: (actionId: string, payload: unknown) => void;
}>;

const registry = new Map<UIComponentType, UIRendererComponent>();

export function registerUIRenderer(
  type: UIComponentType,
  component: UIRendererComponent,
): void {
  registry.set(type, component);
}

export function getUIRenderer(type: UIComponentType): UIRendererComponent | null {
  return registry.get(type) ?? null;
}

export function getRegisteredTypes(): UIComponentType[] {
  return Array.from(registry.keys());
}

export function renderUIKit(
  input: unknown,
  onAction?: (actionId: string, payload: unknown) => void,
): ReactElement | null {
  const parsed = parseUIKit(input);
  if (parsed.status !== 'known') {
    return <UnknownUIFallback parsed={parsed} />;
  }
  const uiKit = parsed.value;
  const Renderer = registry.get(uiKit.uiType);
  if (!Renderer) {
    return (
      <UnknownUIFallback parsed={{ status: 'unknown_type', uiType: uiKit.uiType }} />
    );
  }
  return <Renderer uiKit={uiKit as any} onAction={onAction} />;
}

// ──────────────────────────────────────────────
// 降级渲染：只显示类型与原因，不回显原始 payload（可能含敏感工具输出）
// ──────────────────────────────────────────────

const FALLBACK_REASON: Record<Exclude<ParsedUIKit['status'], 'known'>, string> = {
  unknown_type: '未知的 UI 组件类型',
  unsupported_version: '不支持的 UI 协议版本',
  invalid_payload: 'UI 组件数据无效',
};

function UnknownUIFallback({ parsed }: { parsed: Exclude<ParsedUIKit, { status: 'known' }> }) {
  const uiType = 'uiType' in parsed && parsed.uiType ? parsed.uiType : 'invalid_payload';
  const detail =
    parsed.status === 'unsupported_version'
      ? `${FALLBACK_REASON[parsed.status]}: ${String(parsed.version ?? 'missing')}`
      : FALLBACK_REASON[parsed.status];

  return (
    <div className="my-3 p-4 rounded-xl bg-amber-50 border border-amber-200 text-[12px] text-amber-700">
      <div className="flex items-center gap-2">
        <AlertTriangle className="w-4 h-4" />
        <p className="font-bold">
          {detail}（{uiType}）
        </p>
      </div>
    </div>
  );
}
