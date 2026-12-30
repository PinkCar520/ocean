/**
 * Save-skill wiring for the attachment preview: the previewed
 * SKILL.md content is imported into the user's skill registry
 * through POST /api/skills/import (source `local`, fileContent).
 * The registry requires YAML frontmatter with `name` and
 * `description`; the same check runs here so the button can say why
 * it is disabled instead of failing after the click.
 */

export interface SkillFrontmatter {
  name: string;
  description: string;
}

const MAX_SKILL_BYTES = 256 * 1024;

export function parseSkillFrontmatter(
  content: string,
): SkillFrontmatter | null {
  if (!content || new TextEncoder().encode(content).length > MAX_SKILL_BYTES) {
    return null;
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return null;
  const field = (key: string): string => {
    const line = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(match[1]);
    if (!line) return '';
    const raw = line[1].trim();
    const quoted = /^'([^']*)'$/.exec(raw) ?? /^"([^"]*)"$/.exec(raw);
    return (quoted ? quoted[1] : raw).trim();
  };
  const name = field('name');
  const description = field('description');
  return name && description ? { name, description } : null;
}

export type SkillImportPost = (
  path: string,
  body: unknown,
) => Promise<unknown>;

/**
 * Import the previewed content; resolves with the saved skill name.
 * Throws with the registry's error message on failure — the caller
 * shows it, never a pretend success.
 */
export async function saveSkillContent(
  post: SkillImportPost,
  content: string,
): Promise<{ name: string }> {
  const frontmatter = parseSkillFrontmatter(content);
  if (!frontmatter) {
    throw new Error('invalid-skill-frontmatter');
  }
  const payload = await post('/api/skills/import', {
    source: 'local',
    fileContent: content,
  }) as {
    success?: boolean;
    error?: string;
    data?: { skill?: { name?: unknown } };
  } | null;
  if (!payload?.success) {
    throw new Error(payload?.error || 'skill-import-failed');
  }
  const name = payload.data?.skill?.name;
  return { name: typeof name === 'string' && name ? name : frontmatter.name };
}
