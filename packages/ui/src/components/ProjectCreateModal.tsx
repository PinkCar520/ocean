import React, { useRef, useState } from 'react';
import { api } from '../lib/api-client';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { CONFIRM_DIALOG_CONTENT, CONFIRM_DIALOG_FOOTER, CONFIRM_CANCEL } from './ui/overlay-styles';
import { cn } from '../lib/utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog';

interface ProjectCreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: (project: { id: string; name: string }) => void;
  client?: typeof api;
}

export function ProjectCreateModal({ isOpen, onClose, onCreated, client = api }: ProjectCreateModalProps) {
  const [newProjectName, setNewProjectName] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');
  const close = () => { if (!pending.current) { setError(''); onClose(); } };

  const handleQuickCreate = async () => {
    const name = newProjectName.trim();
    if (!name || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      let finalDescription = '';

      if ((window as any).api?.createLocalProject) {
        // Desktop native FS creation
        const res = await (window as any).api.createLocalProject(name);
        if (res.success && res.path) {
          finalDescription = `(path:${res.path})`;
        } else {
          throw new Error('Local folder creation failed: ' + (res.error || 'Unknown error'));
        }
      } else {
        // Fallback or daemon API
        const rpcRes = await client.post<any>('/api/user/node/create-local-project', {
          projectName: name,
          category: 'Engineering'
        });
        if (rpcRes.success && rpcRes.path) {
          finalDescription = `(path:${rpcRes.path})`;
        } else {
          throw new Error('Unable to create a local project folder.');
        }
      }

      // 2. 存入云端数据库同步状态
      const res = await client.post<{ success: boolean; data?: { id: string; name: string } }>('/api/knowledge-projects', {
        name,
        category: 'Engineering',
        description: finalDescription
      });

      if (!res.success || typeof res.data?.id !== 'string' || !res.data.id) throw new Error('Project creation failed.');
      onCreated?.({ id: res.data.id, name: res.data.name || name });
      setNewProjectName('');
      onClose();
    } catch (err) {
      console.error('Failed to quick create project:', err);
      setError(err instanceof Error ? err.message : 'Project creation failed. Please try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className={cn(CONFIRM_DIALOG_CONTENT, "sm:max-w-[400px]")} showCloseButton={!busy} onEscapeKeyDown={event => { if (busy) event.preventDefault(); }} onPointerDownOutside={event => { if (busy) event.preventDefault(); }}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>Create New Project</DialogTitle>
          <DialogDescription className="leading-relaxed">
            Enter a name for your new local project workspace.
          </DialogDescription>
        </DialogHeader>
        <div>
          <Input
            autoFocus
            disabled={busy}
            aria-label="Project name"
            value={newProjectName}
            onChange={e => setNewProjectName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleQuickCreate();
              if (e.key === 'Escape' && !busy) close();
            }}
            placeholder="e.g. my-awesome-project"
            className="text-sm"
          />
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter className={CONFIRM_DIALOG_FOOTER}>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={close}
            className={CONFIRM_CANCEL}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleQuickCreate}
            disabled={busy || !newProjectName.trim()}
            className="shadow-none"
          >
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
