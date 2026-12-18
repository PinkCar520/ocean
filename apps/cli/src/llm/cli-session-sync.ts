import type { ModelMessage } from 'ai';
import {
  CLI_SYNC_MAX_MESSAGE_CHARS,
  CLI_SYNC_MAX_MESSAGES,
  CLI_SYNC_MAX_TOOL_ACTIVITY,
  cliSyncSnapshotSchema,
  scrubCliSyncSnapshot,
  type CliSyncMessage,
  type CliSyncSnapshot,
  type CliSyncToolActivity,
} from '@ocean/contracts';
import type { SessionStore, StoredSession } from '../utils/session-store.js';
import { resolveApiKey } from '../utils/auth.js';

/**
 * CLI session sync (2.7): opt-in per session, off by default.
 *
 * Nothing about a local CLI session leaves the machine until the user
 * explicitly enables sync for that session (`/sync on` in the REPL or
 * `ocean sessions sync on <id>`). While enabled, a whitelisted snapshot
 * (message text + tool name/outcome only) is uploaded to the Gateway
 * after each turn so the session shows in the unified list read-only.
 * Turning sync off removes Gateway visibility and deletes the synced
 * copy there; the local transcript is untouched.
 */

export interface CliSyncConnection {
  gatewayUrl: string;
  apiKey: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}

export const CLI_SYNC_ON_NOTICE =
  'Sync ON for this session: message text and tool activity (tool names ' +
  'and outcomes only, never tool input/output or credentials) will be ' +
  'uploaded to the Gateway and shown in the unified conversation list. ' +
  'Turn it off with /sync off to remove it from the list and delete the ' +
  'synced copy.';

export const CLI_SYNC_OFF_NOTICE =
  'Sync OFF for this session: it is removed from the unified conversation ' +
  'list and the synced copy on the Gateway is deleted. The local ' +
  'transcript is unchanged.';

function textOf(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content
    .filter(
      (part): part is Extract<typeof part, { type: 'text' }> =>
        part.type === 'text',
    )
    .map((part) => part.text)
    .join('\n');
}

/**
 * Project local messages onto the sync whitelist. System prompts,
 * reasoning, attachments and tool input/output are dropped by
 * construction; tool calls/results collapse to name + ok flag attached
 * to the preceding assistant message.
 */
export function projectCliSyncMessages(
  messages: readonly ModelMessage[],
): CliSyncMessage[] {
  const projected: CliSyncMessage[] = [];
  const pendingCalls = new Map<string, CliSyncToolActivity>();
  const attach = (activity: CliSyncToolActivity) => {
    let target = [...projected].reverse().find((m) => m.role === 'assistant');
    if (!target) {
      target = { role: 'assistant', content: '' };
      projected.push(target);
    }
    target.toolActivity = [...(target.toolActivity ?? []), activity].slice(
      -CLI_SYNC_MAX_TOOL_ACTIVITY,
    );
  };

  for (const message of messages) {
    if (message.role === 'user' || message.role === 'assistant') {
      if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part.type === 'tool-call') {
            pendingCalls.set(part.toolCallId, {
              toolName: part.toolName,
              ok: true,
            });
          }
        }
      }
      const content = textOf(message).slice(0, CLI_SYNC_MAX_MESSAGE_CHARS);
      const hasCalls =
        Array.isArray(message.content) &&
        message.content.some((part) => part.type === 'tool-call');
      if (content || hasCalls) projected.push({ role: message.role, content });
    } else if (message.role === 'tool' && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type !== 'tool-result') continue;
        pendingCalls.delete(part.toolCallId);
        const outputType = (part.output as { type?: string } | undefined)?.type;
        attach({
          toolName: part.toolName,
          ok: outputType !== 'error-text' && outputType !== 'error-json',
        });
      }
    }
    // system messages never sync.
  }
  // Calls without a result yet (interrupted turn) still count as activity.
  for (const activity of pendingCalls.values()) attach(activity);
  return projected.slice(-CLI_SYNC_MAX_MESSAGES);
}

export function buildCliSyncSnapshot(
  session: StoredSession,
  knownSecrets: readonly string[] = [],
): CliSyncSnapshot {
  const snapshot = scrubCliSyncSnapshot(
    {
      cliSessionId: session.id,
      ...(session.sync?.spaceId ? { spaceId: session.sync.spaceId } : {}),
      title: (session.title || 'CLI session').slice(0, 200),
      messages: projectCliSyncMessages(session.messages),
    },
    knownSecrets,
  );
  return cliSyncSnapshotSchema.parse(snapshot);
}

