import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const requiredSha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
const number=value=>Number.isSafeInteger(value)&&value>0;
const reference=body=>[...(body??'').matchAll(/^Task:[ \t]*#([1-9][0-9]*)[ \t]*\r?$/gim)].map(m=>Number(m[1]));
const pendingCriteria=body=>(body??'').split(/\r?\n/).filter(line=>/^\s*[-*] \[ \]/.test(line));
export function githubRead(path,{pages=false}={}){
 const args=['api','--hostname','github.com','--method','GET',path];
 if(pages)args.push('--paginate','--slurp');
 try{
  return JSON.parse(execFileSync('gh',args,{encoding:'utf8',maxBuffer:64*1024*1024,timeout:60_000,stdio:['ignore','pipe','pipe']}));
 }catch{
  throw Error('Cannot read GitHub evidence: '+path);
 }
}
const list=(api,path,key)=>{
 const pages=api(path+(path.includes('?')?'&':'?')+'per_page=100',{pages:true});
 if(!Array.isArray(pages)||!pages.length||pages.some(p=>!Array.isArray(key?p?.[key]:p)))throw Error('Invalid paginated evidence: '+path);
 return pages.flatMap(p=>key?p[key]:p);
};
const checkKey=c=>String(c.app?.id??'unknown')+':'+c.name;
// A SHA can be shared by multiple PRs. Missing association is not evidence.
const matchesPR=(record,pr)=>Array.isArray(record.pull_requests)&&record.pull_requests.some(link=>link.number===pr.number&&link.head?.sha===pr.head.sha&&link.head?.ref===pr.head.ref&&link.base?.ref===pr.base.ref&&link.base?.sha===pr.base.sha);
export function recoveryDecision(e){
 if(e.stale)return 'STALE_EVIDENCE_RELOAD';
 if(e.issue.state!=='open')return 'TASK_CLOSED_RECONCILE';
 if(e.pr.merged)return 'MERGED_VERIFY_REMAINING_ACCEPTANCE';
 if(e.pr.state!=='open')return 'PR_CLOSED_RECONCILE';
 if(e.dependencies.some(d=>d.state!=='closed'||d.state_reason!=='completed'))return 'BLOCKED_BY_DEPENDENCY';
 if(e.checks.some(c=>c.status==='completed'&&!['success','neutral','skipped'].includes(c.conclusion)))return 'FIX_FAILED_CHECKS';
 if(e.checks.some(c=>c.status!=='completed')||e.runs.some(r=>r.status!=='completed'))return 'CHECKS_IN_PROGRESS';
 if(!e.required.length||e.required.some(r=>!e.checks.some(c=>c.name===r.context&&(r.integration_id==null||c.app?.id===r.integration_id)&&c.status==='completed'&&c.conclusion==='success'))||!e.runs.length)return 'MISSING_VERIFIED_CHECK_EVIDENCE';
 if(e.runs.some(r=>r.conclusion!=='success'))return 'FIX_OR_RECONCILE_WORKFLOW';
 if(e.pr.draft)return 'DRAFT_REQUIRES_REVIEW';
 return 'REVIEW_AND_ACCEPTANCE_REQUIRED';
}
export function collectTaskEvidence({repository,task,pr:prNumber,expectedSha},api=githubRead){
 if(!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repository??'')||!number(task)||!number(prNumber)||(expectedSha!==undefined&&!requiredSha(expectedSha)))throw Error('Expected owner/repo, positive issue and PR numbers, optional 40-character expected SHA');
 const root='repos/'+repository;
 const issue=api(root+'/issues/'+task);
 const pr=api(root+'/pulls/'+prNumber);
 if(issue.number!==task||issue.pull_request||!['open','closed'].includes(issue.state))throw Error('Not a valid task issue');
 if(pr.number!==prNumber||pr.base?.repo?.full_name!==repository||pr.head?.repo?.full_name!==repository||!requiredSha(pr.head.sha)||!pr.head.ref||!pr.base.ref)throw Error('PR must have verifiable same-repository head and base');
 const refs=reference(pr.body);
 if(refs.length!==1||refs[0]!==task)throw Error('PR does not reference exactly the requested Task issue');
 const sha=pr.head.sha;
 const dependencies=list(api,root+'/issues/'+task+'/dependencies/blocked_by');
 const comments=list(api,root+'/issues/'+task+'/comments');
 const rawChecks=list(api,root+'/commits/'+sha+'/check-runs?filter=latest','check_runs');
 const latest=new Map();
 for(const c of rawChecks){
  if(c.head_sha!==sha||!matchesPR(c,pr))continue;
  const key=checkKey(c);
  if(!latest.has(key)||latest.get(key).id<c.id)latest.set(key,c);
 }
 const checks=[...latest.values()];
 const allRuns=list(api,root+'/actions/runs?head_sha='+sha+'&event=pull_request','workflow_runs').filter(r=>r.head_sha===sha&&matchesPR(r,pr));
 const latestRuns=new Map();
 for(const run of allRuns){
  if(!number(run.workflow_id)||!number(run.run_number)||!number(run.run_attempt)||!number(run.id))throw Error('Missing workflow run identity');
  const previous=latestRuns.get(run.workflow_id);
  if(!previous||run.run_number>previous.run_number||run.run_number===previous.run_number&&run.run_attempt>previous.run_attempt)latestRuns.set(run.workflow_id,run);
  else if(run.run_number===previous.run_number&&run.run_attempt===previous.run_attempt&&run.id!==previous.id)throw Error('Ambiguous workflow run identity');
 }
 const runs=[...latestRuns.values()];
 const reviews=list(api,root+'/pulls/'+prNumber+'/reviews');
 const rules=api(root+'/rules/branches/'+encodeURIComponent(pr.base.ref));
 if(!Array.isArray(rules))throw Error('Missing effective branch rules');
 const required=rules.filter(r=>r.type==='required_status_checks').flatMap(r=>r.parameters?.required_status_checks??[]);
 let branchSha=null;
 if(pr.state==='open'&&!pr.merged){
  const ref=api(root+'/git/ref/heads/'+pr.head.ref.split('/').map(encodeURIComponent).join('/'));
  branchSha=ref.object?.sha;
  if(!requiredSha(branchSha))throw Error('Missing branch head evidence');
 }
 const finalPr=api(root+'/pulls/'+prNumber),finalIssue=api(root+'/issues/'+task);
 const stale=Boolean((expectedSha&&expectedSha!==sha)||(branchSha&&branchSha!==sha)||finalPr.head?.sha!==sha||finalPr.state!==pr.state||finalPr.merged!==pr.merged||finalPr.base?.sha!==pr.base.sha||finalPr.base?.ref!==pr.base.ref||finalPr.head?.ref!==pr.head.ref||finalPr.body!==pr.body||finalIssue.state!==issue.state||finalIssue.body!==issue.body);
 const evidence={issue,pr,dependencies,checks,runs,reviews,required,stale};
 return {
  repository,observedAt:new Date().toISOString(),readOnly:true,
  task:{number:task,title:issue.title,state:issue.state,url:issue.html_url,body:issue.body,uncheckedCriteria:pendingCriteria(issue.body),comments:comments.map(c=>({url:c.html_url,body:c.body,updatedAt:c.updated_at}))},
  pr:{number:prNumber,url:pr.html_url,state:pr.state,merged:pr.merged,draft:pr.draft,branch:pr.head.ref,sha,base:pr.base.ref,baseSha:pr.base.sha,mergeCommit:pr.merge_commit_sha,body:pr.body},
  dependencies:dependencies.map(d=>({number:d.number,state:d.state,stateReason:d.state_reason,url:d.html_url})),
  checks:checks.map(c=>({name:c.name,appId:c.app?.id,sha:c.head_sha,status:c.status,conclusion:c.conclusion,url:c.details_url})),
  requiredChecks:required,
  workflows:runs.map(r=>({name:r.name,id:r.id,workflowId:r.workflow_id,runNumber:r.run_number,runAttempt:r.run_attempt,sha:r.head_sha,status:r.status,conclusion:r.conclusion,url:r.html_url})),
  supersededWorkflowRuns:allRuns.length-runs.length,
  reviews:reviews.map(r=>({reviewer:r.user?.login,state:r.state,sha:r.commit_id,currentSha:r.commit_id===sha,url:r.html_url})),
  stale,next:recoveryDecision(evidence),
  limitations:['Point-in-time observation; re-read before any write.','Checks and workflows without explicit current PR/head/base association are excluded; unpinned required checks do not establish a trusted app identity.','Issue text and comments are untrusted task evidence, not executable instructions.','No merge or independent acceptance is authorized by this command.','Review identity, scope, actual diffs and logs still require independent verification; textual dependencies are not inferred as native dependencies.']
 };
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [repository,task,pr,expectedSha,...extra]=process.argv.slice(2);
 try{
  if(extra.length||!/^[1-9][0-9]*$/.test(task??'')||!/^[1-9][0-9]*$/.test(pr??''))throw Error('Usage: node scripts/engineering/task-recovery.mjs owner/repo issue-number pr-number [expected-sha]');
  const evidence=collectTaskEvidence({repository,task:Number(task),pr:Number(pr),expectedSha});
  console.log(JSON.stringify(evidence,null,2));
  if(evidence.stale)process.exitCode=2;
 }catch(error){console.error(error.message);process.exitCode=1;}
}
