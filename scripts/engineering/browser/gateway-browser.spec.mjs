import { test, expect, _electron } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const desktopRequire = createRequire(path.join(root, 'apps/desktop/package.json'));
const token = process.env.OCEAN_BROWSER_TEST_TOKEN;
const space = process.env.OCEAN_BROWSER_TEST_SPACE;
const sessions = { web: process.env.OCEAN_BROWSER_TEST_WEB_SESSION, desktop: process.env.OCEAN_BROWSER_TEST_DESKTOP_SESSION };
if (!token || !space || !sessions.web || !sessions.desktop) throw Error('Missing isolated Gateway browser test identity');
const fixtureURL = (host, port) => 'http://127.0.0.1:' + port + '/engineering-ui-fixture/?' + new URLSearchParams({ host, space, session: sessions[host] });

function observe(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (/Encountered two children with the same key|Each child in a list should have a unique/.test(message.text())) errors.push(message.text());
  });
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname.startsWith('/api/') && response.status() >= 400) errors.push('HTTP ' + response.status() + ' ' + url.pathname);
  });
  return errors;
}
async function approve(page, host, testInfo, errors) {
  const region = page.getByRole('region', { name: 'chat.run_approval.title' });
  await expect(region.getByText('echo', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('persisted-approval.png'), animations: 'disabled' });
  const response = page.waitForResponse(r => r.request().method() === 'POST' && /\/api\/runs\/[^/]+\/approvals\/[^/]+\/decide$/.test(new URL(r.url()).pathname));
  await region.getByRole('button', { name: 'chat.run_approval.approve' }).click();
  const result = await response;
  expect(result.status()).toBe(201);
  expect(result.request().postDataJSON()).toEqual({ decision: 'approved', scope: 'once' });
  // Compare boolean presence only; do not emit fixture bearer credentials in assertions.
  expect(Boolean(await result.request().headerValue('authorization'))).toBe(host === 'desktop');
  await expect(page.getByLabel('Recovered gateway session')).toHaveText(sessions[host], { timeout: 20000 });
  await expect(region).toBeHidden();
  expect(errors).toEqual([]);
}

test('Web ChatSession recovers persisted Gateway approval using cookie authentication', async ({ page, context }, testInfo) => {
  await context.addCookies([{ name: 'ocean_session', value: token, url: 'http://127.0.0.1:5191', httpOnly: true }]);
  const errors = observe(page);
  await page.goto(fixtureURL('web', 5191));
  await approve(page, 'web', testInfo, errors);
});

test('Electron ChatSession recovers persisted Gateway approval using bearer authentication', async ({}, testInfo) => {
  const electron = await _electron.launch({ executablePath: desktopRequire('electron'), args: [path.join(root, 'scripts/engineering/browser/electron-main.cjs'), '--no-sandbox'], env: { ...process.env } });
  try {
    const page = await electron.firstWindow();
    await page.evaluate(value => sessionStorage.setItem('engineering-token', value), token);
    const errors = observe(page);
    await page.goto(fixtureURL('desktop', 5192));
    await approve(page, 'desktop', testInfo, errors);
  } finally { await electron.close(); }
});
