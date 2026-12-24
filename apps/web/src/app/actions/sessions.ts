'use server';

import { revalidatePath } from 'next/cache';
import { mutateGateway } from '../../lib/server-gateway';

export async function createSession(
  title: string,
  spaceId = 'work',
  _workspacePath?: string,
  _workspaceSnapshot?: unknown,
  stamps?: {
    permissionMode?: 'manual' | 'auto' | 'bypass';
    executionEnvironment?: 'local' | 'cloud';
    memoryEnabled?: boolean;
    repositoryId?: string;
    bindingBranch?: string;
  },
) {
  const result = await mutateGateway<any>('/api/sessions', 'POST', {
    channel: 'web', title, spaceId,
    ...(stamps?.permissionMode ? { permissionMode: stamps.permissionMode } : {}),
    ...(stamps?.executionEnvironment
      ? { executionEnvironment: stamps.executionEnvironment }
      : {}),
    ...(stamps?.memoryEnabled !== undefined
      ? { memoryEnabled: stamps.memoryEnabled }
      : {}),
    ...(stamps?.repositoryId ? { repositoryId: stamps.repositoryId } : {}),
    ...(stamps?.bindingBranch ? { bindingBranch: stamps.bindingBranch } : {}),
  });
  revalidatePath('/app', 'layout');
  return result;
}

export async function renameSession(id: string, title: string) {
  const result = await mutateGateway<any>(`/api/sessions/${encodeURIComponent(id)}`, 'PATCH', { title });
  revalidatePath('/app', 'layout');
  return result;
}

export async function deleteSession(id: string) {
  const result = await mutateGateway<any>(`/api/sessions/${encodeURIComponent(id)}`, 'DELETE');
  revalidatePath('/app', 'layout');
  return result;
}
