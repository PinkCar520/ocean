'use client'

import * as React from 'react'
import { Button, Input } from '../../src/index'
import * as LegacyDialog from '../../src/components/dialog'
import * as SharedDialog from '../../src/components/ui/dialog'
import * as LegacyMenu from '../../src/components/dropdown-menu'
import * as SharedMenu from '../../src/components/ui/dropdown-menu'
import { InteractionFixture } from './InteractionFixture'
import { ResourceIsolationFixture } from './ResourceIsolationFixture'
import { HeaderIconButton } from '../../src/components/chat/HeaderIconButton'
import { UI_LAYER } from '../../src/components/ui/layers'
import { Tooltip, TooltipProvider, TooltipTrigger, TooltipContent } from '../../src/components/ui/tooltip'

function Profile({ profile }: { profile: 'legacy' | 'shared' }) {
  const D = profile === 'legacy' ? LegacyDialog : SharedDialog
  const M = profile === 'legacy' ? LegacyMenu : SharedMenu
  const [selection, setSelection] = React.useState('none')
  return (
    <section aria-label={profile} className="flex flex-col items-start gap-4 border rounded-lg p-4">
      <h2>{profile}</h2>
      <D.Dialog>
        <D.DialogTrigger asChild><Button>Open {profile} dialog</Button></D.DialogTrigger>
        <D.DialogContent>
          <D.DialogTitle>{profile} dialog</D.DialogTitle>
          <D.DialogDescription>Primitive profile fixture</D.DialogDescription>
          <Input aria-label={profile + ' dialog input'} defaultValue="initial" />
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
        </M.DropdownMenuContent>
      </M.DropdownMenu>
      <output aria-label={profile + ' selection'}>{selection}</output>
    </section>
  )
}
export default function PrimitiveFixture() {
  const [clicks,setClicks] = React.useState(0)
  const [showInteractions,setShowInteractions] = React.useState(false)
  const [showResources,setShowResources] = React.useState(false)
  return (
    <main className="max-w-3xl mx-auto p-8 flex flex-col gap-6">
      <h1>Ocean primitive regression fixture</h1>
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
      <Profile profile="legacy" />
      <Profile profile="shared" />
      <button type="button" onClick={()=>setShowInteractions(true)}>Test run interactions</button>
      {showInteractions && <InteractionFixture/>}
      <button type="button" onClick={()=>setShowResources(true)}>Test resource isolation</button>
      {showResources && <ResourceIsolationFixture/>}
    </main>
  )
}
