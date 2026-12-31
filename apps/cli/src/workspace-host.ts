import { startWorkspaceHost, type HostConfig } from './workspace-host-connection.js';
import {
  createDesktopLocalHostHandler,
  createDesktopLocalRuntime,
  isDesktopLocalHostMessage,
} from './desktop-local-runtime.js';

// Dedicated Electron utility-process entry point. The legacy daemon has a broader RPC surface.
const parent = (process as NodeJS.Process & {
  parentPort?: {
    on(event: 'message', callback: (event: { data: unknown }) => void): void;
    postMessage(message: unknown): void;
  };
}).parentPort;
if (!parent) throw new Error('Workspace Host requires a Desktop supervisor.');

// Gateway config arrives as its own message once the host registers;
// local chat itself does not depend on it, only knowledge retrieval
// (rag_search, 18A) calls back through the host credential.
let hostConfig: HostConfig | undefined;

async function knowledgeSearch(
  query: string,
  limit: number,
  signal?: AbortSignal,
  memory?: { memoryDomain: 'chat' | 'work'; memoryEnabled: boolean },
): Promise<unknown> {
  if (!hostConfig) {
    throw new Error('Knowledge retrieval is unavailable: host is not connected to the Gateway yet.');
  }
  const response = await fetch(`${hostConfig.gateway}/api/rag/search`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${hostConfig.credential}`,
      'x-ocean-host-id': hostConfig.hostId,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, limit, ...memory }),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
      : AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Knowledge search failed (${response.status}).`);
  }
  const body = await response.json() as { data?: unknown };
  return body.data ?? { status: 'Success', results: [] };
}

// Local chat runs on the Core runtime inside this process and does not
// depend on the Gateway connection; the runtime is constructed lazily on
// the first local request so Gateway-only operation needs no model config.
const handleLocalMessage = createDesktopLocalHostHandler({
  createRuntime: () => createDesktopLocalRuntime({
    workspace: process.cwd(),
    knowledgeSearch: (query, limit, signal, memory) =>
      hostConfig ? knowledgeSearch(query, limit, signal, memory) : Promise.reject(
        new Error('Knowledge retrieval is unavailable: host is not connected to the Gateway yet.'),
      ),
  }),
  post: message => parent.postMessage(message),
});

let gatewayStarted = false;
parent.on('message', ({ data }) => {
  if (isDesktopLocalHostMessage(data)) {
    void handleLocalMessage(data);
    return;
  }
  if (gatewayStarted) return;
  gatewayStarted = true;
  hostConfig = data as HostConfig;
  startWorkspaceHost(hostConfig, (status) => {
    parent.postMessage(status);
    if (status === 'disconnected') process.exit(1);
  });
});
