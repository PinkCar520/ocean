import chalk from 'chalk';
import ora, { type Ora } from 'ora';
import * as os from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolveApiKey, saveCredentials } from './auth.js';
import { runAuthMenu } from '../ui/auth/AuthUI.js';
import { renderOAuthCallback } from '../ui/auth/oauthCallbackPage.js';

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

  if (action === 'browser' || action === 'headless') {
    await browserOAuthFlow(gatewayUrl, action === 'browser');
  }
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

function authorizationUrl(gatewayUrl: string, redirectUri: string, state: string, verifier: string): string {
  const gateway = new URL(gatewayUrl);
  const isDefaultLocalGateway = gateway.protocol === 'http:' && gateway.port === '3000' &&
    ['localhost', '127.0.0.1'].includes(gateway.hostname);
  const webUrl = process.env.OCEAN_WEB_URL || (isDefaultLocalGateway ? 'http://127.0.0.1:8081' : gatewayUrl);
  const url = new URL('/api/auth/oauth/authorize', webUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('OCEAN_WEB_URL must be an HTTP or HTTPS address.');
  }
  url.search = new URLSearchParams({
    response_type: 'code',
    redirect_uri: redirectUri,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

async function browserOAuthFlow(gatewayUrl: string, openBrowser: boolean): Promise<void> {
  const spinner = ora('Starting browser login...').start();
  try {
    await waitForOAuthCode(gatewayUrl, spinner, async (url) => {
      if (openBrowser) {
        const open = await import('open');
        await open.default(url);
      } else {
        spinner.stop();
        console.log(chalk.yellow('\nOpen this URL in a browser on this machine to authorize:\n  ' + chalk.cyan(url)));
      }
      spinner.start('Waiting for authorization in browser...');
    });
  } catch (error) {
    spinner.fail('Browser login failed: ' + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
}

async function waitForOAuthCode(
  gatewayUrl: string,
  spinner: Ora,
  onListening: (url: string) => Promise<void>,
) {
  const callbackPath = '/callback';
  const state = randomBytes(16).toString('hex');
  const verifier = randomBytes(32).toString('base64url');
  let redirectUri = '';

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
      const url = new URL(req.url!, redirectUri);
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
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      redirectUri = `http://127.0.0.1:${port}${callbackPath}`;
      Promise.resolve()
        .then(() => onListening(authorizationUrl(gatewayUrl, redirectUri, state, verifier)))
        .catch(error => finish(error instanceof Error ? error : new Error(String(error))));
    });
  });

  spinner.text = 'Authorization code received. Exchanging for API Key...';

  const res = await fetch(`${gatewayUrl}/api/auth/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code, redirect_uri: redirectUri, code_verifier: verifier, name: `CLI Login @ ${os.hostname()}`,
    }),
  });
  const data = await res.json();

  if (!res.ok || !data.key) {
    throw new Error(`Failed to obtain API Key: ${data.message || 'Unknown error'}`);
  }

  await saveCredentials({ apiKey: data.key, userId: data.workId });
  spinner.succeed(`Authentication successful. Logged in as ${data.workId}.`);
}

