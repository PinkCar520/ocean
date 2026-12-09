import { chromium, expect } from '@playwright/test';
const url = new URL(process.env.OCEAN_BROWSER_AUTH_URL);
if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/api/auth/oauth/authorize') throw Error('Isolated Gateway required');
const callback = new URL(url.searchParams.get('redirect_uri'));
if (callback.hostname !== '127.0.0.1' || callback.pathname !== '/callback') throw Error('Isolated callback required');
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ locale: 'en-US' });
  const errors = [];
  page.on('pageerror', () => errors.push('page error'));
  await page.goto(url.href);
  await page.locator('#email').fill(process.env.OCEAN_BROWSER_AUTH_EMAIL);
  await page.locator('#password').fill('wrong-fixture-password');
  const bad = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/oauth/authorize' && r.request().method() === 'POST');
  await page.locator('#submitBtn').click();
  expect((await bad).status()).toBe(401);
  await expect(page.locator('#error')).toBeVisible();
  await page.locator('#password').fill(process.env.OCEAN_BROWSER_AUTH_PASSWORD);
  const login = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/oauth/authorize' && r.request().method() === 'POST');
  await page.locator('#submitBtn').click();
  expect((await login).status()).toBe(201);
  await page.waitForURL(u => u.origin === callback.origin && u.pathname === callback.pathname);
  expect(new URL(page.url()).searchParams.get('state') === url.searchParams.get('state')).toBe(true);
  expect(Boolean(new URL(page.url()).searchParams.get('code'))).toBe(true);
  await expect(page.getByRole('heading', { name: 'Authorization received' })).toBeVisible();
  expect(errors).toEqual([]);
} finally { await browser.close(); }
