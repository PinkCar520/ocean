// Process-local UI metadata only. Keep these paths out of the transcript.
let metadata: string | undefined;
let sensitive: string | undefined;

export function announceDiagnostics(kind: 'metadata' | 'sensitive', path?: string) {
  const safe = path?.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
  if (kind === 'metadata') {
    metadata = '[Diagnostics] ' + (safe || 'DEBUG_LOG_UNAVAILABLE');
    console.error(metadata);
  } else {
    sensitive = '[Sensitive diagnostics] ' + (safe
      ? safe + ' — may contain secrets, prompts and tool arguments. Never share without review.'
      : 'CONTENT_CAPTURE_UNAVAILABLE');
    console.error(sensitive);
  }
}

export function diagnosticPaths(current?: string) {
  const log = current ? '[Diagnostics] ' + current.replace(/[\x00-\x1f\x7f-\x9f]/g, '?') : metadata;
  return [log, sensitive].filter(Boolean).join('\n');
}
