import React, { useState } from 'react';
import { api } from '../lib/api-client';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { CONFIRM_DIALOG_CONTENT, CONFIRM_DIALOG_FOOTER, CONFIRM_CANCEL } from './ui/overlay-styles';
import { cn } from '../lib/utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog';

interface ProjectCreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: (name: string) => void;
}

export function ProjectCreateModal({ isOpen, onClose, onCreated }: ProjectCreateModalProps) {
  const [newProjectName, setNewProjectName] = useState('');

  const handleQuickCreate = async () => {
    const name = newProjectName.trim();
    if (!name) {
      onClose();
      return;
    }
    try {
      let finalDescription = '';

      if ((window as any).api?.createLocalProject) {
        // Desktop native FS creation
        const res = await (window as any).api.createLocalProject(name);
        if (res.success && res.path) {
          finalDescription = `(path:${res.path})`;
        } else {
          alert('本地文件夹创建失败: ' + res.error);
        }
      } else {
        // Fallback or daemon API
        const rpcRes = await api.post<any>('/api/user/node/create-local-project', {
          projectName: name,
          category: 'Engineering'
        });
        if (rpcRes.success && rpcRes.path) {
          finalDescription = `(path:${rpcRes.path})`;
        }
      }

      // 2. 存入云端数据库同步状态
      const res = await api.post<any>('/api/knowledge-projects', {
        name,
        category: 'Engineering',
        description: finalDescription
      });

      if (res.success) {
        onCreated?.(name);
      }
    } catch (err) {
      console.error('Failed to quick create project:', err);
    }
    setNewProjectName('');
    onClose();
  };

  return (
    <Dialog open={isOpen} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className={cn(CONFIRM_DIALOG_CONTENT, "sm:max-w-[400px]")}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>Create New Project</DialogTitle>
          <DialogDescription className="leading-relaxed">
            Enter a name for your new local project workspace.
          </DialogDescription>
        </DialogHeader>
        <div>
          <Input
            autoFocus
            value={newProjectName}
            onChange={e => setNewProjectName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleQuickCreate();
              if (e.key === 'Escape') onClose();
            }}
            placeholder="e.g. my-awesome-project"
            className="text-sm"
          />
        </div>
        <DialogFooter className={CONFIRM_DIALOG_FOOTER}>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className={CONFIRM_CANCEL}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleQuickCreate}
            className="shadow-none"
          >
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
