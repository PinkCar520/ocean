import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collectTaskEvidence} from './task-recovery.mjs';

const sha='a'.repeat(40),old='b'.repeat(40),repo='example/ocean',root='repos/'+repo;
const association={number:8,head:{ref:'feat/a',sha},base:{ref:'main',sha:old}};
const linked={pull_requests:[association]};
function fixture({taskState='open',merged=false,prState='open',draft=false,head=sha,checks,runState='completed',runResult='success',runs,dependencies=[],body='Task: #7',rules=true,drift=false,retarget=false,integration=15368}={}){
 const issue={number:7,state:taskState,body:'## Acceptance\n- [ ] Independent acceptance'};
 const pr={number:8,state:prState,merged,draft,body,head:{repo:{full_name:repo},ref:'feat/a',sha},base:{repo:{full_name:repo},ref:'main',sha:old}};
 const good={...linked,id:1,name:'Required quality',head_sha:sha,app:{id:15368},status:'completed',conclusion:'success'};
 const calls=[];let prReads=0;
 const api=(path,options={})=>{
  calls.push({path,options});
  const key=path.replace(/[?&]per_page=100$/,'');
  switch(key){
   case root+'/issues/7':return structuredClone(issue);
   case root+'/pulls/8':return structuredClone(++prReads>1?(drift?{...pr,head:{...pr.head,sha:old}}:retarget?{...pr,base:{...pr.base,ref:'other'}}:pr):pr);
   case root+'/issues/7/dependencies/blocked_by':return [dependencies];
   case root+'/issues/7/comments':return [[]];
   case root+'/commits/'+sha+'/check-runs?filter=latest':return [{check_runs:checks??[good]}];
   case root+'/actions/runs?head_sha='+sha+'&event=pull_request':return [{workflow_runs:runs??[{...linked,id:100,workflow_id:1,run_number:1,run_attempt:1,head_sha:sha,status:runState,conclusion:runResult}]}];
   case root+'/pulls/8/reviews':return [[{commit_id:old,state:'APPROVED',user:{login:'reviewer'}}]];
   case root+'/rules/branches/main':return rules?[{type:'required_status_checks',parameters:{required_status_checks:[{context:'Required quality',integration_id:integration}]}}]:[];
   case root+'/git/ref/heads/feat/a':return {object:{sha:head}};
   default:throw Error('Unexpected request '+path);
  }
 };
 return {api,calls,good};
}
const recover=(f,extra={})=>collectTaskEvidence({repository:repo,task:7,pr:8,...extra},f.api);
test('reads same-repo issue, exact SHA, checks, workflow, dependency and review evidence without approval',()=>{
 const f=fixture(),r=recover(f);
 assert.equal(r.next,'REVIEW_AND_ACCEPTANCE_REQUIRED');
 assert.equal(r.pr.sha,sha);assert.equal(r.reviews[0].currentSha,false);
 assert.equal(r.task.uncheckedCriteria.length,1);assert.equal(r.readOnly,true);
 assert.ok(f.calls.some(c=>c.path.includes('/dependencies/blocked_by')&&c.options.pages));
});
test('stale expected SHA, branch movement, or PR drift stops recovery',()=>{
 assert.equal(recover(fixture(),{expectedSha:old}).next,'STALE_EVIDENCE_RELOAD');
 assert.equal(recover(fixture({head:old})).next,'STALE_EVIDENCE_RELOAD');
 assert.equal(recover(fixture({drift:true})).next,'STALE_EVIDENCE_RELOAD');
 assert.equal(recover(fixture({merged:true,prState:'closed'}),{expectedSha:old}).next,'STALE_EVIDENCE_RELOAD');
 assert.equal(recover(fixture({taskState:'closed',drift:true})).next,'STALE_EVIDENCE_RELOAD');
});
test('merged or closed task is reconciled rather than restarted or declared accepted',()=>{
 const f=fixture({merged:true,prState:'closed'});
 assert.equal(recover(f).next,'MERGED_VERIFY_REMAINING_ACCEPTANCE');
 assert.ok(!f.calls.some(c=>c.path.includes('/git/ref/')));
 assert.equal(recover(fixture({taskState:'closed'})).next,'TASK_CLOSED_RECONCILE');
 assert.equal(recover(fixture({prState:'closed'})).next,'PR_CLOSED_RECONCILE');
});
test('open or not-planned dependency blocks; completed native dependency permits review',()=>{
 for(const state of [{state:'open'},{state:'closed',state_reason:'not_planned'}]){
  assert.equal(recover(fixture({dependencies:[state]})).next,'BLOCKED_BY_DEPENDENCY');
 }
 assert.equal(recover(fixture({dependencies:[{state:'closed',state_reason:'completed'}]})).next,'REVIEW_AND_ACCEPTANCE_REQUIRED');
});
test('failure, cancellation, stale and missing required check evidence cannot be promoted',()=>{
 const {good}=fixture();
 for(const conclusion of ['failure','cancelled','timed_out']){
  assert.equal(recover(fixture({checks:[{...good,conclusion}]})).next,'FIX_FAILED_CHECKS');
 }
 for(const checks of [[],[{...good,head_sha:old}],[{...good,app:{id:1}}],[{...good,conclusion:'skipped'}]]){
  assert.equal(recover(fixture({checks})).next,'MISSING_VERIFIED_CHECK_EVIDENCE');
 }
 assert.equal(recover(fixture({rules:false})).next,'MISSING_VERIFIED_CHECK_EVIDENCE');
 assert.equal(recover(fixture({checks:[{...good,status:'in_progress',conclusion:null}]})).next,'CHECKS_IN_PROGRESS');
 assert.equal(recover(fixture({runState:'in_progress',runResult:null})).next,'CHECKS_IN_PROGRESS');
 assert.equal(recover(fixture({runResult:'failure'})).next,'FIX_OR_RECONCILE_WORKFLOW');
 assert.equal(recover(fixture({draft:true})).next,'DRAFT_REQUIRES_REVIEW');
});
test('invalid or duplicate task linkage and unreadable evidence fail closed',()=>{
 for(const body of ['','Task: #9','Task: #7\nTask: #7']){
  assert.throws(()=>recover(fixture({body})),/does not reference/);
 }
 const f=fixture();
 assert.throws(()=>collectTaskEvidence({repository:repo,task:7,pr:8},(path,options)=>{
  if(path.includes('blocked_by'))throw Error('denied');
  return f.api(path,options);
 }),/denied/);
});

