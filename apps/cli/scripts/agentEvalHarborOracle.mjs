// Host-only Oracle entry. Exit 0 = verified; 1 = functional rejection; 2 = infrastructure failure.
import { execFileSync } from 'node:child_process';
import { cases, describeEvalFailure } from './agentEvalCases.mjs';
import { verifyCandidate } from './agentEvalOracle.mjs';
const [id, candidate, imageId, ...rest] = process.argv.slice(2);
let stage = 'candidate_file';
try {
  const task = cases.find(x => x.id === id);
  if (!task || !candidate || rest.length || !/^sha256:[a-f0-9]{64}$/.test(imageId)) throw Error('Invalid verifier arguments');
  const imageInfo = JSON.parse(execFileSync('docker', ['image','inspect',imageId], {encoding:'utf8', timeout:10000}))[0];
  if (imageInfo.Id !== imageId) throw Error('Oracle image mismatch');
  await verifyCandidate({task, candidate, imageInfo, onStage: value => { stage = value; }});
  console.log(JSON.stringify({reward:1, code:'ORACLE_PASS'}));
} catch (error) {
  const failure = describeEvalFailure(stage, error);
  const rejected = failure.code === 'ORACLE_ASSERTION_FAILED';
  console.log(JSON.stringify({reward:0, code:failure.code}));
  process.exitCode = rejected ? 1 : 2;
}
