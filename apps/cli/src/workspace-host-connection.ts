// Dedicated Electron utility-process entry point. The legacy daemon has a broader RPC surface.
import { io } from 'socket.io-client';
import { workspaceHostMethodSchema } from '@ocean/contracts';
import { createNotebookRpc } from './tools/notebook-rpc.js';

export interface HostConfig {
  gateway: string;
  hostId: string;
  credential: string;
}
export function startWorkspaceHost({ gateway, hostId, credential }: HostConfig, notify: (status: string) => void, authorize?: (params: unknown) => void) {
  const run = createNotebookRpc(undefined, hostId);
  const socket = io(gateway, {
    query: { clientType: 'cli' },
    auth: { hostId, hostCredential: credential },
    transports: ['websocket'],
    autoConnect: false,
    reconnectionDelayMax: 15_000,
  });
  let workId: string | undefined;
  let identityTimeout: ReturnType<typeof setTimeout> | undefined;
  let identityRejected = false;
  const rejectIdentity = () => {
    if (identityRejected) return;
    identityRejected = true;
    clearTimeout(identityTimeout);
    workId = undefined;
    socket.disconnect();
    notify('unauthorized');
  };
  socket.on('connect', () => {
    if (!identityRejected) identityTimeout = setTimeout(rejectIdentity, 10_000);
  });
  socket.on('rpc_identity', (identity) => {
    if (identityRejected || identity?.hostId !== hostId || typeof identity.workId !== 'string') return;
    clearTimeout(identityTimeout);
    workId = identity.workId;
    notify('online');
  });
  socket.on('rpc_auth_error', rejectIdentity);
  socket.on('disconnect', (reason) => {
    clearTimeout(identityTimeout);
    workId = undefined;
    if (identityRejected) return;
    notify('reconnecting');
    if (reason === 'io server disconnect') notify('disconnected');
  });
  socket.on('connect_error', () => {
    if (!identityRejected) notify('reconnecting');
  });

  socket.on('rpc_request', async ({ id, method, params }) => {
    const principal = workId;
    const connection = socket.id;
    if (!principal || typeof id !== 'string') return;
    const respond = (body: object) => {
      if (socket.connected && socket.id === connection) socket.emit('rpc_response', { id, ...body });
    };
    const supported = workspaceHostMethodSchema.safeParse(method);
    if (!supported.success) {
      respond({ error: 'Method is unavailable on Desktop Workspace Host.' });
      return;
    }
    try {
      authorize?.(params);
      respond({ result: await run(supported.data, params ?? {}, principal, id) });
    } catch (error) {
      respond({ error: error instanceof Error ? error.message : 'Workspace operation failed.' });
    }
  });
  socket.connect();
  return () => {
    clearTimeout(identityTimeout);
    socket.removeAllListeners();
    socket.disconnect();
  };
}
