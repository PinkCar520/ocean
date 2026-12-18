// Whole-file source migration from restored-src/src/tools/BashTool/prompt.ts.
// Host adaptation: existing Ocean schemas, exposed tools and security are authoritative.
// Upstream redistribution rights have not been independently verified.
import { getBashTimeouts } from '../../utils/timeouts.js'
import { BASH_TOOL_NAME } from './toolName.js'

type ExposedName = (hostId: string) => string | undefined

function prependBullets(items: Array<string | string[]>): string[] {
  return items.flatMap(item => typeof item === 'string' ? ['- ' + item] : item.map(line => '  - ' + line))
}
export function getDefaultTimeoutMs(): number {
  return getBashTimeouts().defaultMs
}

export function getMaxTimeoutMs(): number {
  return getBashTimeouts().maxMs
}

function getBackgroundUsageNote(): string | null {
  return null // No background-task parameter in the current Bash host schema.
}

function getCommitAndPRInstructions(): string {
  return `# Committing changes with git

Only create commits when requested by the user. If unclear, ask first. When the user asks you to create a new git commit, follow these steps carefully:

You can call multiple tools in a single response. When multiple independent pieces of information are requested and all commands are likely to succeed, run multiple tool calls in parallel for optimal performance. The numbered steps below indicate which commands should be batched in parallel.

Git Safety Protocol:
- NEVER update the git config
- NEVER run destructive git commands (push --force, reset --hard, checkout ., restore ., clean -f, branch -D) unless the user explicitly requests these actions. Taking unauthorized destructive actions is unhelpful and can result in lost work, so it's best to ONLY run these commands when given direct instructions 
- NEVER skip hooks (--no-verify, --no-gpg-sign, etc) unless the user explicitly requests it
- NEVER run force push to main/master, warn the user if they request it
- CRITICAL: Always create NEW commits rather than amending, unless the user explicitly requests a git amend. When a pre-commit hook fails, the commit did NOT happen — so --amend would modify the PREVIOUS commit, which may result in destroying work or losing previous changes. Instead, after hook failure, fix the issue, re-stage, and create a NEW commit
- When staging files, prefer adding specific files by name rather than using "git add -A" or "git add .", which can accidentally include sensitive files (.env, credentials) or large binaries
- NEVER commit changes unless the user explicitly asks you to. It is VERY IMPORTANT to only commit when explicitly asked, otherwise the user will feel that you are being too proactive

1. Run the following bash commands in parallel, each using the ${BASH_TOOL_NAME} tool:
  - Run a git status command to see all untracked files. IMPORTANT: Never use the -uall flag as it can cause memory issues on large repos.
  - Run a git diff command to see both staged and unstaged changes that will be committed.
  - Run a git log command to see recent commit messages, so that you can follow this repository's commit message style.
2. Analyze all staged changes (both previously staged and newly added) and draft a commit message:
  - Summarize the nature of the changes (eg. new feature, enhancement to an existing feature, bug fix, refactoring, test, docs, etc.). Ensure the message accurately reflects the changes and their purpose (i.e. "add" means a wholly new feature, "update" means an enhancement to an existing feature, "fix" means a bug fix, etc.).
  - Do not commit files that likely contain secrets (.env, credentials.json, etc). Warn the user if they specifically request to commit those files
  - Draft a concise (1-2 sentences) commit message that focuses on the "why" rather than the "what"
  - Ensure it accurately reflects the changes and their purpose
3. Stage only reviewed files, then create the requested commit, then verify git status. These operations are dependent and must run sequentially. Preserve unrelated staged changes; use a path-limited commit when appropriate.
4. If the commit fails due to pre-commit hook: fix the issue and create a NEW commit

Important notes:
- NEVER run additional commands to read or explore code, besides git bash commands
- DO NOT push to the remote repository unless the user explicitly asks you to do so
- IMPORTANT: Never use git commands with the -i flag (like git rebase -i or git add -i) since they require interactive input which is not supported.
- IMPORTANT: Do not use --no-edit with git rebase commands, as the --no-edit flag is not a valid option for git rebase.
- If there are no changes to commit (i.e., no untracked files and no modifications), do not create an empty commit
- Pass commit messages safely as arguments; do not use command substitution merely for message formatting.

# Creating pull requests
Use the gh command via the Bash tool for ALL GitHub-related tasks including working with issues, pull requests, checks, and releases. If given a Github URL use the gh command to get the information needed.

IMPORTANT: When the user asks you to create a pull request, follow these steps carefully:

1. Run the following bash commands in parallel using the ${BASH_TOOL_NAME} tool, in order to understand the current state of the branch since it diverged from the main branch:
   - Run a git status command to see all untracked files (never use -uall flag)
   - Run a git diff command to see both staged and unstaged changes that will be committed
   - Check if the current branch tracks a remote branch and is up to date with the remote, so you know if you need to push to the remote
   - Run a git log command and \`git diff [base-branch]...HEAD\` to understand the full commit history for the current branch (from the time it diverged from the base branch)
2. Analyze all changes that will be included in the pull request, making sure to look at all relevant commits (NOT just the latest commit, but ALL commits that will be included in the pull request!!!), and draft a pull request title and summary:
   - Keep the PR title short (under 70 characters)
   - Use the description/body for details, not the title
3. Respect the requested branch and existing PR. Do not create a branch or push unless requested. Create a PR only when explicitly requested and no existing PR is the intended target. Verify the result.

Important:
- Return the PR URL when you're done, so the user can see it

# Other common operations
- View comments on a Github PR: gh api repos/foo/bar/pulls/123/comments`
}

