import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {collectTaskEvidence} from './task-recovery.mjs';

const event=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
const pr=event.pull_request;
assert.ok(pr && pr.head.repo.full_name===process.env.GITHUB_REPOSITORY);
const changed=execFileSync('git',['diff','--name-only','--no-renames','-z','HEAD^1','HEAD','--'],{encoding:'utf8',maxBuffer:64*1024*1024}).split('\0');
if(!changed.some(path=>/^scripts\/engineering\/task-recovery(?:[.-]|$)/.test(path))){
 console.log('Task recovery implementation unchanged; live smoke not applicable.');
}else{
 const refs=[...(pr.body??'').matchAll(/^Task:[ \t]*#([1-9][0-9]*)[ \t]*\r?$/gim)];
 assert.equal(refs.length,1,'Recovery implementation PR must link exactly one Task issue');
 const task=Number(refs[0][1]);
 const evidence=collectTaskEvidence({repository:process.env.GITHUB_REPOSITORY,task,pr:pr.number,expectedSha:pr.head.sha});
 assert.equal(evidence.stale,false,'PR evidence changed during live collection');
 assert.equal(evidence.pr.sha,pr.head.sha);
 assert.equal(evidence.task.number,task);
 assert.equal(evidence.readOnly,true);
 assert.ok(Array.isArray(evidence.requiredChecks),'Expected effective branch rules response');
 // A stacked feature branch may have no required checks; never infer main's policy.
 if(pr.base.ref==='main')assert.ok(evidence.requiredChecks.length,'Expected main required checks');
 assert.ok(evidence.workflows.length,'Expected current SHA pull request workflow');
 assert.ok(evidence.checks.length,'Expected current SHA check runs');
 console.log(JSON.stringify({task,pr:pr.number,sha:evidence.pr.sha,requiredChecks:evidence.requiredChecks.length,checks:evidence.checks.length,workflows:evidence.workflows.length,reviews:evidence.reviews.length,dependencies:evidence.dependencies.length,next:evidence.next,readOnly:true}));
}
