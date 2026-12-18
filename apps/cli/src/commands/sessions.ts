import type { Command } from 'commander';
import { resolve } from 'node:path';
import { readGatewaySessions } from '../llm/gateway-session.js';
import { resolveApiKey } from '../utils/auth.js';
import { SessionStore } from '../utils/session-store.js';
import {
  CLI_SYNC_OFF_NOTICE,
  CLI_SYNC_ON_NOTICE,
  disableCliSync,
  enableCliSync,
  formatCliSyncStatus,
} from '../llm/cli-session-sync.js';

async function readRemote(sessionId?: string, spaceId?: string) {
  const apiKey = await resolveApiKey();
  if (!apiKey) throw new Error('Gateway sessions require authentication. Run ocean login first.');
  return readGatewaySessions({
    gatewayUrl: process.env.OCEAN_GATEWAY_URL || 'http://localhost:3000',
    apiKey,
    signal: AbortSignal.timeout(15_000),
  }, sessionId, spaceId);
}

export function registerSessionCommands(program: Command): void {
  const sessions = program.command('sessions').description('Find saved sessions and conversation messages');
  sessions.command('list')
    .option('--space <id>', 'List Gateway sessions in this Space')
    .action(async (_options: unknown, command: Command) => {
      const options = command.optsWithGlobals<{ gateway?: boolean; space?: string; workspace: string }>();
      if (options.space && !options.gateway) throw new Error('--space requires --gateway.');
      const rows = options.gateway
        ? await readRemote(undefined, options.space)
        : (await new SessionStore().list(resolve(options.workspace))).map((session) => ({ id: session.id, title: session.title, updatedAt: session.updatedAt, syncEnabled: session.sync?.enabled === true }));
      process.stdout.write(`${JSON.stringify(rows)}\n`);
    });
  sessions.command('history').argument('<session-id>')
    .action(async (id: string, _options: unknown, command: Command) => {
      const options = command.optsWithGlobals<{ gateway?: boolean; workspace: string }>();
      const messages = options.gateway
        ? await readRemote(id)
        : (await new SessionStore().load(id, resolve(options.workspace))).messages;
      process.stdout.write(`${JSON.stringify(messages)}\n`);
    });
  // Per-session sync opt-in (2.7): local CLI sessions are invisible to the
  // Gateway by default; `sync on` explicitly uploads message text and
  // tool activity so the session appears in the unified list, `sync off`
  // removes that visibility and deletes the synced copy.
  sessions.command('sync')
    .description('Show or change Gateway sync for one local session (default off)')
    .argument('<action>', 'on, off or status')
    .argument('<session-id>')
    .option('--space <id>', 'Space the synced session belongs to (sync on only)')
    .action(async (action: string, id: string, _options: unknown, command: Command) => {
      const options = command.optsWithGlobals<{ space?: string; workspace: string }>();
      const store = new SessionStore();
      const workspace = resolve(options.workspace);
      if (action === 'on') {
        const session = await enableCliSync(store, workspace, id, { spaceId: options.space });
        process.stdout.write(`${CLI_SYNC_ON_NOTICE}\n${JSON.stringify({ id: session.id, syncEnabled: true, gatewaySessionId: session.sync?.gatewaySessionId ?? null })}\n`);
      } else if (action === 'off') {
        if (options.space) throw new Error('--space is only valid with sync on.');
        const session = await disableCliSync(store, workspace, id);
        process.stdout.write(`${CLI_SYNC_OFF_NOTICE}\n${JSON.stringify({ id: session.id, syncEnabled: false })}\n`);
      } else if (action === 'status') {
        const session = await store.load(id, workspace);
        process.stdout.write(`${formatCliSyncStatus(session)}\n${JSON.stringify({ id: session.id, syncEnabled: session.sync?.enabled === true, lastSyncedAt: session.sync?.lastSyncedAt ?? null })}\n`);
      } else {
        throw new Error('Usage: ocean sessions sync <on|off|status> <session-id>');
      }
    });
}
