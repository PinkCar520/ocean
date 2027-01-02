import type { Command } from 'commander';
import { discoverSkills } from '../skills/loader.js';

/** Local skills, same口径 as Explore local skills (docs/specs/library-and-explore.md). */
export function registerSkillCommands(program: Command): void {
  const skills = program.command('skills').description('Manage locally discovered Ocean skills');
  skills.command('list')
    .option('-w, --workspace <path>', 'Workspace directory', process.cwd())
    .action((options: { workspace: string }) => {
      const found = discoverSkills(options.workspace).map(skill => ({
        name: skill.manifest.name,
        description: skill.manifest.description,
        source: skill.source ?? 'local',
        sourcePath: skill.sourcePath,
      }));
      process.stdout.write(`${JSON.stringify(found, null, 2)}\n`);
    });
}
