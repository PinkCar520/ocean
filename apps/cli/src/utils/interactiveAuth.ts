import chalk from 'chalk';
import ora, { type Ora } from 'ora';
import * as os from 'node:os';
import { resolveApiKey, saveCredentials } from './auth.js';
import { runAuthMenu } from '../ui/auth.js';
import { renderOAuthCallback } from '../ui/oauth-callback-page.js';

/**
 * Ensure user is authenticated before entering CLI session.
 * Returns true if already authenticated or login succeeds.
 */
export async function ensureAuth(gatewayUrl: string, force = false): Promise<boolean> {
  const existing = await resolveApiKey();
  if (existing && !force) return true;

  // Not authenticated, prompt user to login (Codex-style UI)
  console.log(chalk.bold('\nWelcome to Ocean Code') + chalk.gray(", Ocean Code's command-line AI assistant"));
  console.log(chalk.gray('Sign in via browser or provide an API key to get started\n'));

  const { action } = await renderAuthMenu();
  if (action === 'exit') return false;

  if (action === 'browser') await browserOAuthFlow(gatewayUrl);
  if (action === 'headless') await headlessOAuthFlow(gatewayUrl);
  if (action === 'apiKey') {
    console.log('');
    const { key } = await promptInput('Enter API Key:');
    if (!key.trim()) return false;
    await saveCredentials({ apiKey: key.trim() });
    console.log(chalk.green('✓ API Key saved.'));
  }

  return true;
}


/**
 * Render an interactive menu using the new Ink-based component.
 */
async function renderAuthMenu(): Promise<{ action: string }> {
  return await runAuthMenu();
}

/**
 * Simple prompt input
 */
async function promptInput(message: string): Promise<{ key: string }> {
  const readline = await import('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  if (process.stdin.isTTY) process.stdin.ref();
  process.stdin.resume();

  return new Promise((resolve) => {
    const prompt = (prefix = '') => {
      rl.question(chalk.gray(`  ${message} `), (answer) => {
        rl.close();
        resolve({ key: answer });
      });
    };
    prompt();
  });
}

/**
 * Browser OAuth flow - opens browser automatically
 */
async function browserOAuthFlow(gatewayUrl: string) {
  const spinner = ora('Starting browser login...').start();
  
  const { randomBytes } = await import('node:crypto');

  try {
    spinner.text = 'Finding an available port...';
    const port = await findPort();
    const state = randomBytes(16).toString('hex');
    const callbackPath = '/callback';
    const redirectUri = `http://127.0.0.1:${port}${callbackPath}`;
    spinner.info(`Callback server will run on port ${port}`).start();

    const authUrl = `${gatewayUrl}/api/auth/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&port=${port}`;

    await waitForOAuthCode({ port, callbackPath, gatewayUrl, spinner, state, onListening: async () => {
      spinner.text = 'Opening browser for authorization...';
      const open = await import('open');
      await open.default(authUrl);
      spinner.text = 'Waiting for authorization in browser...';
    } });

  } catch (err: any) {
    spinner.fail(`Browser login failed: ${err.message}`);
    process.exit(1);
  }
}

/**
 * Headless OAuth flow - prints URL for manual browser visit
 */
async function headlessOAuthFlow(gatewayUrl: string) {
  const spinner = ora('Starting headless login...').start();

  const { randomBytes } = await import('node:crypto');

  try {
    spinner.text = 'Finding an available port...';
    const port = await findPort();
    const state = randomBytes(16).toString('hex');
    const callbackPath = '/callback';
    const redirectUri = `http://127.0.0.1:${port}${callbackPath}`;
    spinner.info(`Callback server will run on port ${port}`).start();

    const authUrl = `${gatewayUrl}/api/auth/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&port=${port}`;

    await waitForOAuthCode({ port, callbackPath, gatewayUrl, spinner, state, onListening: () => {
      spinner.warn('Could not open browser automatically.');
      console.log(chalk.yellow(`\nPlease visit this URL to authorize:\n  ${chalk.cyan(authUrl)}\n`));
      spinner.text = 'Waiting for authorization...';
    } });

  } catch (err: any) {
    spinner.fail(`Headless login failed: ${err.message}`);
    process.exit(1);
  }
}

const findPort = async (): Promise<number> => {
  const { createServer } = await import('node:http');
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as any).port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
};


/**
 * Wait for OAuth authorization code from local callback server
 */
async function waitForOAuthCode({
  port, callbackPath, gatewayUrl, spinner, state, onListening,
}: {
  port: number;
  callbackPath: string;
  gatewayUrl: string;
  spinner: Ora;
  state: string;
  onListening: () => void | Promise<void>;
}) {
  const { createServer } = await import('node:http');

  const code = await new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, code?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      if (error) reject(error);
      else resolve(code!);
    };
    const server = createServer((req, res) => {
      const url = new URL(req.url!, `http://127.0.0.1:${port}`);
      if (url.pathname !== callbackPath || req.method !== 'GET') {
        res.writeHead(404).end();
        return;
      }
      if (settled || url.searchParams.get('state') !== state) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderOAuthCallback(false, req.headers['accept-language']));
        return;
      }
      const code = url.searchParams.get('code');
      res.writeHead(code ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
      res.end(renderOAuthCallback(!!code, req.headers['accept-language']));
      finish(code ? undefined : new Error('Authorization failed: missing code'), code ?? undefined);
    });
    const timer = setTimeout(() => finish(new Error('Login timed out after 5 minutes.')), 5 * 60 * 1000);
    server.on('error', error => finish(error));
    server.listen(port, '127.0.0.1', () => {
      Promise.resolve().then(onListening).catch(error => finish(error instanceof Error ? error : new Error(String(error))));
    });
  });

  spinner.text = 'Authorization code received. Exchanging for API Key...';

  const res = await fetch(`${gatewayUrl}/api/auth/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name: `CLI Login @ ${os.hostname()}` }),
  });
  const data = await res.json();

  if (!res.ok || !data.key) {
    throw new Error(`Failed to obtain API Key: ${data.message || 'Unknown error'}`);
  }

  await saveCredentials({ apiKey: data.key, userId: data.workId });
  spinner.succeed(`Authentication successful. Logged in as ${data.workId}.`);
}

