// Trusted host only: never copy this module or taskProbes into the Agent image.
import { execFile } from 'node:child_process';
import { open, writeFile, chmod } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { taskProbes, verifyProbeResults } from './agentEvalCases.mjs';
const exec = promisify(execFile);
const cleanEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' };
export async function verifyCandidate({ task, candidate, imageInfo, name, probeDir, hold = false, onStage, onSnapshot = () => {} }) {
  // The trusted Python supervisor owns the name and directory, including on cancellation.
  if (!/^ocean-eval-[a-f0-9]{32}$/.test(name) || typeof probeDir !== 'string' || typeof hold !== 'boolean') throw Error('Invalid Oracle ownership');
  {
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
    onStage('oracle_candidate_unchanged');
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
      "let actual;",
      "try { const f = require('./solution.cjs'); actual = inputs.map(input => ({ value: f(...input), after: input })); } catch { actual = {candidateFailed:true}; }",
      "process.stdout.write(JSON.stringify(actual));",
      ...(hold ? ["setInterval(() => {}, 1000);"] : []),
    ].join('\n'), { mode: 0o644 });
    onStage('oracle_process');
    const check = await exec('docker', ['run', '--rm', '--name', name, '--network', 'none', '--read-only',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '64', '--memory', '128m', '--cpus', '1',
      '--user', '65534:65534', '--mount', 'type=bind,source=' + probeDir + ',target=/probe,readonly', imageInfo.Id,
      'node', '/probe/invoke.cjs'], { env: cleanEnv, timeout: 15000, maxBuffer: 65536 });
    onStage('oracle_output');
    const actual = JSON.parse(check.stdout);
    if (actual && !Array.isArray(actual) && actual.candidateFailed === true && Object.keys(actual).length === 1) {
      onStage('oracle_candidate_runtime');
      throw Error('Candidate execution rejected');
    }
    onStage('oracle_verification');
    verifyProbeResults(probes, actual);

  }
}
