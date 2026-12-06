// Generate disposable Harbor tasks from the actual built CLI and existing fixture definitions.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cases } from './agentEvalTask.mjs';
const root = resolve(process.argv[2] ?? '');
assert.ok(process.argv[2] && process.platform === 'linux' && process.versions.node.startsWith('24.'));
mkdirSync(root, {recursive:true});
const scriptDir = fileURLToPath(new URL('.', import.meta.url));
const stage = join(root, 'runtime');
mkdirSync(stage);
const exec = (cmd,args) => execFileSync(cmd,args,{stdio:'inherit'});
exec('node',[join(scriptDir,'packageCli.mjs'),join(stage,'cli.tar.gz')]);
for (const file of ['agentEvalTask.mjs','agentEvalExecution.mjs','agentEvalProvider.mjs','agentEvalTransport.mjs','agentEvalOffline.mjs','agentEvalHarbor.mjs','agentEvalHarborSecurity.mjs']) {
  copyFileSync(join(scriptDir,file),join(stage,file));
}
const base = 'node:24-bookworm-slim';
const imageId = JSON.parse(execFileSync('docker',['image','inspect',base],{encoding:'utf8'}))[0].Id;
assert.match(imageId,/^sha256:[a-f0-9]{64}$/);
const revision = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.match(revision,/^[a-f0-9]{40}$/);
const image = 'ocean-harbor-offline:' + revision;
writeFileSync(join(stage,'Dockerfile'), [
  'FROM '+base,
  'RUN mkdir -p /opt/ocean/apps/cli/scripts /app && chown node:node /app',
  'ADD cli.tar.gz /opt/ocean/apps/cli/',
  'COPY agentEvalTask.mjs agentEvalExecution.mjs agentEvalProvider.mjs agentEvalTransport.mjs agentEvalOffline.mjs agentEvalHarbor.mjs agentEvalHarborSecurity.mjs /opt/ocean/apps/cli/scripts/',
  'RUN chown -R root:root /opt/ocean && chmod -R a-w /opt/ocean',
  'WORKDIR /app',
].join('\n')+'\n');
exec('docker',['build','--network','none','-t',image,stage]);
const entrySha256 = (await import('node:crypto')).createHash('sha256').update(readFileSync(join(scriptDir,'../dist/index.js'))).digest('hex');
const tasks = join(root,'tasks');
mkdirSync(tasks);
for(const task of cases){
  const dir=join(tasks,task.id);
  mkdirSync(join(dir,'environment'),{recursive:true});
  mkdirSync(join(dir,'tests'));
  writeFileSync(join(dir,'instruction.md'),task.prompt+'\n');
  writeFileSync(join(dir,'environment','solution.cjs'),task.source);
  writeFileSync(join(dir,'environment','Dockerfile'), 'FROM '+image+'\nCOPY --chown=node:node solution.cjs /app/solution.cjs\nWORKDIR /app\n');
  // Harbor 0.28.0's transparent proxy can complete a local TCP handshake
  // even when upstream access is denied. Explicit service networking is
  // respected by Harbor; use the Docker namespace boundary for offline tasks.
  writeFileSync(join(dir,'environment','docker-compose.yaml'), 'services:\n  main:\n    network_mode: none\n');
  // Harbor validates the task test entry even when using a custom verifier. Never grade via this sentinel.
  writeFileSync(join(dir,'tests','test.sh'),'#!/bin/sh\nexit 2\n',{mode:0o755});
  writeFileSync(join(dir,'task.toml'), [
    'schema_version = "1.4"',
    'artifacts = [{source="/app/solution.cjs"}]',
    '[environment]', 'network_mode = "no-network"', 'cpus = 1', 'memory_mb = 1024',
    '[agent]', 'timeout_sec = 210', 'user = "node"', 'network_mode = "no-network"',
    '[verifier]', 'timeout_sec = 60', 'environment_mode = "separate"', 'network_mode = "no-network"',
    '[verifier.environment]', 'docker_image = "'+base+'"', 'network_mode = "no-network"', 'cpus = 1', 'memory_mb = 256',
  ].join('\n')+'\n');
}
writeFileSync(join(root,'input.json'),JSON.stringify({revision,image,imageId,entrySha256}));
