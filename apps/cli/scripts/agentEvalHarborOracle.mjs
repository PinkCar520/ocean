// Host-only Oracle entry. Exit 0 = verified; 1 = functional rejection; 2 = infrastructure failure.
import { execFileSync } from 'node:child_process';
import { cases, describeEvalFailure } from './agentEvalCases.mjs';
import { verifyCandidate } from './agentEvalOracle.mjs';
const [id, candidate, imageId, name, probeDir, ...rest] = process.argv.slice(2);
let stage = 'candidate_file';
try {
  const task = cases.find(x => x.id === id);
  if (!task || !candidate || !/^ocean-eval-[a-f0-9]{32}$/.test(name) || !probeDir || (rest.length && !(rest.length === 1 && rest[0] === '--hold-oracle')) || !/^sha256:[a-f0-9]{64}$/.test(imageId)) throw Error('Invalid verifier arguments');
  const imageInfo = JSON.parse(execFileSync('docker', ['image','inspect',imageId], {encoding:'utf8', timeout:10000}))[0];
  if (imageInfo.Id !== imageId) throw Error('Oracle image mismatch');
  await verifyCandidate({task, candidate, imageInfo, name, probeDir, hold: rest.length === 1, onStage: value => { stage = value; }});
  console.log(JSON.stringify({reward:1, code:'ORACLE_PASS'}));
} catch (error) {
  const failure = describeEvalFailure(stage, error);
  const rejected = ['ORACLE_ASSERTION_FAILED','ORACLE_CANDIDATE_UNCHANGED','ORACLE_CANDIDATE_RUNTIME_FAILED'].includes(failure.code);
  console.log(JSON.stringify({reward:0, code:failure.code}));
  process.exitCode = rejected ? 1 : 2;
}
