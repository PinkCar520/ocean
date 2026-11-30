'use client';

import * as React from 'react';
import { RunInteractionPanel } from '../../src/components/chat/RunInteractionPanel';
import { useRunInteractions } from '../../src/lib/useRunInteractions';
import type { InteractionApi, RunInteraction } from '../../src/lib/run-interaction';

const approval: RunInteraction = {kind:'approval',data:{id:'approve-id',runId:'approval-run',toolName:'fixture-tool',args:{value:42}}};
const inquiry: RunInteraction = {kind:'inquiry',data:{runId:'inquiry-run',toolCallId:'question-id',description:'Choose an option',inquiries:[{id:'choice',question:'choice',header:'Choose color',type:'single_select',options:['Blue','Green']}]}};
const parts: unknown[] = [];
const t = (key: string) => key;

export function InteractionFixture() {
  const [session,setSession] = React.useState('approval');
  const [requests,setRequests] = React.useState<string[]>([]);
  const [finished,setFinished] = React.useState<string[]>([]);
  const resolved = React.useRef(new Set<string>());
  const firstApproval = React.useRef(true);
  const client = React.useMemo<InteractionApi>(()=>({
    async get<T>(path: string): Promise<T> {
      if (path.includes('/pending-interaction')) {
        const kind=path.includes('/approval/')?'approval':'inquiry';
        return {interaction:resolved.current.has(kind)?null:kind==='approval'?approval:inquiry} as T;
      }
      if (path.endsWith('/status')) return {status:'succeeded'} as T;
      throw Error('Unexpected fixture GET '+path);
    },
    async post<T>(path: string,body?: unknown): Promise<T> {
      setRequests(previous=>[...previous,JSON.stringify({path,body})]);
      if (path.includes('/approvals/')) {
        if (firstApproval.current) {firstApproval.current=false;throw Error('fixture retry');}
        resolved.current.add('approval');
      } else if (path.includes('/inquiries/')) {
        resolved.current.add('inquiry');
      } else throw Error('Unexpected fixture POST '+path);
      return {} as T;
    },
  }),[]);
  const onStreamFinished=React.useCallback(async (id:string)=>{setFinished(previous=>[...previous,id]);},[]);
  const interaction=useRunInteractions({sessionId:session,leafId:null,token:'fixture',isLoading:false,data:parts,client,onStreamFinished});
  return <div>
    <h2>Run interaction regression</h2>
    <button type="button" onClick={()=>setSession('inquiry')}>Switch to inquiry session</button>
    <RunInteractionPanel interaction={interaction} t={t}/>
    <output aria-label="Interaction requests">{JSON.stringify(requests.map(value=>JSON.parse(value)))}</output>
    <output aria-label="Recovered sessions">{finished.join(',')}</output>
  </div>;
}
