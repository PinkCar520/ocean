import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {determineScope} from './product-scope.mjs';

const commitId = /^[a-f0-9]{40}$/;

export function determineVerifiedScope(event, sha, head, git = execFileSync, before = undefined) {
 if (event !== 'pull_request') return determineScope(event, sha, before, git);
 if (!commitId.test(sha ?? '') || !commitId.test(head ?? '')) throw Error('Missing PR commit identity');
 const parents = git('git', ['show', '-s', '--format=%P', sha], {encoding:'utf8'}).trim().split(/\s+/);
 if (parents.length !== 2 || !commitId.test(parents[0]) || parents[1] !== head) {
  throw Error('PR checkout does not match event head and two-parent merge');
 }
 // The event base can lag main. Reuse the product scope rules against
 // the actual merge parent after checking the event head.
 return determineScope(event, sha, parents[0], git);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 const scope = determineVerifiedScope(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_SHA, process.env.PR_HEAD_SHA, undefined, process.env.PUSH_BEFORE_SHA);
 appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(scope).map(([key,value])=>key+'='+value+'\n').join(''));
 console.log(JSON.stringify(scope));
}
