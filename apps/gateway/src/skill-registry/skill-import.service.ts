import { Injectable, Logger, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { tmpdir } from 'node:os';
import { skillInvocationFields } from '../skill/skill.loader';
import { skillVersionSnapshot } from './skill-version';
import { parseSkillAllowedToolRules, parseSkillPolicyToolList } from '../skill/policy-tool-list';
import { parseAgpStepDeclaration, type AgpStepDeclaration } from '@ocean/contracts';

export interface ImportSkillDto {
  source: 'openclaw-hub' | 'claude-code' | 'git' | 'local';
  skillId?: string; // For openclaw-hub
  url?: string; // For git
  skillPath?: string; // For claude-code or local
  fileContent?: string; // For local upload
  version?: string; // Optional: specific version for openclaw-hub (defaults to "latest")
}

interface ParsedSkill {
  name: string;
  description: string;
  allowedTools?: string[];
  requiresApproval?: string[];
  disableModelInvocation?: boolean;
  userInvocable?: boolean;
  compatibility?: string;
  icon?: string;
  tags?: string[];
  category?: string;
  source: string;
  content: string;
  agp?: AgpStepDeclaration;
}

/**
 * SkillImportService
 *
 * Handles importing skills from various external sources:
 * - OpenClaw Hub (registry)
 * - Claude Code (local skill directories)
 * - Git repositories
 * - Local file uploads
 */
@Injectable()
export class SkillImportService {
  private readonly logger = new Logger(SkillImportService.name);

  constructor(@Inject('PRISMA_CLIENT') private prisma: PrismaClient) {}

  /**
   * Main import dispatcher
   */
  async importSkill(dto: ImportSkillDto, userId: string): Promise<any> {
    if (!userId) throw new UnauthorizedException('Skill import requires an authenticated owner.');
    switch (dto.source) {
      case 'openclaw-hub':
        return this.importFromOpenClawHub(dto, userId);
      case 'claude-code':
        return this.importFromClaudeCode(dto, userId);
      case 'git':
        return this.importFromGit(dto, userId);
      case 'local':
        return this.importFromLocal(dto, userId);
      default:
        throw new Error(`Unknown import source: ${dto.source}`);
    }
  }

  /**
   * Import from OpenClaw Hub (ClawHub)
   * Uses the official ClawHub API: GET /api/v1/skills/{slug}/file?path=SKILL.md
   * Falls back to local agents/skills directory if network fails.
   */
  private async importFromOpenClawHub(dto: ImportSkillDto, userId: string) {
    const skillId = dto.skillId;
    if (typeof skillId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(skillId)) {
      throw new Error('Invalid ClawHub Skill identifier');
    }

    const version = dto.version || 'latest';
    const clawhubUrl = `https://clawhub.ai/api/v1/skills/${skillId}/file?path=SKILL.md&version=${encodeURIComponent(version)}`;

    let content: string;

    // Step 1: Try to fetch from ClawHub API
    try {
      this.logger.log(
        `Fetching skill "${skillId}" from ClawHub: ${clawhubUrl}`,
      );
      const response = await fetch(clawhubUrl, { signal: AbortSignal.timeout(15_000) });

      if (!response.ok) {
        if (response.status === 404) {
          throw new Error(`Skill "${skillId}" not found on ClawHub`);
        }
        throw new Error(
          `ClawHub API error: ${response.status} ${response.statusText}`,
        );
      }

      content = await response.text();
      this.logger.log(
        `Successfully fetched "${skillId}" from ClawHub (${content.length} bytes)`,
      );
    } catch (err: any) {
      // Step 2: Fallback to local agents/skills directory
      this.logger.warn(
        `ClawHub fetch failed: ${err.message}. Trying local fallback...`,
      );

      const localPath = path.join(
        process.cwd(),
        `agents/skills/${skillId}/SKILL.md`,
      );
      if (!fs.existsSync(localPath)) {
        throw new Error(
          `Skill "${skillId}" not found on ClawHub or in local registry`,
        );
      }

      content = this.readSkillFile(localPath);
      this.logger.log(`Loaded "${skillId}" from local fallback`);
    }

    const parsed = this.parseSkillMd(content, 'openclaw-hub');
    return this.saveSkill(parsed, userId);
  }

  /**
   * Import from Claude Code skill directory
   * Expects a local path containing SKILL.md
   */
  private async importFromClaudeCode(dto: ImportSkillDto, userId: string) {
    // A remote caller's filesystem path is not a Gateway filesystem grant.
    // The CLI/local client reads its own SKILL.md and sends the contents.
    if (!dto.fileContent) throw new Error('Claude Code import requires SKILL.md fileContent; server paths are not accepted.');
    return this.saveSkill(this.parseSkillMd(dto.fileContent, 'claude-code'), userId);
  }

  /**
   * Import from Git repository
   * Clones the repo, extracts SKILL.md, then cleans up
   */
  private async importFromGit(dto: ImportSkillDto, userId: string) {
    if (!dto.url) {
      throw new Error('url is required for Git import');
    }

    let remote: URL;
    try { remote = new URL(dto.url); }
    catch { throw new Error('Git Skill import requires an HTTPS repository URL'); }
    if (remote.protocol !== 'https:' || !remote.hostname || remote.username || remote.password || remote.hash)
      throw new Error('Git Skill import requires an HTTPS repository URL without credentials');
    const tempDir = fs.mkdtempSync(path.join(tmpdir(), 'ocean-skill-import-'));

    try {
      // Clone repository
      this.logger.log('Cloning HTTPS Skill repository');
      execFileSync('git', ['-c', 'protocol.file.allow=never', '-c', 'protocol.ext.allow=never', 'clone', '--depth', '1', '--', remote.href, tempDir], { stdio: 'pipe', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

      // Find SKILL.md in the cloned repo
      const skillMdPath = this.findSkillMd(tempDir);
      if (!skillMdPath) {
        throw new Error('No SKILL.md found in repository');
      }

      const content = this.readSkillFile(skillMdPath);
      const parsed = this.parseSkillMd(content, 'git');
      parsed.tags = parsed.tags || [];
      parsed.tags.push('git-import');

      return this.saveSkill(parsed, userId);
    } finally {
      // Cleanup
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }

  /**
   * Import from local file content (direct upload)
   */
  private async importFromLocal(dto: ImportSkillDto, userId: string) {
    if (!dto.fileContent) {
      throw new Error('fileContent is required for local import');
    }

    const parsed = this.parseSkillMd(dto.fileContent, 'local');
    return this.saveSkill(parsed, userId);
  }

  /**
   * Import from uploaded .skill file (.zip containing SKILL.md)
   */
  async importFromFile(file: any, userId: string) {
    if (!userId) throw new UnauthorizedException('Skill import requires an authenticated owner.');
    if (!file) {
      throw new Error('No file provided');
    }

    if (!Buffer.isBuffer(file.buffer) || file.buffer.length > 8 * 1024 * 1024)
      throw new Error('Invalid or oversized Skill archive');
    const tempDir = fs.mkdtempSync(path.join(tmpdir(), 'ocean-skill-upload-'));
    const zipPath = path.join(tempDir, 'upload.zip');
    try {
      fs.writeFileSync(zipPath, file.buffer, { mode: 0o600, flag: 'wx' });
      const entries = execFileSync('unzip', ['-Z1', zipPath], {
        encoding: 'utf8', maxBuffer: 512 * 1024, timeout: 10_000,
      }).split(/\r?\n/).filter(Boolean);
      // Only read a single exact SKILL.md entry; never extract arbitrary
      // files or follow archive paths on the host filesystem.
      const skills = entries.filter(name => /^(?:[a-zA-Z0-9_.-]+\/)*SKILL\.md$/.test(name) &&
        name.split('/').every(segment => segment !== '.' && segment !== '..'));
      if (skills.length !== 1) throw new Error('Archive must contain exactly one safe SKILL.md entry');
      const content = execFileSync('unzip', ['-p', zipPath, skills[0]], {
        encoding: 'utf8', maxBuffer: 256 * 1024, timeout: 10_000,
      });
      const parsed = this.parseSkillMd(content, 'local');
      parsed.tags = [...(parsed.tags ?? []), 'upload-import'];
      return await this.saveSkill(parsed, userId);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  /**
   * Parse SKILL.md content (YAML frontmatter + body)
   */
  private readSkillFile(file: string): string {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024) throw new Error('Invalid or oversized Skill file');
    return fs.readFileSync(file, 'utf8');
  }

  private parseSkillMd(content: string, source: string): ParsedSkill {
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > 256 * 1024) throw new Error('Invalid or oversized Skill file');
    content = content.replace(/\r\n/g, '\n');
    // Extract YAML frontmatter
    const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---/);
    if (!frontmatterMatch) {
      throw new Error('Invalid SKILL.md: missing YAML frontmatter');
    }

    const yaml = require('js-yaml');
    const fm = yaml.load(frontmatterMatch[1], { schema: yaml.JSON_SCHEMA }) as Record<string, any>;
    const body = content.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();

    if (!fm || typeof fm.name !== 'string' || !fm.name.trim() || typeof fm.description !== 'string' || !fm.description.trim()) {
      throw new Error(
        'Invalid SKILL.md: missing name or description in frontmatter',
      );
    }

    // A9: preserve the AGP step declaration into the manifest; the body
    // stored as content has frontmatter stripped. Invalid AGP fails closed.
    let agp: AgpStepDeclaration | undefined;
    if (fm.protocol === 'AGP/1.0') {
      agp = parseAgpStepDeclaration(content) ?? undefined;
      if (!agp) throw new Error('Invalid AGP step declaration in SKILL.md');
    }
    return {
      agp,
      name: String(fm.name),
      description: String(fm.description),
      allowedTools: parseSkillAllowedToolRules(fm['allowed-tools']),
      requiresApproval: parseSkillPolicyToolList(fm['requires-approval'], 'frontmatter'),
      ...skillInvocationFields(fm),
      compatibility: fm.compatibility ? String(fm.compatibility) : undefined,
      icon: this.inferIcon(fm.name),
      tags: this.inferTags(fm),
      category: this.inferCategory(fm) || undefined,
      source,
      content: body,
    };
  }

  /**
   * Save parsed skill to database
   */
  private async saveSkill(parsed: ParsedSkill, userId: string) {
    // Check for duplicate by slug
    const slug = this.toSlug(parsed.name);
    if (!slug) throw new Error('Skill name requires a valid registry slug');
    const existing = await this.prisma.skill.findUnique({ where: { slug } });

    const manifestData = {
      ...(parsed.allowedTools !== undefined && { 'allowed-tools': parsed.allowedTools }),
      ...(parsed.requiresApproval !== undefined && { 'requires-approval': parsed.requiresApproval }),
      ...(parsed.compatibility !== undefined && { compatibility: parsed.compatibility }),
      ...(parsed.disableModelInvocation !== undefined && { 'disable-model-invocation': parsed.disableModelInvocation }),
      ...(parsed.userInvocable !== undefined && { 'user-invocable': parsed.userInvocable }),
      ...(parsed.agp !== undefined && { agp: parsed.agp }),
    };

    const snapshot = skillVersionSnapshot({ ...parsed, manifest: manifestData });
    const versionRecord = { name: parsed.name, content: parsed.content, snapshot, userId };
    if (existing) {
      if (existing.userId !== userId) throw new ForbiddenException('Skill slug is already registered by another owner.');
      // Update only an entry belonging to the authenticated caller.
      return this.prisma.skill.update({
        where: { id: existing.id, userId },
        data: {
          description: parsed.description,
          content: parsed.content,
          manifest: manifestData,
          compatibility: parsed.compatibility,
          icon: parsed.icon,
          tags: parsed.tags,
          category: parsed.category,
          source: parsed.source,
          versions: { create: { ...versionRecord, version: existing.version } },
          updatedAt: new Date(),
        },
      });
    }

    // Create new
    return this.prisma.skill.create({
      data: {
        slug,
        userId,
        name: parsed.name,
        description: parsed.description,
        content: parsed.content,
        manifest: manifestData,
        source: parsed.source,
        icon: parsed.icon,
        tags: parsed.tags || [],
        category: parsed.category,
        isPublic: true,
        isFeatured: false,
        versions: { create: versionRecord },
      },
    });
  }

  /**
   * Find SKILL.md recursively in a directory
   */
  private findSkillMd(dir: string): string | null {
    if (!fs.existsSync(dir)) return null;

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === 'SKILL.md') {
        return fullPath;
      }
      if (entry.isDirectory() && !entry.name.startsWith('.')) {
        const found = this.findSkillMd(fullPath);
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * Utility: Convert name to slug
   */
  private toSlug(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50);
  }

  /**
   * Utility: Infer icon from name
   */
  private inferIcon(name: string): string {
    const lower = name.toLowerCase();
    if (lower.includes('bug') || lower.includes('fix')) return 'CheckCircle2';
    if (lower.includes('jenkins') || lower.includes('build')) return 'Rocket';
    if (lower.includes('git') || lower.includes('pr')) return 'GitPullRequest';
    if (lower.includes('chat') || lower.includes('message'))
      return 'MessageSquare';
    if (lower.includes('docker')) return 'Box';
    if (lower.includes('mail') || lower.includes('email')) return 'Mail';
    return 'Star';
  }

  /**
   * Utility: Infer tags from frontmatter
   */
  private inferTags(fm: Record<string, any>): string[] {
    const tags: string[] = [];
    if (fm.compatibility) {
      const comps = String(fm.compatibility).toLowerCase();
      if (comps.includes('zentao')) tags.push('zentao');
      if (comps.includes('gitlab')) tags.push('gitlab');
      if (comps.includes('jenkins')) tags.push('jenkins');
      if (comps.includes('docker')) tags.push('docker');
    }
    return [...new Set(tags)];
  }

  /**
   * Utility: Infer category from frontmatter
   */
  private inferCategory(fm: Record<string, any>): string | null {
    const name = (fm.name || '').toLowerCase();
    const comp = (fm.compatibility || '').toLowerCase();
    const target = (fm.metadata?.target_system || '').toLowerCase();

    const combined = `${name} ${comp} ${target}`;

    if (
      combined.includes('zentao') ||
      combined.includes('bug') ||
      combined.includes('prd')
    ) {
      return 'pm';
    }
    if (
      combined.includes('jenkins') ||
      combined.includes('ci') ||
      combined.includes('docker')
    ) {
      return 'cicd';
    }
    if (
      combined.includes('git') ||
      combined.includes('merge') ||
      combined.includes('pr')
    ) {
      return 'vc';
    }
    if (
      combined.includes('slack') ||
      combined.includes('mail') ||
      combined.includes('chat')
    ) {
      return 'communication';
    }

    return null;
  }
}
