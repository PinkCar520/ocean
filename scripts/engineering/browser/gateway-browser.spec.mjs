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
const scenarios = JSON.parse(process.env.OCEAN_BROWSER_TEST_SCENARIOS || '{}');
const fixtureURL = (host, port, session = sessions[host]) => 'http://127.0.0.1:' + port + '/engineering-ui-fixture/?' + new URLSearchParams({ host, space, session });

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
  await region.getByRole('button', { name: 'chat.run_approval.approve', exact: true }).click();
  const result = await response;
  expect(result.status()).toBe(201);
  expect(result.request().postDataJSON()).toEqual({ decision: 'approved', scope: 'once' });
  // Compare boolean presence only; do not emit fixture bearer credentials in assertions.
  expect(Boolean(await result.request().headerValue('authorization'))).toBe(host === 'desktop');
  await expect(page.getByLabel('Recovered gateway session')).toHaveText(sessions[host], { timeout: 20000 });
  await expect(region).toBeHidden();
  expect(errors).toEqual([]);
}

async function additionalScenarios(page, host, port, errors) {
  const inquiryId = scenarios[host + 'Inquiry'];
  const streamId = scenarios[host + 'Stream'];
  expect(inquiryId).toBeTruthy();
  expect(streamId).toBeTruthy();
  await page.goto(fixtureURL(host, port, inquiryId));
  const inquiry = page.getByRole('region', { name: 'chat.run_inquiry.title' });
  await expect(inquiry.getByRole('button', { name: 'Blue', exact: true })).toBeVisible();
  await inquiry.getByRole('button', { name: 'Blue', exact: true }).click();
  const response = page.waitForResponse(r => r.request().method() === 'POST' && /\/api\/runs\/[^/]+\/inquiries\/[^/]+\/answer$/.test(new URL(r.url()).pathname));
  await inquiry.getByRole('button', { name: 'Submit answers' }).click();
  const answer = await response;
  expect(answer.status()).toBe(201);
  // RunService.answerInquiry validates answers by question text, not the display step ID.
  expect(answer.request().postDataJSON()).toEqual({ status: 'answered', answers: { 'Choose a color': 'Blue' } });
  expect(Boolean(await answer.request().headerValue('authorization'))).toBe(host === 'desktop');
  await expect(page.getByLabel('Recovered gateway session')).toHaveText(inquiryId, { timeout: 20000 });
  await expect(inquiry).toBeHidden();
  await expect(page.getByText('OCEAN_PROVIDER_OK', { exact: true })).toBeVisible();
  const planId = scenarios[host + 'Plan'];
  expect(planId).toBeTruthy();
  await page.goto(fixtureURL(host, port, planId));
  const review = page.getByRole('region', { name: 'chat.plan_review.title' });
  const draft = review.getByText('Review the isolated fixture and verify its result.', { exact: true });
  await expect(draft).toBeVisible();
  await page.reload();
  await expect(draft).toBeVisible();
  const reviewed = page.waitForResponse(r => r.request().method() === 'POST' &&
    /\/api\/runs\/[^/]+\/inquiries\/provider-review\/answer$/.test(new URL(r.url()).pathname));
  // Plan approval is a three-way choice; keep each host fixture's mode
  // (web manual, desktop auto) so no mode-selection request is needed.
  await review.getByRole('button', { name: 'chat.plan_review.approve_' + (host === 'web' ? 'manual' : 'auto'), exact: true }).click();
  const receipt = await reviewed;
  expect(receipt.status()).toBe(201);
  expect(receipt.request().postDataJSON()).toEqual({ status: 'answered',
    answers: { decision: 'approve', digest: expect.any(String) } });
  expect(Boolean(await receipt.request().headerValue('authorization'))).toBe(host === 'desktop');
  await expect(review).toBeHidden();
  await expect(page.getByLabel('Recovered gateway session')).toHaveText(planId, { timeout: 20000 });
  await expect(page.getByText('OCEAN_PROVIDER_OK', { exact: true })).toHaveCount(1);
  await page.goto(fixtureURL(host, port, streamId));
  const editor = page.locator('[contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await editor.fill('OCEAN_BROWSER_STREAM ' + host);
  const streamResponse = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/chat');
  await editor.press('Enter');
  const stream = await streamResponse;
  expect(stream.status()).toBe(200);
  expect(Boolean(await stream.request().headerValue('authorization'))).toBe(host === 'desktop');
  expect(await stream.headerValue('content-type')).toContain('text/event-stream');
  await expect(page.getByLabel('Recovered gateway session')).toHaveText(streamId, { timeout: 20000 });
  await expect(page.getByText('OCEAN_PROVIDER_OK', { exact: true })).toHaveCount(1);
  // Verify the actual production composer after persisted messages have loaded.
  const composer = page.locator('[data-chat-composer]');
  await expect(composer).toBeVisible();
  const originalDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  try {
    const colors = [];
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark);
      const palette = await composer.evaluate(element => {
        const color = value => {
          const probe = document.createElement('span');
          probe.style.setProperty('transition-property', 'none', 'important');
          probe.style.color = value;
          element.appendChild(probe);
          const resolved = getComputedStyle(probe).color;
          probe.remove();
          return resolved;
        };
        // Tailwind registers gradient stops with inherits:false. Read the
        // computed values on the composer itself, not on a child probe.
        const style = getComputedStyle(element);
        const from = style.getPropertyValue('--tw-gradient-from').trim();
        const via = style.getPropertyValue('--tw-gradient-via').trim();
        return { actual: color(from), via: color(via), expected: color('hsl(var(--background))'), image: style.backgroundImage };
      });
      expect(palette.image).toContain('gradient(');
      expect(palette.actual).toBe(palette.expected);
      expect(palette.via).toBe(palette.expected);
      colors.push(palette.actual);
    }
    expect(colors[0]).not.toBe(colors[1]);
  } finally {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), originalDark);
  }
  // Shared composer must dispatch the same navigation action in both real Gateway sessions.
  await page.getByRole('button', { name: 'chat.add_context', exact: true }).click();
  // Fixture renders i18n keys (see chat.add_context above); #244 localized
  // the formerly hardcoded Skills labels.
  await page.getByRole('menuitem', { name: 'chat.menu_skills', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'chat.menu_manage_skills', exact: true }).click();
  await expect(page.getByLabel('Selected host tab')).toHaveText('library');
  expect(errors).toEqual([]);
}

test('Web ChatSession verifies Gateway approval, inquiry and streaming using cookie authentication', async ({ page, context }, testInfo) => {
  await context.addCookies([{ name: 'ocean_session', value: token, url: 'http://127.0.0.1:5191', httpOnly: true }]);
  const errors = observe(page);
  await page.goto(fixtureURL('web', 5191));
  await approve(page, 'web', testInfo, errors);
  await additionalScenarios(page, 'web', 5191, errors);
});

test('Electron ChatSession verifies Gateway approval, inquiry and streaming using bearer authentication', async ({}, testInfo) => {
  const electron = await _electron.launch({ executablePath: desktopRequire('electron'), args: [path.join(root, 'scripts/engineering/browser/electron-main.cjs'), '--no-sandbox'], env: { ...process.env } });
  try {
    const page = await electron.firstWindow();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(value => sessionStorage.setItem('engineering-token', value), token);
    const errors = observe(page);
    await page.goto(fixtureURL('desktop', 5192));
    await approve(page, 'desktop', testInfo, errors);
    await additionalScenarios(page, 'desktop', 5192, errors);
  } finally { await electron.close(); }
});
