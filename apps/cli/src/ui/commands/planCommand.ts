import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { PlanFile } from '../../utils/permissions/planFile.js';
import type { PermissionPolicy } from '@ocean/local-tools/utils/permission-policy.js';

type Editor = (file: string) => Promise<void>;

/** Reference commands/plan: direct user entry, actual document review, and
 * staged editing without exposing the canonical file to an external editor. */
export async function executePlanCommand(options: {
  args: string; file: PlanFile; policy: PermissionPolicy; sessionId: string;
  verify: () => void; editor?: Editor;
}): Promise<{message: string; prompt?: string}> {
  const { file, policy, sessionId, verify } = options;
  const args = options.args.trim();
  verify();
  const version = policy.getPolicyVersion();
  if (!policy.isPlanning()) {
    if (policy.evaluate('EnterPlanMode', {}) === 'deny') throw new Error('Plan mode entry denied by policy.');
    file.verify();
    policy.applyPlanModeTransition('enter', {sessionId, policyVersion: version});
    return {message:'Enabled Plan mode.', ...(args && args !== 'open' ? {prompt:'Plan the following task:\n' + args} : {})};
  }
  const check = (name: string) => {
    verify();
    if (policy.getPolicyVersion() !== version || !policy.allowsPlanFile(name, file.path, sessionId))
      throw new Error('Plan file access is no longer authorized.');
  };
  check('file_read');
  const plan = file.read();
  if (!plan?.content.trim()) return {message:'Already in Plan mode. No plan written yet.'};
  if (args.split(/\s+/)[0] !== 'open') {
    const safe = (value: string) => value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
    return {message:'Current Plan\n' + safe(plan.path) + '\n\n' + safe(plan.content) + '\n\n/plan open to edit this plan.'};
  }
  check('file_edit');
  const directory = await mkdtemp(join(dirname(file.path), 'editor-'));
  try {
    const staged = new PlanFile(directory, 'edit', directory);
    await staged.write(plan.content, undefined, () => check('file_edit'));
    await (options.editor ?? openConfiguredEditor)(staged.path);
    check('file_edit');
    const edited = staged.read();
    if (!edited) throw new Error('Edited plan is missing.');
    if (edited.digest !== plan.digest) await file.write(edited.content, plan.digest, () => check('file_edit'));
    else if (file.read()?.digest !== plan.digest) throw new Error('Plan changed during editing.');
    return {message:'Plan reviewed in editor. Request fresh approval before implementation.'};
  } finally { await rm(directory, {recursive:true, force:true}); }
}

/** Waiting GUI editors do not compete with Ink for stdin. Terminal editor
 * handoff requires the native renderer to relinquish and restore input. */
export function openConfiguredEditor(file: string): Promise<void> {
  const executable = (process.env.VISUAL || process.env.EDITOR || '').trim();
  const family = basename(executable).replace(/\.exe$/i, '');
  if (!['code','code-insiders','cursor','windsurf','codium','subl'].includes(family))
    return Promise.reject(new Error('Set VISUAL or EDITOR to a supported waiting GUI editor (code, cursor, windsurf, codium or subl).'));
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['--wait', file], {shell:false, stdio:'ignore'});
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error('Editor did not complete: ' + (signal ?? code))));
  });
}
