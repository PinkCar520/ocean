'use client'

import * as React from 'react'
import { Textarea, SegmentedControl, Toast, TooltipProvider, Button, Popover, PopoverTrigger, PopoverContent, PopoverClose } from '../../src/index'
import { ConversationHeader } from '../../src/components/chat/ConversationHeader'
import { ExploreExtensions } from '../../src/components/SkillLibrary'
import { ProjectCreateModal } from '../../src/components/ProjectCreateModal'

export function ManagementFixture() {
  const [appearance, setAppearance] = React.useState('system')
  const [notification, setNotification] = React.useState(true)
  const [projectOpen, setProjectOpen] = React.useState(false)
  const [createdProjectId, setCreatedProjectId] = React.useState('')
  return <section aria-label="Management fixture" className="space-y-4 border rounded-xl p-4">
    <Textarea aria-label="Fixture description" defaultValue="initial" />
    <SegmentedControl aria-label="Fixture appearance" value={appearance} onValueChange={setAppearance}
      options={[{ value: 'system', label: 'System' }, { value: 'disabled', label: 'Unavailable theme', disabled: true }, { value: 'dark', label: 'Dark' }]} />
    {notification && <Toast tone="success" onDismiss={() => setNotification(false)}>Fixture saved</Toast>}
    <Popover>
      <PopoverTrigger asChild><Button>Open management popover</Button></PopoverTrigger>
      <PopoverContent aria-label="Management popover">
        <Textarea aria-label="Popover description" />
        <PopoverClose asChild><Button variant="outline">Close management popover</Button></PopoverClose>
      </PopoverContent>
    </Popover>
    <TooltipProvider delayDuration={0}>
      <div className="flex items-center justify-between"><ConversationHeader sessionId="ui-fixture-share" shareLeafId="fixture-leaf" link={() => 'https://example.invalid/app/chat/ui-fixture-share'} /></div>
    </TooltipProvider>
    <ExploreExtensions resourceClient={{
      get: async () => ({ data: [], canWrite: true }),
      post: async () => ({}), put: async () => ({}), delete: async () => ({}),
    } as any} />
    <Button onClick={() => setProjectOpen(true)}>Create fixture project</Button>
    <ProjectCreateModal isOpen={projectOpen} onClose={() => setProjectOpen(false)} onCreated={project => setCreatedProjectId(project.id)} />
    <output aria-label="Created project ID">{createdProjectId}</output>
  </section>
}
