import { Terminal, CheckCircle2, XCircle, AlertTriangle, Copy, Check } from 'lucide-react';
import { cn } from '../lib/utils';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import type { UICodeBlockProps } from '../types/ui-protocol';

export type { UICodeBlockProps };

export interface CodeBlockProps {
  command?: UICodeBlockProps['command'];
  output: UICodeBlockProps['output'];
  status: UICodeBlockProps['status'];
  language?: UICodeBlockProps['language'];
}

export function CodeBlock({ command, output, status, language = 'bash' }: CodeBlockProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const copyToClipboard = async () => {
    const text = command ? `$ ${command}\n${output}` : output;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="my-3 bg-card border border-border rounded-xl overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-muted border-b border-border">
        <div className="flex items-center gap-2">
          <Terminal className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="text-[11px] font-mono text-muted-foreground font-bold">
            {command || 'output'}
          </span>
          {language && <span className="text-[9px] uppercase font-bold text-muted-foreground">{language}</span>}
        </div>
        <div className="flex items-center gap-2">
          {status === 'success' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-status-success" />
          ) : status === 'warning' ? (
            <AlertTriangle className="w-3.5 h-3.5 text-status-warning" />
          ) : (
            <XCircle className="w-3.5 h-3.5 text-status-danger" />
          )}
          <button
            onClick={copyToClipboard}
            className="p-1 hover:bg-muted-foreground/10 rounded text-muted-foreground hover:text-foreground transition-colors"
          >
            {copied ? <Check className="w-3 h-3 text-status-success" /> : <Copy className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {/* Output */}
      <pre className="p-4 text-[12px] font-mono text-foreground bg-muted/50 overflow-x-auto max-h-64 whitespace-pre-wrap">
        {output}
      </pre>
    </div>
  );
}
