import type { UIKit, UIComponentType } from '../types/ui-protocol';
import { TaskPlan } from '../components/TaskPlan';
import { CodeBlock } from '../components/CodeBlock';
import { DiffViewer } from '../components/DiffViewer';
import { registerUIRenderer, renderUIKit as renderFromRegistry } from '../lib/uiRegistry';
import { AlertTriangle, FileText } from 'lucide-react';

// ──────────────────────────────────────────────
// 各类型的具体渲染器（仅活卡；系统组件不进生成式协议）
// ──────────────────────────────────────────────

function TaskPlanRenderer({ uiKit, onAction }: { uiKit: UIKit & { uiType: 'task_plan' }; onAction?: (actionId: string, payload: unknown) => void }) {
  return (
    <TaskPlan
      {...uiKit.props}
      onConfirm={() => onAction?.(uiKit.props.actionId, { confirmed: true })}
      onCancel={() => onAction?.(uiKit.props.actionId, { confirmed: false })}
    />
  );
}

function CodeBlockRenderer({ uiKit }: { uiKit: UIKit & { uiType: 'code_block' } }) {
  return <CodeBlock {...uiKit.props} />;
}

function DiffViewerRenderer({ uiKit }: { uiKit: UIKit & { uiType: 'diff_viewer' } }) {
  const { structuredDiff: _structuredDiff, ...props } = uiKit.props;
  return <DiffViewer {...props} />;
}

function FilePreviewRenderer({ uiKit }: { uiKit: UIKit & { uiType: 'file_preview' } }) {
  const { path, content, status, action, error } = uiKit.props;
  return (
    <div className="my-3 bg-card border border-border rounded-xl overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 bg-muted border-b border-border">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
          <span className="text-[11px] font-mono text-muted-foreground font-bold truncate">
            {path}
          </span>
        </div>
        {action && (
          <span className="text-[9px] uppercase font-bold text-muted-foreground shrink-0">
            {action}
          </span>
        )}
      </div>
      {status === 'error' ? (
        <div className="flex items-center gap-2 p-4 text-[12px] text-status-danger">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="font-mono whitespace-pre-wrap">{error ?? 'Failed to load file'}</span>
        </div>
      ) : (
        <pre className="p-4 text-[12px] font-mono text-foreground bg-muted/50 overflow-x-auto max-h-64 whitespace-pre-wrap">
          {content}
        </pre>
      )}
    </div>
  );
}

// ──────────────────────────────────────────────
// UIRenderer 主组件
// ──────────────────────────────────────────────

interface UIRendererProps {
  uiKit: UIKit;
  onAction?: (actionId: string, payload: unknown) => void;
}

export function UIRenderer({ uiKit, onAction }: UIRendererProps) {
  return renderFromRegistry(uiKit, onAction);
}

// ──────────────────────────────────────────────
// 自动注册所有渲染器（模块加载时执行一次）
// ──────────────────────────────────────────────

const REGISTRATION_KEY = '__ocean_ui_renderers_registered__';
if (!(globalThis as Record<string, unknown>)[REGISTRATION_KEY]) {
  (globalThis as Record<string, unknown>)[REGISTRATION_KEY] = true;

  const renderers: Record<UIComponentType, React.ComponentType<any>> = {
    task_plan: TaskPlanRenderer,
    code_block: CodeBlockRenderer,
    diff_viewer: DiffViewerRenderer,
    file_preview: FilePreviewRenderer,
    // inquiry_card renders through its own host path (above the chat
    // input), never inline from the generative registry.
    inquiry_card: () => null,
  };

  (Object.entries(renderers) as [UIComponentType, React.ComponentType<any>][]).forEach(([type, component]) => {
    registerUIRenderer(type, component);
  });
}
