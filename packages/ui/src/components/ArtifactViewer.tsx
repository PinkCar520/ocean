'use client';

import { useEffect, useState } from 'react';
import { authFetch } from '../lib/api-client';
import type { ChatTransport } from '../lib/chat-host';

export interface ArtifactMeta {
  runId: string;
  artifactId: string;
  name: string;
  uri?: string;
  contentType?: string;
}

/**
 * ArtifactViewer —— Phase 6 6f：统一 Artifact 查看器。
 * 通过 `/api/runs/:id/artifacts/:artifactId` 拉取产物内容，
 * 按 content-type 渲染（文本 / JSON / 图片 / 其他=下载）。
 */
export function ArtifactViewer({ runId, artifactId, name, contentType, fetchArtifact = authFetch }: ArtifactMeta & { fetchArtifact?: ChatTransport['fetch'] }) {
  const [state, setState] = useState<'loading' | 'error' | 'ready'>('loading');
  const [content, setContent] = useState<string | null>(null);
  const [isImage, setIsImage] = useState(false);
  const [download, setDownload] = useState<{ url: string; runId: string; artifactId: string; fetcher: ChatTransport['fetch']; contentType?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    let imageUrl: string | undefined;
    const controller = new AbortController();
    setState('loading');
    setDownload(null);
    const url = `/api/runs/${runId}/artifacts/${artifactId}`;
    fetchArtifact(url, { signal: controller.signal })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const imageType = contentType?.split(';')[0].trim().toLowerCase();
        const image = !!imageType && ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'].includes(imageType);
        const raw = image ? null : await blob.text();
        if (cancelled) return;
        // Never navigate to executable artifact content; download as inert bytes.
        objectUrl = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
        if (image) imageUrl = URL.createObjectURL(new Blob([blob], { type: imageType }));
        setDownload({ url: objectUrl, runId, artifactId, fetcher: fetchArtifact, contentType });
        setContent(imageUrl ?? raw);
        setIsImage(image);
        setState('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('[Artifact] load failed:', err);
        setState('error');
      });
    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [runId, artifactId, contentType, fetchArtifact]);

  const current = download?.runId === runId && download.artifactId === artifactId && download.fetcher === fetchArtifact && download.contentType === contentType;
  const isJson = contentType?.includes('json') || name.endsWith('.json');

  return (
    <div className="rounded-lg border border-border bg-card overflow-hidden">
      <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5">
        <span className="text-xs font-medium text-foreground truncate">{name}</span>
        {current && download && (
          <a href={download.url} download={name} className="shrink-0 text-xs text-primary hover:underline">
            下载
          </a>
        )}
      </div>
      <div className="p-3">
        {state === 'loading' && <p className="text-xs text-muted-foreground">加载产物…</p>}
        {state === 'error' && <p className="text-xs text-destructive">产物加载失败</p>}
        {state === 'ready' && current && isImage && content && (
          <img src={content} alt={name} className="max-h-64 w-auto rounded" />
        )}
        {state === 'ready' && current && !isImage && content && (
          <pre className={`max-h-64 overflow-auto text-xs leading-relaxed ${isJson ? 'text-status-success' : 'text-foreground'}`}>
            {isJson ? (() => {
              try { return JSON.stringify(JSON.parse(content), null, 2); } catch { return content; }
            })() : content}
          </pre>
        )}
      </div>
    </div>
  );
}
