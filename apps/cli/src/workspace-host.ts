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

// Local chat runs on the Core runtime inside this process and does not
// depend on the Gateway connection; the runtime is constructed lazily on
// the first local request so Gateway-only operation needs no model config.
const handleLocalMessage = createDesktopLocalHostHandler({
  createRuntime: () => createDesktopLocalRuntime({ workspace: process.cwd() }),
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
  startWorkspaceHost(data as HostConfig, (status) => {
    parent.postMessage(status);
    if (status === 'disconnected') process.exit(1);
  });
});
