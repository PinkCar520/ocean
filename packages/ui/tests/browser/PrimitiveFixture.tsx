'use client'

import * as React from 'react'
import { Button, Input, Card, PopoverSurface, ConfirmDialog, Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../../src/index'
import * as SharedDialog from '../../src/components/ui/dialog'
import * as SharedMenu from '../../src/components/ui/dropdown-menu'
import { InteractionFixture } from './InteractionFixture'
import { SettingsModal } from '../../src/components/SettingsModal'
import { ResourceIsolationFixture } from './ResourceIsolationFixture'
import { ManagementFixture } from './ManagementFixture'
import { ProjectNavigationFixture } from './ProjectNavigationFixture'
import { DesignContractFixture } from './DesignContractFixture'
import { Toaster, globalToast } from '../../src/components/GlobalToast'
import { Status } from '../../src/components/ui/status'
import { HeaderIconButton } from '../../src/components/chat/HeaderIconButton'
import { UI_LAYER } from '../../src/components/ui/layers'
import { Tooltip, TooltipProvider, TooltipTrigger, TooltipContent } from '../../src/components/ui/tooltip'

import { ArtifactViewer } from '../../src/components/ArtifactViewer'

function ArtifactTransportFixture() {
  const [identity, setIdentity] = React.useState('alpha')
  const fetchArtifact = React.useMemo<typeof fetch>(() => async (input) => {
    if (input !== '/api/runs/fixture-run/artifacts/fixture-artifact') return new Response('', { status: 404 })
    return new Response(JSON.stringify({ identity }), { headers: { 'Content-Type': 'application/octet-stream' } })
  }, [identity])
  return (
    <section aria-label="Artifact transport fixture">
      <Button onClick={() => setIdentity('beta')}>Switch artifact identity</Button>
      <ArtifactViewer runId="fixture-run" artifactId="fixture-artifact" name="fixture.json" contentType="application/json" fetchArtifact={fetchArtifact} />
    </section>
  )
}

function PrimitiveControls() {
  const profile = 'canonical'
  const D = SharedDialog
  const M = SharedMenu
  const [selection, setSelection] = React.useState('none')
  const [selectedModel, setSelectedModel] = React.useState('flash')
  const [confirmOpen, setConfirmOpen] = React.useState(false)
  const [confirmed, setConfirmed] = React.useState(0)
  const [transientMenu, setTransientMenu] = React.useState(true)
  return (
    <section aria-label={profile} className="flex flex-col items-start gap-4 border rounded-lg p-4">
      <h2>{profile}</h2>
      <D.Dialog>
        <D.DialogTrigger asChild><Button>Open {profile} dialog</Button></D.DialogTrigger>
        <D.DialogContent>
          <D.DialogTitle>{profile} dialog</D.DialogTitle>
          <D.DialogDescription>Primitive profile fixture</D.DialogDescription>
          <Input aria-label={profile + ' dialog input'} defaultValue="initial" />
          <Select value={selectedModel} onValueChange={setSelectedModel}>
            <SelectTrigger aria-label="Fixture model"><SelectValue /></SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="flash">Flash</SelectItem>
              <SelectItem value="pro">Pro</SelectItem>
              <SelectItem value="disabled" disabled>Unavailable</SelectItem>
            </SelectContent>
          </Select>
          <M.DropdownMenu>
            <M.DropdownMenuTrigger asChild><Button variant="outline">Nested menu</Button></M.DropdownMenuTrigger>
            <M.DropdownMenuContent><M.DropdownMenuItem onSelect={() => setSelection('nested-selected')}>Nested choice</M.DropdownMenuItem></M.DropdownMenuContent>
          </M.DropdownMenu>
        </D.DialogContent>
      </D.Dialog>
      <M.DropdownMenu>
        <M.DropdownMenuTrigger asChild><Button variant="outline">Open {profile} menu</Button></M.DropdownMenuTrigger>
        <M.DropdownMenuContent>
          <M.DropdownMenuItem onSelect={() => setSelection('selected')}>
            <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" fill="currentColor" /></svg>
            Select item
          </M.DropdownMenuItem>
          <M.DropdownMenuItem disabled>Disabled item</M.DropdownMenuItem>
          <M.DropdownMenuItem onSelect={() => setConfirmOpen(true)}>Open deletion from menu</M.DropdownMenuItem>
        </M.DropdownMenuContent>
      </M.DropdownMenu>
      <output aria-label={profile + ' selection'}>{selection}</output>
      {transientMenu && <M.DropdownMenu><M.DropdownMenuTrigger asChild><Button>Transient menu</Button></M.DropdownMenuTrigger><M.DropdownMenuContent><M.DropdownMenuItem onSelect={() => setTransientMenu(false)}>Unmount menu</M.DropdownMenuItem></M.DropdownMenuContent></M.DropdownMenu>}
      <Card data-testid="canonical-card" className="p-4">Card surface</Card>
      <PopoverSurface data-testid="canonical-popover" className="relative p-4">Popover surface</PopoverSurface>
      <TooltipProvider delayDuration={0}>
        <Tooltip><TooltipTrigger asChild><Button>Detail tooltip</Button></TooltipTrigger><TooltipContent variant="detail" data-testid="detail-tooltip">Detail surface</TooltipContent></Tooltip>
      </TooltipProvider>
      <Button onClick={() => setConfirmOpen(true)}>Open confirmation</Button>
      <ConfirmDialog open={confirmOpen} onOpenChange={setConfirmOpen} title="Delete fixture" description="This removes the fixture item." cancelLabel="Cancel" confirmLabel="Delete" onConfirm={() => { setConfirmed(n => n + 1); setConfirmOpen(false); }} />
      <output aria-label="Confirmed deletions">{confirmed}</output>
    </section>
  )
}
export default function PrimitiveFixture() {
  const [clicks,setClicks] = React.useState(0)
  const [showInteractions,setShowInteractions] = React.useState(false)
  const [showResources,setShowResources] = React.useState(false)
  const [showManagement,setShowManagement] = React.useState(false)
  const [accountOpen, setAccountOpen] = React.useState(false)
  const [showProjectNavigation, setShowProjectNavigation] = React.useState(false)
  const [showDesignContracts, setShowDesignContracts] = React.useState(false)
  return (
    <main className="max-w-3xl mx-auto p-8 flex flex-col gap-6">
      <h1>Ocean primitive regression fixture</h1>
      <Toaster />
      <Status tone="success" data-testid="theme-status">Theme status</Status>
      <Button onClick={() => globalToast("Fixture global notification", "error")}>Emit global notification</Button>
      <nav aria-label="Fixture navigation" className={`fixed top-0 right-0 ${UI_LAYER.navigation}`}>
        <TooltipProvider delayDuration={0}>
          <Tooltip>
            <TooltipTrigger asChild>
              <HeaderIconButton aria-label="Header control">
                <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" fill="currentColor" /></svg>
              </HeaderIconButton>
            </TooltipTrigger>
            <TooltipContent>Header control tooltip</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </nav>
      <div className="flex gap-4 items-center">
        <Button onClick={() => setClicks(n => n+1)}>Increment</Button>
        <Button disabled onClick={() => setClicks(n => n+1)}>Disabled</Button>
        <Button asChild><a href="#anchor">Link</a></Button>
        <Input aria-label="Email" type="email" placeholder="Email" />
        <output aria-label="Clicks">{clicks}</output>
      </div>
      <Button onClick={() => setAccountOpen(true)}>Open account fixture</Button>
      <SettingsModal isOpen={accountOpen} onClose={() => setAccountOpen(false)} user={{ name: 'Fixture Account', preferences: { language: 'en' } }} />
      <PrimitiveControls />
      <ArtifactTransportFixture />
      <button type="button" onClick={()=>setShowInteractions(true)}>Test run interactions</button>
      {showInteractions && <InteractionFixture/>}
      <button type="button" onClick={()=>setShowResources(true)}>Test resource isolation</button>
      {showResources && <ResourceIsolationFixture/>}
      <Button onClick={() => setShowManagement(true)}>Test management controls</Button>
      {showManagement && <ManagementFixture />}
      <Button onClick={() => setShowDesignContracts(true)}>Test design contracts</Button>
      {showDesignContracts && <DesignContractFixture />}
      <Button onClick={() => setShowProjectNavigation(true)}>Test project navigation</Button>
      {showProjectNavigation && <ProjectNavigationFixture />}
    </main>
  )
}
