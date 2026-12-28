'use client'
import * as React from 'react'
import { ApprovalCenter } from '../../src/components/ApprovalCenter'
import { AllChatsManager } from '../../src/components/AllChatsManager'
import { Status } from '../../src/components/ui/status'
import { Button } from '../../src/components/ui/button'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuPortal, DropdownMenuSubContent, DropdownMenuItem } from '../../src/components/ui/dropdown-menu'
import type { ConversationSummary } from '../../src/lib/useConversations'
import { BranchSelector } from '../../src/components/chat/BranchSelector'
import en from '../../src/locales/en.json'

const t = (key: string) => {
  const value = key.split('.').reduce<unknown>(
    (node, part) => (node as Record<string, unknown>)?.[part], en)
  return typeof value === 'string' ? value : key
}

// Real BranchSelector so the browser spec can hover the Branch
// row and assert the branch submenu expands beside "Where to
// work" instead of replacing it.
function BranchSelectorFixture() {
  const [branch, setBranch] = React.useState('main')
  const [worktree, setWorktree] = React.useState(false)
  return (
    <div role="group" aria-label="Branch selector fixture">
      <BranchSelector
        control={{
          label: branch,
          branches: ['main', 'feat/hover-submenu', 'fix/easy-batch'],
          selectedBranch: branch,
          worktreeEnabled: worktree,
          onSelectBranch: setBranch,
          onWorktreeChange: setWorktree,
        }}
        t={t} />
      <output aria-label="Branch selection">{branch}</output>
      <output aria-label="Worktree selection">{String(worktree)}</output>
    </div>
  )
}

const conversations: ConversationSummary[] = [{
  id: 'fixture-history', title: 'Fixture conversation', channel: 'chat', status: 'active',
  messageCount: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
}]

export function DesignContractFixture() {
  const [mode, setMode] = React.useState('manual')
  const [selected, setSelected] = React.useState('')
  return <section aria-label="Design contract fixture" className="space-y-4">
    <div role="group" aria-label="Permission mode fixture" className="max-w-sm rounded-2xl border bg-card p-4">
      <ApprovalCenter mode={mode} onSelectMode={setMode} />
    </div>
    <Status tone="danger" data-testid="design-danger">Danger state</Status>
    <div role="group" aria-label="History fixture">
      <AllChatsManager conversations={conversations} onLoadConversation={() => {}} onDeleteConversations={() => {}} />
    </div>
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button>Open submenu fixture</Button></DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Fixture submenu</DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent data-testid="fixture-submenu">
              <DropdownMenuItem onSelect={() => setSelected('selected')}>Select fixture submenu</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
    <output aria-label="Submenu selection">{selected}</output>
    <BranchSelectorFixture />
  </section>
}
