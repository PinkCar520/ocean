// Trusted host only: never copy this module or taskProbes into the Agent image.
import { execFile } from 'node:child_process';
import { mkdtemp, open, rm, writeFile, chmod } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { taskProbes, verifyProbeResults } from './agentEvalCases.mjs';
const exec = promisify(execFile);
const cleanEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' };
export async function verifyCandidate({ task, candidate, imageInfo, onStage, onSnapshot = () => {} }) {
  const probeDir = await mkdtemp(join(tmpdir(), 'ocean-oracle-'));
  let name;
  try {
    await chmod(probeDir, 0o755);
    onStage('candidate_file');
    const fd = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let bytes;
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 65536) throw Error('Invalid candidate file');
      const buffer = Buffer.alloc(65537);
      const {bytesRead} = await fd.read(buffer, 0, buffer.length, 0);
      const after = await fd.stat();
      if (bytesRead !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw Error('Candidate changed');
      bytes = buffer.subarray(0, bytesRead);
    } finally { await fd.close(); }
    onStage('candidate_change');
    if (bytes.toString('utf8') === task.source) throw Error('No valid source change');
    onStage('oracle_snapshot');
    onSnapshot(createHash('sha256').update(bytes).digest('hex'));
    // Snapshot only the validated regular file into a fresh read-only mount;
    // expected outputs never enter the candidate container or workspace.
    const probes = taskProbes(task.id);
    await writeFile(join(probeDir, 'solution.cjs'), bytes, { mode: 0o644 });
    await writeFile(join(probeDir, 'inputs.json'), JSON.stringify(probes.map(p => p.input)), { mode: 0o644 });
    await writeFile(join(probeDir, 'invoke.cjs'), [
      "const inputs = require('./inputs.json');",
      "const f = require('./solution.cjs');",
      "const actual = inputs.map(input => ({ value: f(...input), after: input }));",
      "process.stdout.write(JSON.stringify(actual));",
    ].join('\n'), { mode: 0o644 });
    name = 'ocean-eval-' + randomUUID();
    onStage('oracle_process');
    const check = await exec('docker', ['run', '--rm', '--name', name, '--network', 'none', '--read-only',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '128m', '--cpus', '1',
      '--user', '65534:65534', '--mount', 'type=bind,source=' + probeDir + ',target=/probe,readonly', imageInfo.Id,
      'node', '/probe/invoke.cjs'], { env: cleanEnv, timeout: 15000, maxBuffer: 65536 });
    onStage('oracle_output');
    const actual = JSON.parse(check.stdout);
    onStage('oracle_verification');
    verifyProbeResults(probes, actual);

  } finally {
    try {
      if (name) {
        await exec('docker', ['rm', '-f', name], { env: cleanEnv, timeout: 10000 }).catch(() => {});
        const remaining = await exec('docker', ['ps','-aq','--filter','name=^/' + name + '$'], { env: cleanEnv, timeout: 10000 });
        if (remaining.stdout.trim()) throw Error('Oracle cleanup incomplete');
      }
    } catch (error) {
      onStage('oracle_cleanup');
      throw error;
    } finally {
      try { await rm(probeDir, { recursive: true, force: true }); }
      catch (error) { onStage('oracle_cleanup'); throw error; }
    }
  }
}
