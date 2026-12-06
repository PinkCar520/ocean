// Trusted host only: never copy this module or taskProbes into the Agent image.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, lstat, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { taskProbes, verifyProbeResults } from './agentEvalCases.mjs';
const exec = promisify(execFile);
const cleanEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' };
export async function verifyCandidate({ task, candidate, imageInfo, onStage }) {
  const probeDir = await mkdtemp(join(tmpdir(), 'ocean-oracle-'));
  let name;
  try {
    await import('node:fs/promises').then(fs => fs.chmod(probeDir, 0o755));
    onStage('candidate_file');
    const stat = await lstat(candidate);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536) throw Error('Invalid candidate file');
    onStage('candidate_change');
    if (await readFile(candidate, 'utf8') === task.source) throw Error('No valid source change');
    onStage('oracle_snapshot');
    // Snapshot only the validated regular file into a fresh read-only mount;
    // expected outputs never enter the candidate container or workspace.
    const probes = taskProbes(task.id);
    await writeFile(join(probeDir, 'solution.cjs'), await readFile(candidate), { mode: 0o644 });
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
    if (name) await exec('docker', ['rm', '-f', name], { env: cleanEnv, timeout: 10000 }).catch(() => {});
    await rm(probeDir, { recursive: true, force: true });
  }
}
