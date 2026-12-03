'use client'
import * as React from 'react'
import { ApprovalCenter } from '../../src/components/ApprovalCenter'
import { AllChatsManager } from '../../src/components/AllChatsManager'
import { Status } from '../../src/components/ui/status'
import { Button } from '../../src/components/ui/button'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuPortal, DropdownMenuSubContent, DropdownMenuItem } from '../../src/components/ui/dropdown-menu'
import type { ConversationSummary } from '../../src/lib/useConversations'

const conversations: ConversationSummary[] = [{
  id: 'fixture-history', title: 'Fixture conversation', channel: 'chat', status: 'active',
  messageCount: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
}]

export function DesignContractFixture() {
  const [mode, setMode] = React.useState('default')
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
  </section>
}