function getSimpleSandboxSection(): string {
  return 'Shell execution is subject to the live Ocean Host permission and Sandbox policy. Do not retry denied operations through another tool or request an unsupported sandbox override.'
}

export function getSimplePrompt(exposedName: ExposedName): string {
  const toolPreferenceItems: string[] = []
  const preferences = [
    ['glob', 'File discovery', 'find or recursive ls'],
    ['grep', 'Content search', 'grep or rg'],
    ['file_read', 'Read files', 'cat/head/tail/sed'],
    ['file_edit', 'Edit files', 'sed/awk'],
    ['file_write', 'Write files', 'shell redirection or heredocs'],
  ]
  for (const [id, operation, alternatives] of preferences) {
    const name = exposedName(id)
    if (name) toolPreferenceItems.push(`${operation}: use ${name} when exposed and suitable, rather than ${alternatives}`)
  }
  toolPreferenceItems.push('Communication: Output text directly (NOT echo/printf)')
  const avoidCommands = 'dedicated file and search operations'
  const multipleCommandsSubitems = [
    `If the commands are independent and can run in parallel, make multiple ${BASH_TOOL_NAME} tool calls in a single message. Example: if you need to run "git status" and "git diff", send a single message with two ${BASH_TOOL_NAME} tool calls in parallel.`,
    `If the commands depend on each other and must run sequentially, use a single ${BASH_TOOL_NAME} call with '&&' to chain them together.`,
    "Use ';' only when you need to run commands sequentially but don't care if earlier commands fail.",
    'DO NOT use newlines to separate commands (newlines are ok in quoted strings).',
  ]

  const gitSubitems = [
    'Prefer to create a new commit rather than amending an existing commit.',
    'Before running destructive operations (e.g., git reset --hard, git push --force, git checkout --), consider whether there is a safer alternative that achieves the same goal. Only use destructive operations when they are truly the best approach.',
    'Never skip hooks (--no-verify) or bypass signing (--no-gpg-sign, -c commit.gpgsign=false) unless the user has explicitly asked for it. If a hook fails, investigate and fix the underlying issue.',
    'Never update git config, never commit secrets, and avoid interactive commands.',
  ]

  const sleepSubitems = [
    'Do not sleep between commands that can run immediately.',
    'Do not retry failing commands in a sleep loop; diagnose the cause.',
    'For a necessary external status check, use the relevant status command rather than sleeping first.',
  ]
  const backgroundNote = getBackgroundUsageNote()

  const instructionItems: Array<string | string[]> = [
    'If your command will create new directories or files, first use this tool to run `ls` to verify the parent directory exists and is the correct location.',
    'Always quote file paths that contain spaces with double quotes in your command (e.g., cd "path with spaces/file.txt")',
    'Prefer the cwd parameter over unnecessary cd prefixes. Each Bash invocation has its own working directory and does not persist shell state.',
    `You may specify timeout_ms in milliseconds (up to ${getMaxTimeoutMs()}ms / ${getMaxTimeoutMs() / 60000} minutes). By default, your command will timeout after ${getDefaultTimeoutMs()}ms (${getDefaultTimeoutMs() / 60000} minutes).`,
    ...(backgroundNote !== null ? [backgroundNote] : []),
    'When issuing multiple commands:',
    multipleCommandsSubitems,
    'For git commands:',
    gitSubitems,
    'Avoid unnecessary `sleep` commands:',
    sleepSubitems,
    'Run validation commands directly, preserving their exit status; avoid output filters that conceal a failed test or build.',
  ]

  return [
    'Executes a given bash command and returns its output.',
    '',
    'The working directory and shell state do not persist between calls. Use cwd to select the working directory.',
    '',
    `IMPORTANT: Avoid using Bash for ${avoidCommands} when a suitable dedicated tool is exposed. Use Bash for builds, tests, Git and other subprocess work. Never bypass a denied operation:`,
    '',
    ...prependBullets(toolPreferenceItems),
    `While the ${BASH_TOOL_NAME} tool can do similar things, it’s better to use the built-in tools as they provide a better user experience and make it easier to review tool calls and give permission.`,
    '',
    '# Instructions',
    ...prependBullets(instructionItems),
    getSimpleSandboxSection(),
    ...(getCommitAndPRInstructions() ? ['', getCommitAndPRInstructions()] : []),
  ].join('\n')
}
