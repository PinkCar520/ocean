import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

/** Only provider settings may be inherited from the repository's dev .env.
 * Workspace .env files are never loaded into the model host. */
const providerKeys = [
  'DEFAULT_AI_PROVIDER', 'OCEAN_MODEL_ROUTING',
  'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_BASE_URL',
  'GEMINI_API_KEY', 'GEMINI_MODEL', 'GOOGLE_GENERATIVE_AI_BASE_URL',
  'DASHSCOPE_API_KEY', 'DASHSCOPE_BASE_URL', 'DASHSCOPE_MODEL',
  'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL',
  'LOCAL_API_KEY', 'LOCAL_BASE_URL', 'LOCAL_MODEL',
] as const

export function developmentProviderEnv(
  env: NodeJS.ProcessEnv, envFile?: string
): NodeJS.ProcessEnv {
  if (!envFile) return { ...env }
  let file: Record<string, string | undefined>
  try { file = parseEnv(readFileSync(envFile, 'utf8')) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...env }
    throw error
  }
  const result = { ...env }
  for (const key of providerKeys) {
    if (result[key] === undefined && file[key] !== undefined) result[key] = file[key]
  }
  return result
}