test('latest same-SHA workflow validation supersedes historical metadata rejection, not other workflows',()=>{
 const run=(id,workflow_id,run_number,run_attempt,conclusion,status='completed')=>({...linked,id,workflow_id,run_number,run_attempt,head_sha:sha,status,conclusion});
 const failed=run(100,1,1,1,'failure'),passed=run(101,1,2,1,'success'),quality=run(102,2,1,1,'success');
 const result=recover(fixture({runs:[passed,quality,failed]}));
 assert.equal(result.next,'REVIEW_AND_ACCEPTANCE_REQUIRED');
 assert.equal(result.supersededWorkflowRuns,1);
 assert.equal(result.workflows.length,2);
 assert.equal(recover(fixture({runs:[failed,passed,run(103,1,3,1,'failure'),quality]})).next,'FIX_OR_RECONCILE_WORKFLOW');
 assert.equal(recover(fixture({runs:[passed,run(103,1,3,1,null,'in_progress'),quality]})).next,'CHECKS_IN_PROGRESS');
 assert.equal(recover(fixture({runs:[failed,run(100,1,1,2,'success'),quality]})).next,'REVIEW_AND_ACCEPTANCE_REQUIRED');
 assert.equal(recover(fixture({runs:[passed,run(104,2,2,1,'failure')]})).next,'FIX_OR_RECONCILE_WORKFLOW');
 assert.throws(()=>recover(fixture({runs:[{...passed,workflow_id:null}]})),/Missing workflow run identity/);
 assert.throws(()=>recover(fixture({runs:[passed,{...passed,id:999}]})),/Ambiguous workflow run identity/);
});

test('same SHA from another PR, different base, or missing association is not accepted',()=>{
 const run={...linked,id:100,workflow_id:1,run_number:1,run_attempt:1,head_sha:sha,status:'completed',conclusion:'success'};
 const failed={...run,conclusion:'failure'};
 for(const wrong of [{...association,number:99},{...association,base:{ref:'other',sha:old}},{...association,base:{ref:'main',sha:'c'.repeat(40)}}]){
  const foreign={...run,id:101,run_number:2,pull_requests:[wrong]};
  assert.equal(recover(fixture({runs:[foreign]})).next,'MISSING_VERIFIED_CHECK_EVIDENCE');
  assert.equal(recover(fixture({runs:[failed,foreign]})).next,'FIX_OR_RECONCILE_WORKFLOW');
  const {good}=fixture();
  assert.equal(recover(fixture({checks:[{...good,pull_requests:[wrong]}]})).next,'MISSING_VERIFIED_CHECK_EVIDENCE');
 }
 assert.equal(recover(fixture({runs:[{...run,pull_requests:[]}]})).next,'MISSING_VERIFIED_CHECK_EVIDENCE');
 assert.equal(recover(fixture({checks:[{...fixture().good,pull_requests:[]}]})).next,'MISSING_VERIFIED_CHECK_EVIDENCE');
});
test('retargeting with unchanged head and base SHA invalidates evidence',()=>{
 assert.equal(recover(fixture({retarget:true})).next,'STALE_EVIDENCE_RELOAD');
});
test('optional integration pin accepts matching success but enforces configured app identity',()=>{
 const {good}=fixture();
 assert.equal(recover(fixture({integration:null})).next,'REVIEW_AND_ACCEPTANCE_REQUIRED');
 assert.equal(recover(fixture({integration:null,checks:[{...good,app:{id:1}}]})).next,'REVIEW_AND_ACCEPTANCE_REQUIRED');
 assert.equal(recover(fixture({integration:1})).next,'MISSING_VERIFIED_CHECK_EVIDENCE');
});
