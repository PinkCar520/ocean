import { z } from 'zod';
import { renderSkillInstructions, ensurePluginDataDirectory } from '../skills/pluginCommandContent.js';
import type { LoadedSkill, ToolContext } from '../types.js';
import { skillRevision } from '../skills/skill-revision.js';
import { activateBundledSkill, type BundledSkillSession } from '../skills/bundledSkills.js';
import { agpDeclarationFromManifest, parseAgpStepDeclaration } from '@ocean/contracts';

/** Expose loaded, versioned workspace skills through an explicit model tool. */
export function createSkillActivationTool(skills: LoadedSkill[], session?: () => BundledSkillSession) {
  return {
    name: 'activate_skill',
    description: 'Load the full instructions for one of the listed Ocean skills.',
    inputSchema: z.object({
      skill_name: z.string().min(1).describe('Name from the available skills list'),
      args: z.string().max(16000).optional().describe('Optional raw Skill arguments'),
    }),
    async execute(input: { skill_name: string; args?: string }, context?: Pick<ToolContext, 'skillInvocation' | 'skillFork'>) {
      const skill = skills.find((item) => item.manifest.name === input.skill_name);
      if (!skill) return { error: `Skill "${input.skill_name}" is not available in this workspace.` };
      const manual = context?.skillInvocation === 'user';
      if (manual && skill.manifest['user-invocable'] === false) return { error: 'Skill is not user-invocable.' };
      if (!manual && skill.manifest['disable-model-invocation']) return { error: `Skill "${input.skill_name}" cannot be used with activate_skill due to disable-model-invocation.` };
      const body = skill.content;
      const identity=session?.();
      const instructions = renderSkillInstructions(skill,body,input.args,identity?.sessionId);
      if (skill.manifest.context === 'fork') {
        if (!context?.skillFork) return { error: 'Fork Skill requires the Core child execution host.' };
        await ensurePluginDataDirectory(skill);
        const child = await context.skillFork(skill, instructions, input.args, body);
        return { status: 'forked' as const, skill: skill.manifest.name, sourcePath: skill.sourcePath,
          ...(input.args !== undefined && { args: input.args }), ...(manual && { invocation: 'user' as const }),
          skillRevision: skillRevision(skill, body), taskId: child.taskId, agent: child.agent, result: child.result };
      }
      await ensurePluginDataDirectory(skill);
      const resourceDirectory = identity ? await activateBundledSkill(skill, identity) : undefined;
      // SOP真跑: freeze the AGP step declaration into the receipt so the
      // tool host instantiates the one todo list from it (编号3).
      const agp = agpDeclarationFromManifest(skill.manifest) ?? parseAgpStepDeclaration(body);
      return {
        skill: skill.manifest.name,
        ...(agp ? { agp } : {}),
        instructions,
        sourcePath: skill.sourcePath,
        ...(resourceDirectory ? { resourceDirectory } : {}),
        ...(input.args !== undefined && { args: input.args }),
        ...(manual && { invocation: 'user' as const }),
        skillRevision: skillRevision(skill, body),
      };
    },
  };
}
