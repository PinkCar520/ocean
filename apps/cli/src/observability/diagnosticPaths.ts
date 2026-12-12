// Process-local UI metadata only. Keep these paths out of the transcript.
type DiagnosticEntry = { path?: string; filePath?: string; notice: string };
let metadata: DiagnosticEntry | undefined;
let sensitive: DiagnosticEntry | undefined;

export function announceDiagnostics(kind: 'metadata' | 'sensitive', path?: string) {
  const safe = path?.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
  if (kind === 'metadata') {
    metadata = {path: safe, filePath: path, notice: '[Diagnostics] ' + (safe || 'DEBUG_LOG_UNAVAILABLE')};
    console.error(metadata.notice);
  } else {
    sensitive = {path: safe, filePath: path, notice: '[Sensitive diagnostics] ' + (safe
      ? safe + ' — may contain secrets, prompts and tool arguments. Never share without review.'
      : 'CONTENT_CAPTURE_UNAVAILABLE')};
    console.error(sensitive.notice);
  }
}

export function diagnosticPaths(current?: string) {
  const log = current ? '[Diagnostics] ' + current.replace(/[\x00-\x1f\x7f-\x9f]/g, '?') : metadata?.notice;
  return [log, sensitive?.notice].filter(Boolean).join('\n');
}

/** Presentation-only status; full paths and warnings remain in diagnosticPaths(). */
export function diagnosticStatus() {
  return [
    ...(metadata ? [{kind: 'metadata' as const, path: metadata.path, filePath: metadata.filePath}] : []),
    ...(sensitive ? [{kind: 'sensitive' as const, path: sensitive.path, filePath: sensitive.filePath}] : []),
  ];
}
