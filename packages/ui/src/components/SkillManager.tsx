import React, { useState, useEffect } from 'react';
import { api } from '../lib/api-client';
import { Plus, Save, Trash2, Cpu, Play, ArrowLeft, Wrench, MoreVertical, MessageSquare, HelpCircle, Edit2, Download, UploadCloud, RefreshCw, Info, Search, Pin, Terminal, History, Copy, ChevronDown, X, Sparkles } from 'lucide-react';
import CodeEditor from '@uiw/react-textarea-code-editor';
import { cn } from '../lib/utils';
import { useTranslation } from 'react-i18next';
import { SkillSandbox } from './SkillSandbox';
import { ConfirmDialog } from './ui/confirm-dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { HeaderIconButton } from './chat/HeaderIconButton';
import { CONFIRM_DIALOG_CONTENT, CONFIRM_DIALOG_FOOTER, CONFIRM_CANCEL } from './ui/overlay-styles';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from './ui/dropdown-menu';
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from './ui/tooltip';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from './ui/dialog';

export function SkillManager({ token, onMainTabChange, user }: { token?: string | null, onMainTabChange?: (tab: string) => void, user?: any }) {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<any[]>([]);
  const [activeSkill, setActiveSkill] = useState<any | null>(null);
  const [originalSkill, setOriginalSkill] = useState<any | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [isFormEditable, setIsFormEditable] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [pinnedSkillIds, setPinnedSkillIds] = useState<string[]>([]);
  const [pendingNavigation, setPendingNavigation] = useState<any | null>(null);
  const [skillHistory, setSkillHistory] = useState<any[]>([]);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  
  // AI Generate state
  const [isAIGenerateOpen, setIsAIGenerateOpen] = useState(false);
  const [aiInstruction, setAiInstruction] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);

  const hasUnsavedChanges = isFormEditable && JSON.stringify(activeSkill) !== JSON.stringify(originalSkill);

  useEffect(() => {
    if (activeSkill?.id) {
      api.get(`/api/skills/${activeSkill.id}/history`)
        .then((res: any) => {
          if (res.data?.data) {
            setSkillHistory(res.data.data);
          } else if (Array.isArray(res.data)) {
            setSkillHistory(res.data);
          }
        })
        .catch(err => {
          console.error('Failed to fetch skill history', err);
          setSkillHistory([]);
        });
    } else {
      setSkillHistory([]);
    }
  }, [activeSkill?.id]);

  const syncPinnedSkills = async (ids: string[]) => {
    if (!user) return;
    try {
      const config = user.preferences?.config || {};
      await api.patch('/api/user/preferences', {
        config: {
          ...config,
          pinnedSkillIds: ids,
        }
      });
    } catch (e) {
      console.error('Failed to sync pinned skills', e);
    }
  };

  useEffect(() => {
    fetchSkills();
    if (user?.preferences?.config?.pinnedSkillIds) {
      setPinnedSkillIds(user.preferences.config.pinnedSkillIds);
    } else {
      const savedPins = localStorage.getItem('ocean_pinned_skills');
      if (savedPins) {
        try {
          const parsed = JSON.parse(savedPins);
          setPinnedSkillIds(parsed);
          if (user) syncPinnedSkills(parsed);
        } catch (e) {}
      }
    }
  }, [user?.id]);

  const fetchSkills = async () => {
    try {
      const res = await api.get<any>('/api/skills');
      if (res.data) {
        setSkills(res.data);

        // Auto-select skill if specified in localStorage (e.g., from ChatInput click)
        const targetName = localStorage.getItem('ocean_active_skill_name');
        if (targetName) {
          const target = res.data.find((s: any) => s.name === targetName);
          if (target) {
            setActiveSkill(target);
            setOriginalSkill(target);
            setIsEditing(true);
            setIsFormEditable(false);
          }
          localStorage.removeItem('ocean_active_skill_name');
        }
      }
    } catch (err) {
      console.error('Failed to fetch skills', err);
    }
  };

  useEffect(() => {
    if (localStorage.getItem('ocean_skill_create') === '1') {
      localStorage.removeItem('ocean_skill_create');
      handleCreate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCreate = () => {
    if (hasUnsavedChanges) {
      setPendingNavigation('create');
      return;
    }
    const newSkill = {
      name: 'New Skill',
      description: '',
      triggerKws: [],
      content: '# Context\n\nYou are an expert in...',
      isPublic: true,
    };
    setActiveSkill(newSkill);
    setOriginalSkill(newSkill);
    setIsEditing(true);
    setIsFormEditable(true);
  };

  const handleAIGenerate = async () => {
    if (!aiInstruction.trim()) return;
    setIsGenerating(true);
    try {
      const res: any = await api.post('/api/skills/generate', { instruction: aiInstruction });
      const generatedSkill = res.data?.data || res.data;
      if (generatedSkill) {
        const newSkill = {
          name: generatedSkill.name || 'Generated Skill',
          description: generatedSkill.description || '',
          triggerKws: generatedSkill.triggerKws || [],
          content: generatedSkill.content || '',
          isPublic: true,
        };
        setActiveSkill(newSkill);
        setOriginalSkill(newSkill);
        setIsEditing(true);
        setIsFormEditable(true);
        setIsAIGenerateOpen(false);
        setAiInstruction('');
      }
    } catch (err) {
      console.error('Failed to generate skill', err);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleUploadSkill = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.skill,.zip';
    input.onchange = async (e: any) => {
      const file = e.target.files[0];
      if (!file) return;

      const formData = new FormData();
      formData.append('file', file);

      try {
        const res = await api.post<any>('/api/skills/upload', formData);
        if (res.success) {
          await fetchSkills();
          if (res.data?.skill) {
             setActiveSkill(res.data.skill);
             setOriginalSkill(res.data.skill);
             setIsEditing(true);
             setIsFormEditable(false);
          }
        } else {
          console.error('Upload failed', res.error);
          alert('Failed to upload skill: ' + res.error);
        }
      } catch (err: any) {
        console.error('Upload error', err);
        alert('Failed to upload skill: ' + err.message);
      }
    };
    input.click();
  };

  const handleDiscardAndNavigate = () => {
    if (pendingNavigation === 'create') {
      const newSkill = {
        name: 'New Skill',
        description: '',
        triggerKws: [],
        content: '# Context\n\nYou are an expert in...',
        isPublic: true,
      };
      setActiveSkill(newSkill);
      setOriginalSkill(newSkill);
      setIsEditing(true);
      setIsFormEditable(true);
    } else if (pendingNavigation === 'explore') {
      onMainTabChange?.('explore');
    } else if (pendingNavigation) {
      setActiveSkill(pendingNavigation);
      setOriginalSkill(pendingNavigation);
      setIsEditing(true);
      setIsFormEditable(false);
    }
    setPendingNavigation(null);
  };

  const togglePin = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setPinnedSkillIds(prev => {
      const next = prev.includes(id) ? prev.filter(p => p !== id) : [...prev, id];
      localStorage.setItem('ocean_pinned_skills', JSON.stringify(next));
      syncPinnedSkills(next);
      return next;
    });
  };

  const handleExport = () => {
    if (!activeSkill) return;
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(activeSkill, null, 2));
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute("href", dataStr);
    downloadAnchorNode.setAttribute("download", `${activeSkill.name}.json`);
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
  };

  const restoreVersion = (version: any) => {
    setActiveSkill({ ...activeSkill, content: version.content, name: version.name });
    setIsEditing(true);
    setIsFormEditable(true);
  };

  const handleSave = async () => {
    if (!activeSkill) return;
    try {
      if (activeSkill.id) {
        // Update
        await api.put(`/api/skills/${activeSkill.id}`, activeSkill);
      } else {
        // Create
        const res = await api.post<any>('/api/skills', activeSkill);
        const createdSkill = res.data?.data || res.data;
        setActiveSkill(createdSkill);
        activeSkill.id = createdSkill.id; // temporary mutation to ensure the following code has the ID
      }
      await fetchSkills();
      
      const skillId = activeSkill.id;

      if (skillId) {
        try {
          const histRes = await api.get<any>(`/api/skills/${skillId}/history`);
          if (histRes.data?.data) {
            setSkillHistory(histRes.data.data);
          }
        } catch (e) {
          console.error('Failed to refresh history', e);
        }
      }

      setOriginalSkill(activeSkill);
      setIsFormEditable(false);
    } catch (err) {
      console.error('Failed to save skill', err);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.delete(`/api/skills/${id}`);
      if (activeSkill?.id === id) {
        setActiveSkill(null);
        setIsEditing(false);
      }
      await fetchSkills();
    } catch (err) {
      console.error('Failed to delete skill', err);
    }
  };

  const filteredSkills = skills.filter(s => {
    const term = searchQuery.toLowerCase();
    if (!term) return true;
    return s.name.toLowerCase().includes(term) ||
           (s.description && s.description.toLowerCase().includes(term)) ||
           (s.trigger_keywords && s.trigger_keywords.some((k: string) => k.toLowerCase().includes(term)));
  });

  const pinnedSkills = filteredSkills.filter(s => pinnedSkillIds.includes(s.id));
  const unpinnedSkills = filteredSkills.filter(s => !pinnedSkillIds.includes(s.id));

  const renderSkillItem = (s: any, isPinned: boolean) => (
    <div
      key={s.id}
      onClick={() => {
        if (hasUnsavedChanges) {
          if (activeSkill?.id !== s.id) {
            setPendingNavigation(s);
          }
        } else {
          setActiveSkill(s);
          setOriginalSkill(s);
          setIsEditing(true);
          setIsFormEditable(false);
        }
      }}
      className={cn(
        "min-h-9 px-2.5 py-1.5 rounded-xl cursor-pointer text-sm font-medium transition-colors group flex items-center justify-between mb-0.5",
        activeSkill?.id === s.id ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
      )}
    >
      <div className="flex items-center gap-2 overflow-hidden flex-1">
        <Terminal className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{s.name}</span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          onClick={(e) => togglePin(e, s.id)}
          className={cn(
            "inline-flex size-7 shrink-0 items-center justify-center rounded-lg hover:bg-border/50 transition-opacity focus-visible:opacity-100",
            isPinned ? "opacity-100 text-primary" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 text-muted-foreground hover:text-foreground"
          )}
          title={isPinned ? "Unpin" : "Pin to top"}
        >
          <Pin className={cn("size-4", isPinned && "fill-current")} />
        </button>
        {/* Status dot */}
        <div className="w-1.5 h-1.5 rounded-full bg-status-success-tint mr-1" title="Active"></div>
      </div>
    </div>
  );

  return (
    <div className="flex w-full h-full bg-background font-sans">
      {/* Left Sidebar: List of Skills */}
      <div className="w-64 border-r border-border bg-muted/30 flex flex-col shrink-0">
        <div className="px-4 py-0 border-b border-border flex items-center justify-between shrink-0 h-[60px]">
          <h2 className="font-sans text-sm font-medium text-foreground flex items-center gap-1 min-w-0 whitespace-nowrap">
            <button
              onClick={() => {
                if (hasUnsavedChanges) {
                  setPendingNavigation('explore');
                } else {
                  onMainTabChange?.('explore');
                }
              }}
              className="relative z-10 -ml-1 mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              style={{ WebkitAppRegion: 'no-drag' } as any}
              title="Return to Skill Library"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            Skill Studio
          </h2>
          <div className="flex items-center gap-1">
            <button 
              onClick={() => setIsAIGenerateOpen(true)}
              className="relative z-10 inline-flex h-7 w-8 items-center justify-center rounded-lg hover:bg-muted text-status-success transition-colors"
              style={{ WebkitAppRegion: 'no-drag' } as any}
              title="Generate with AI"
            >
              <Sparkles className="w-4 h-4" />
            </button>
            <button 
              onClick={handleUploadSkill}
              className="relative z-10 inline-flex h-7 w-8 items-center justify-center rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
              style={{ WebkitAppRegion: 'no-drag' } as any}
              title="Upload Skill (.skill or .zip)"
            >
              <UploadCloud className="w-4 h-4" />
            </button>
            <button 
              onClick={handleCreate}
              className="relative z-10 inline-flex h-7 w-8 items-center justify-center rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
              style={{ WebkitAppRegion: 'no-drag' } as any}
              title="Create New Skill"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search Bar */}
        <div className="px-4 py-2 border-b border-border">
          <div className="relative">
            <Search className="pointer-events-none size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              type="text"
              aria-label="Search skills"
              placeholder="Search skills..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="h-9 rounded-xl pl-9 pr-3 text-sm"
            />
          </div>
          <div className="text-xs font-normal text-muted-foreground mt-2 px-1">
            {filteredSkills.length} {filteredSkills.length === 1 ? 'Skill' : 'Skills'}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {pinnedSkills.length > 0 && (
            <div className="mb-2">
              <div className="px-2 py-1 text-xs font-medium text-muted-foreground">Pinned</div>
              {pinnedSkills.map(s => renderSkillItem(s, true))}
            </div>
          )}
          {unpinnedSkills.length > 0 && (
            <div>
              {pinnedSkills.length > 0 && <div className="px-2 py-1 text-xs font-medium text-muted-foreground mt-2">All Skills</div>}
              {unpinnedSkills.map(s => renderSkillItem(s, false))}
            </div>
          )}
          {filteredSkills.length === 0 && (
            <div className="px-2 py-4 text-center text-[13px] text-muted-foreground/80">
              No skills found.
            </div>
          )}
        </div>
      </div>

      {/* Main Area: Editor + Sandbox */}
      <div className="flex-1 flex flex-col md:flex-row h-full overflow-hidden">
        {isEditing && activeSkill ? (
          <>
            {/* Editor */}
            <div className="flex-1 flex flex-col border-r border-border bg-background">
              {/* Header */}
              <div className="px-6 py-0 border-b border-border flex items-center justify-between shrink-0 h-[60px]">
                <h3 className="font-sans text-sm font-medium text-foreground">Edit Skill</h3>
                <div 
                  className="flex items-center gap-2 relative z-10 titlebar-no-drag"
                  style={{ WebkitAppRegion: 'no-drag' } as any}
                >
                  {isFormEditable && (
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => {
                          setActiveSkill(originalSkill);
                          setIsFormEditable(false);
                        }}
                        title="Cancel Editing"
                        className="inline-flex h-7 w-8 items-center justify-center rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <X className="size-4" />
                      </button>
                      <HeaderIconButton
                        onClick={handleSave}
                        title="Save Changes" className="text-primary"><Save className="size-4" /></HeaderIconButton>
                    </div>
                  )}
                  {!isFormEditable && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button aria-label="Skill actions" className="inline-flex h-7 w-8 items-center justify-center rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors">
                          <MoreVertical className="size-4" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" sideOffset={8} className="w-56 p-1">
                        <DropdownMenuItem 
                          onClick={() => setIsFormEditable(true)}
                          className="flex items-center gap-3 cursor-pointer"
                        >
                          <Edit2 className="w-4 h-4 text-foreground shrink-0" />
                          <span className="text-[13px] font-medium text-foreground flex-1">Edit</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem 
                          onClick={handleExport}
                          className="flex items-center gap-3 cursor-pointer"
                        >
                          <Download className="w-4 h-4 text-foreground shrink-0" />
                          <span className="text-[13px] font-medium text-foreground flex-1">Export</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem 
                          onClick={() => {
                            if (activeSkill) {
                              localStorage.setItem('ocean_try_skill_name', activeSkill.name);
                              window.location.hash = '#/';
                              onMainTabChange?.('chat');
                            }
                          }}
                          className="flex items-center gap-3 cursor-pointer"
                        >
                          <MessageSquare className="w-4 h-4 text-foreground shrink-0" />
                          <span className="text-[13px] font-medium text-foreground flex-1">Try in chat</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator className="bg-border/50 my-1" />
                        <DropdownMenuItem 
                          onClick={() => setIsDeleteConfirmOpen(true)}
                          className="flex items-center gap-3 cursor-pointer text-destructive focus:text-destructive"
                        >
                          <Trash2 className="size-4 shrink-0 text-destructive" />
                          <span className="text-sm font-medium text-destructive flex-1">Uninstall</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>

              <div className="flex-1 p-6 overflow-y-auto space-y-4">
                {/* Meta info section */}
                <div className="pb-4 border-b border-border/50 space-y-4">
                  <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
                    <div className="flex flex-col gap-1.5 min-w-0">
                      <span className="text-[13px] text-muted-foreground/80 whitespace-nowrap">Added by</span>
                      <span className="text-[14px] font-medium text-foreground truncate">{activeSkill.id ? (activeSkill.user?.name || activeSkill.author || 'Unknown') : (user?.name || 'You')}</span>
                    </div>
                    <div className="flex flex-col gap-1.5 min-w-0">
                      <span className="text-[13px] text-muted-foreground/80 whitespace-nowrap">Last updated</span>
                      <span className="text-[14px] font-medium text-foreground whitespace-nowrap">
                        {activeSkill.updatedAt ? new Date(activeSkill.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Today'}
                      </span>
                    </div>
                    <div className="flex flex-col gap-1.5 min-w-0">
                      <span className="text-[13px] text-muted-foreground/80 whitespace-nowrap">Trigger</span>
                      <TooltipProvider>
                        <Tooltip delayDuration={0}>
                          <TooltipTrigger asChild>
                            <span className="text-[14px] font-medium text-foreground border-b border-dashed border-muted-foreground/50 self-start cursor-help pb-0.5 whitespace-nowrap">
                              Slash command + auto
                            </span>
                          </TooltipTrigger>
                          <TooltipContent 
                            variant="detail" className="max-w-[250px]"
                            sideOffset={6}
                          >
                            Appears in the / menu. Ocean can also run it automatically when relevant.
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </div>
                    <div className="flex flex-col gap-1.5 min-w-0">
                      <span className="text-[13px] text-muted-foreground/80 whitespace-nowrap">History</span>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            className="flex items-center gap-1.5 text-[14px] font-medium text-foreground hover:text-primary transition-colors self-start cursor-pointer border-b border-dashed border-muted-foreground/50 pb-0.5 whitespace-nowrap"
                            title="Select Version"
                          >
                            <History className="w-3.5 h-3.5 opacity-50" />
                            Current
                            <ChevronDown className="w-3.5 h-3.5 opacity-50" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-[200px] p-1">
                          <div className="px-2.5 py-1.5 text-xs font-medium text-muted-foreground">Restore Version</div>
                          {skillHistory.length === 0 && (
                            <div className="px-2 py-2 text-[12px] text-muted-foreground/80">No history available</div>
                          )}
                          {skillHistory.map((version, index) => (
                            <DropdownMenuItem 
                              key={index} 
                              onClick={() => restoreVersion(version)}
                              className="flex items-center gap-2 cursor-pointer text-sm"
                            >
                              <History className="w-3.5 h-3.5 text-muted-foreground/80 shrink-0" />
                              <span className="truncate">{new Date(version.createdAt || version.timestamp).toLocaleString()}</span>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                  <div>
                    <label className="flex items-center gap-1.5 text-[13px] text-muted-foreground/80 mb-1.5">
                      Description <Info className="w-3.5 h-3.5 text-muted-foreground/80" />
                    </label>
                    {isFormEditable ? (
                      <Textarea
                        value={activeSkill.description}
                        onChange={e => setActiveSkill({ ...activeSkill, description: e.target.value })}
                        className="border-border rounded-xl p-3 min-h-20"
                      />
                    ) : (
                      <div className="text-[14px] leading-relaxed text-foreground">
                        {activeSkill.description || 'No description provided.'}
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-muted-foreground mb-1.5">Name</label>
                  <Input
                    type="text"
                    value={activeSkill.name}
                    readOnly={!isFormEditable}
                    onChange={e => setActiveSkill({ ...activeSkill, name: e.target.value })}
                    className={cn(
                      "w-full h-10 rounded-xl text-sm",
                      isFormEditable ? "bg-card" : "bg-muted/50 text-muted-foreground"
                    )}
                  />
                </div>
                <div>
                  <label className="block text-[13px] text-muted-foreground/80 mb-1.5">Trigger Keywords (comma separated)</label>
                  <Input
                    type="text"
                    value={(activeSkill.triggerKws || []).join(', ')}
                    readOnly={!isFormEditable}
                    onChange={e => setActiveSkill({ ...activeSkill, triggerKws: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })}
                    className={cn(
                      "w-full h-10 rounded-xl text-sm",
                      isFormEditable ? "bg-card" : "bg-muted/50 text-foreground font-mono"
                    )}
                  />
                </div>
                <div className="flex-1 flex flex-col min-h-[300px]">
                  <label className="block text-sm font-medium text-muted-foreground mb-1.5">Body (Markdown Prompt)</label>
                  <div className={cn(
                    "flex-1 w-full border border-border rounded-lg overflow-hidden flex flex-col",
                    isFormEditable ? "focus-within:ring-2 focus-within:ring-primary/30 bg-card" : "border-transparent bg-transparent"
                  )}>
                    <CodeEditor
                      value={activeSkill.content}
                      language="markdown"
                      placeholder="Please enter markdown code."
                      onChange={(e) => setActiveSkill({ ...activeSkill, content: e.target.value })}
                      disabled={!isFormEditable}
                      padding={16}
                      style={{
                        fontSize: 13,
                        backgroundColor: 'transparent',
                        fontFamily: 'ui-monospace,SFMono-Regular,SF Mono,Consolas,Liberation Mono,Menlo,monospace',
                        flex: 1,
                        height: '100%',
                        minHeight: 300,
                      }}
                      data-color-mode="dark"
                      className={cn(
                        "text-foreground flex-1 overflow-y-auto",
                        !isFormEditable && "opacity-90 grayscale-[20%]"
                      )}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Sandbox Panel */}
            <div className="w-[400px] shrink-0 bg-muted flex flex-col">
              <SkillSandbox activeSkill={activeSkill} />
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center text-muted-foreground flex-col gap-3 bg-background">
            <Wrench className="size-8 opacity-60" />
            <p className="text-sm">Select a skill or create a new one to start editing.</p>
          </div>
        )}
      </div>

      {/* Unsaved Changes Dialog */}
      <ConfirmDialog
        open={pendingNavigation !== null}
        onOpenChange={open => { if (!open) setPendingNavigation(null); }}
        title="Unsaved Changes"
        description="You have unsaved changes in the current skill. If you leave now, these changes will be lost."
        cancelLabel="Continue Editing"
        confirmLabel="Discard Changes"
        onConfirm={handleDiscardAndNavigate}
      />

      {/* Dialog for deletion confirmation */}
      <ConfirmDialog
        open={isDeleteConfirmOpen}
        onOpenChange={setIsDeleteConfirmOpen}
        title={t('skill.confirm_delete_title', 'Delete Skill')}
        description={t('skill.confirm_delete_desc', 'Are you sure you want to delete this skill? This action cannot be undone.')}
        cancelLabel={t('common.cancel', 'Cancel')}
        confirmLabel={t('common.delete', 'Delete')}
        onConfirm={() => {
          if (activeSkill?.id) handleDelete(activeSkill.id);
          setIsDeleteConfirmOpen(false);
        }}
      />
      {/* AI Generate Dialog */}
      <Dialog open={isAIGenerateOpen} onOpenChange={setIsAIGenerateOpen}>
        <DialogContent className={CONFIRM_DIALOG_CONTENT}>
          <DialogHeader className="pr-8 text-left">
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="size-4 text-primary" />
              Generate with AI
            </DialogTitle>
            <DialogDescription className="leading-relaxed">
              Describe what you want this skill to do, and our AI will generate a structured prompt for you.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4">
            <Textarea
              value={aiInstruction}
              onChange={e => setAiInstruction(e.target.value)}
              placeholder="e.g. A code reviewer that checks for security vulnerabilities and performance bottlenecks..."
              className="border-border rounded-xl p-3 min-h-[120px]"
              disabled={isGenerating}
            />
          </div>
          <DialogFooter className={CONFIRM_DIALOG_FOOTER}>
            <button
              onClick={() => {
                setIsAIGenerateOpen(false);
                setAiInstruction('');
              }}
              disabled={isGenerating}
              className={CONFIRM_CANCEL}
            >
              Cancel
            </button>
            <Button
              type="button"
              onClick={handleAIGenerate}
              disabled={isGenerating || !aiInstruction.trim()}
              className="shadow-none"
            >
              {isGenerating ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Generating...
                </>
              ) : (
                'Generate'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