async function gatewayRequest(
  connection: CliSyncConnection,
  path: string,
  method: 'PUT' | 'DELETE',
  body?: unknown,
): Promise<Record<string, unknown>> {
  const fetchFn = connection.fetchFn ?? fetch;
  const response = await fetchFn(
    `${connection.gatewayUrl.replace(/\/$/, '')}${path}`,
    {
      method,
      headers: {
        'content-type': 'application/json',
        'x-api-key': connection.apiKey,
        Authorization: `Bearer ${connection.apiKey}`,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: connection.signal ?? AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) {
    throw new Error(`Gateway CLI sync failed: HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { data?: Record<string, unknown> };
  if (!payload.data || typeof payload.data !== 'object') {
    throw new Error('Invalid Gateway CLI sync response.');
  }
  return payload.data;
}

export async function uploadCliSyncSnapshot(
  connection: CliSyncConnection,
  session: StoredSession,
): Promise<{ gatewaySessionId?: string; messageCount: number }> {
  const snapshot = buildCliSyncSnapshot(session, [connection.apiKey]);
  const data = await gatewayRequest(
    connection,
    '/api/sessions/cli-sync',
    'PUT',
    snapshot,
  );
  return {
    gatewaySessionId:
      typeof data.sessionId === 'string' ? data.sessionId : undefined,
    messageCount: snapshot.messages.length,
  };
}

export async function removeCliSyncSnapshot(
  connection: CliSyncConnection,
  cliSessionId: string,
): Promise<void> {
  await gatewayRequest(
    connection,
    `/api/sessions/cli-sync/${encodeURIComponent(cliSessionId)}`,
    'DELETE',
  );
}

export interface CliSyncDeps {
  connection?: () => Promise<CliSyncConnection>;
}

async function defaultConnection(): Promise<CliSyncConnection> {
  const apiKey = await resolveApiKey();
  if (!apiKey) {
    throw new Error('CLI session sync requires authentication. Run ocean login first.');
  }
  return {
    gatewayUrl: process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000',
    apiKey,
  };
}

/**
 * Explicitly enable sync for one session and upload the current snapshot.
 * Local state is only persisted after the Gateway accepts, so a failed
 * enable leaves the session unsynced and invisible.
 */
export async function enableCliSync(
  store: SessionStore,
  workspace: string,
  sessionId: string,
  options: { spaceId?: string } & CliSyncDeps = {},
): Promise<StoredSession> {
  const session = await store.load(sessionId, workspace);
  if (session.subagent) throw new Error('Child sessions cannot be synced.');
  const connection = await (options.connection ?? defaultConnection)();
  const staged: StoredSession = {
    ...session,
    sync: {
      enabled: true,
      spaceId: options.spaceId ?? session.sync?.spaceId,
      gatewaySessionId: session.sync?.gatewaySessionId,
    },
  };
  const uploaded = await uploadCliSyncSnapshot(connection, staged);
  return store.saveSyncState(sessionId, workspace, {
    enabled: true,
    spaceId: staged.sync?.spaceId,
    gatewaySessionId: uploaded.gatewaySessionId,
    lastSyncedAt: new Date().toISOString(),
  });
}

/**
 * Disable sync: Gateway visibility/copy is removed first; only then is
 * the local flag cleared. If the Gateway call fails the session stays
 * marked synced so the user can retry instead of believing it is hidden.
 */
export async function disableCliSync(
  store: SessionStore,
  workspace: string,
  sessionId: string,
  options: CliSyncDeps = {},
): Promise<StoredSession> {
  const session = await store.load(sessionId, workspace);
  if (!session.sync?.enabled) {
    return store.saveSyncState(sessionId, workspace, { enabled: false });
  }
  const connection = await (options.connection ?? defaultConnection)();
  await removeCliSyncSnapshot(connection, sessionId);
  return store.saveSyncState(sessionId, workspace, {
    enabled: false,
    spaceId: session.sync.spaceId,
  });
}

/**
 * After-turn upload for an already-enabled session. Best effort: returns
 * a warning string on failure, null when synced or when sync is off
 * (the default — nothing is reported).
 */
export async function maybeSyncCliSession(
  store: SessionStore,
  workspace: string,
  sessionId: string,
  options: CliSyncDeps = {},
): Promise<string | null> {
  try {
    const session = await store.load(sessionId, workspace);
    if (!session.sync?.enabled || session.subagent) return null;
    const connection = await (options.connection ?? defaultConnection)();
    const uploaded = await uploadCliSyncSnapshot(connection, session);
    await store.saveSyncState(sessionId, workspace, {
      ...session.sync,
      gatewaySessionId: uploaded.gatewaySessionId,
      lastSyncedAt: new Date().toISOString(),
    });
    return null;
  } catch (error) {
    return `CLI session sync failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function formatCliSyncStatus(session: StoredSession): string {
  if (!session.sync?.enabled) {
    return (
      'Sync is OFF for this session (default): nothing is reported to the ' +
      'Gateway and it does not appear in the unified conversation list. ' +
      'Enable it explicitly with /sync on — message text and tool ' +
      'activity will then be uploaded.'
    );
  }
  const last = session.sync.lastSyncedAt
    ? ` Last synced ${session.sync.lastSyncedAt}.`
    : '';
  return (
    'Sync is ON for this session: message text and tool activity are ' +
    `uploaded to the Gateway and visible in the unified list.${last} ` +
    'Use /sync off to remove it and delete the synced copy.'
  );
}

/** Shared `/sync [on|off|status]` handling for both REPL hosts. */
export async function runCliSyncCommand(
  store: SessionStore,
  workspace: string,
  sessionId: string,
  args: string,
  options: CliSyncDeps = {},
): Promise<{ message: string; session: StoredSession }> {
  const action = args.trim().toLowerCase() || 'status';
  if (action === 'on') {
    const session = await enableCliSync(store, workspace, sessionId, options);
    return { message: CLI_SYNC_ON_NOTICE, session };
  }
  if (action === 'off') {
    const session = await disableCliSync(store, workspace, sessionId, options);
    return { message: CLI_SYNC_OFF_NOTICE, session };
  }
  if (action === 'status') {
    const session = await store.load(sessionId, workspace);
    return { message: formatCliSyncStatus(session), session };
  }
  throw new Error('Usage: /sync [on|off|status]');
}
