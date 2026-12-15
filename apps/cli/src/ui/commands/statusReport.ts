import { displayWorkspace } from '../layout/StatusBar.js';

/** A single label/value row inside a status section. */
export interface StatusField {
  label: string;
  value: string;
  /** `accent` marks a good state, `muted` unavailable or unknown detail. */
  tone?: 'default' | 'accent' | 'muted';
}

/** One navigable tab of the /status panel. */
export interface StatusSection {
  title: string;
  fields: StatusField[];
}

export type StatusReport = readonly StatusSection[];

export type StatusLoginState = 'checking' | 'logged-in' | 'logged-out';

export interface StatusReportInput {
  login: StatusLoginState;
  /** Display name when the Gateway profile is known, otherwise the user id. */
  identity?: string;
  userId: string;
  /** How the current session authenticated, e.g. `OCEAN_API_KEY`. */
  credential?: string;
  workspace: string;
  model: string;
  effort?: string;
  permissionMode: string;
  sessionId: string;
  sessionTitle?: string;
  messageCount: number;
  queuedInputs: number;
  skillsCount: number;
  voiceEnabled: boolean;
  mcp?: { connected: number; total: number };
  version: string;
  node: string;
  platform: string;
}

const loginField = (login: StatusLoginState): StatusField => login === 'checking'
  ? { label: 'Login', value: 'Checking sign-in…', tone: 'muted' }
  : login === 'logged-in'
    ? { label: 'Login', value: 'Logged in', tone: 'accent' }
    : { label: 'Login', value: 'Not logged in', tone: 'muted' };

const mcpValue = (mcp: StatusReportInput['mcp']): StatusField => !mcp || mcp.total === 0
  ? { label: 'MCP', value: 'No servers configured', tone: 'muted' }
  : { label: 'MCP', value: `${mcp.connected}/${mcp.total} connected` };

/**
 * Project the live CLI snapshot into the /status panel. The builder stays pure
 * so the panel only renders, and the reported state is easy to assert in tests.
 */
export function buildStatusReport(input: StatusReportInput): StatusReport {
  return [
    {
      title: 'Account',
      fields: [
        loginField(input.login),
        { label: 'Identity', value: input.identity ?? '—', tone: input.identity ? 'default' : 'muted' },
        { label: 'User ID', value: input.userId },
        input.credential
          ? { label: 'Credential', value: input.credential }
          : { label: 'Credential', value: 'None', tone: 'muted' },
      ],
    },
    {
      title: 'Session',
      fields: [
        { label: 'Session', value: input.sessionId },
        { label: 'Title', value: input.sessionTitle?.trim() || 'New session' },
        { label: 'Workspace', value: displayWorkspace(input.workspace) },
        { label: 'Mode', value: input.permissionMode },
        { label: 'Messages', value: String(input.messageCount) },
        { label: 'Queued', value: String(input.queuedInputs) },
        { label: 'Voice', value: input.voiceEnabled ? 'On' : 'Off' },
      ],
    },
    {
      title: 'Runtime',
      fields: [
        { label: 'Model', value: input.effort ? `${input.model} · ${input.effort}` : input.model },
        { label: 'Skills', value: String(input.skillsCount) },
        mcpValue(input.mcp),
        { label: 'CLI', value: `v${input.version}` },
        { label: 'Node', value: input.node },
        { label: 'Platform', value: input.platform },
      ],
    },
  ];
}
