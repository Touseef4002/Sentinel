// Run from the repository root after demo/capture.py with the Compose demo running.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const base = 'http://127.0.0.1:3000';
const run = JSON.parse(
  readFileSync(process.argv[2] || 'evaluations/local-week4.json'),
).runs.find((r) => r.label === 'cascade');
const testID = randomUUID(),
  password = randomBytes(24).toString('hex');
const scratch = 'check-' + testID;
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_PATH || undefined,
  channel: process.env.BROWSER_PATH ? undefined : 'msedge',
  headless: true,
});
const owner = testID + '@demo.test',
  outsider = testID + '@other.test';
async function register(email, project) {
  const ctx = await browser.newContext(),
    page = await ctx.newPage();
  await page.goto(base + '/login?mode=register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByText('Project access required').waitFor();
  execFileSync(process.env.PYTHON || 'python', [
    'scripts/grant_project.py',
    email,
    project,
  ]);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Overview' }).waitFor();
  return page;
}
try {
  const page = await register(owner, 'demo'),
    other = await register(outsider, 'separate');
  const end = Number(BigInt(run.end_ns) / 1000000n);
  const scope = new URLSearchParams({
    project: 'demo',
    minutes: '15',
    end: String(end),
  });
  await page.goto(base + '/dashboard?' + scope);
  await page.getByRole('cell', { name: 'payments', exact: true }).waitFor();
  const payments = page.locator('.performance').filter({ hasText: 'payments' });
  assert.match(await payments.innerText(), /503 × [1-9]/);
  assert.match(await payments.innerText(), /ms/);
  await page.getByLabel('Time window').selectOption('60');
  await page.locator('select[name=service]').selectOption('orders');
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('cell', { name: 'orders', exact: true }).waitFor();
  assert.equal(await page.locator('.performance').count(), 1);
  assert.match(await page.locator('.performance').innerText(), /502 × [1-9]/);
  assert.equal(new URL(page.url()).searchParams.get('minutes'), '60');
  if (run.requests.length >= 65) {
    await page.getByRole('link', { name: 'Anomalies' }).click();
    await page.getByRole('heading', { name: 'Detected changes' }).waitFor();
    assert.equal((await other.goto(page.url())).status(), 404);
    const isolated = new URL(page.url());
    isolated.searchParams.set('project', 'separate');
    await other.goto(isolated.href);
    await other.getByText('No anomalies recorded for these filters.').waitFor();
    await page.locator('select[name=service]').selectOption('payments');
    await page.getByRole('button', { name: 'Apply' }).click();
    const event = page
      .locator('tbody tr')
      .filter({ hasText: 'Error rate' })
      .first();
    assert.match(await event.innerText(), /payments/);
    await event.getByRole('link', { name: 'payments' }).click();
    await page.getByRole('heading', { name: 'Trace explorer' }).waitFor();
    assert.equal(
      await page.locator('select[name=service]').inputValue(),
      'payments',
    );
    assert.ok(await page.locator('tbody tr').count());
    await page.goto(base + '/alerts?' + scope);
    const cascade = page
      .getByRole('link', { name: /#\d+ · Performance/ })
      .first();
    await cascade.click();
    assert.equal(await page.locator('tbody tr').count(), 3);
    assert.equal(await page.locator('.timeline a').count(), 2);
    await page.getByText('Read-only access').waitFor();
    assert.deepEqual(await page.locator('.rank-name').allTextContents(), [
      'payments',
      'orders',
      'gateway',
    ]);
    const firstRank = page.locator('.candidate').first();
    assert.match(await firstRank.innerText(), /100% errors/);
    assert.match(await firstRank.innerText(), /gateway, orders/);
    assert.match(await firstRank.innerText(), /HTTP 503/);
    await page.getByText('Edit and export postmortem').click();
    const cascadeDraft = await page.getByLabel('Markdown draft').inputValue();
    assert.match(cascadeDraft, /Investigate payments first/);
    assert.match(cascadeDraft, /on payments · HTTP 503/);
    assert.ok(!cascadeDraft.includes(owner));
    await page.getByText('Edit and export postmortem').click();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const incidentURL = page.url();
    await firstRank.getByRole('link', { name: /Error log/ }).click();
    await page.locator('tr:target').waitFor();
    assert.match(await page.locator('tr:target').innerText(), /payments/);
    assert.equal((await other.goto(page.url())).status(), 404);
    await page.goto(incidentURL);
    await firstRank.getByRole('link', { name: /Failed span/ }).click();
    await page.getByRole('heading', { name: 'Span waterfall' }).waitFor();
    assert.match(await page.locator('.span:target').innerText(), /payments/);
    assert.equal(await page.locator('.span').count(), 5);
    await page.goto(incidentURL);
    await page.setViewportSize({ width: 1280, height: 720 });
    assert.equal((await other.goto(page.url())).status(), 404);
    const post = (p, project, action, version, extra = {}) =>
      p.request.post(base + '/api/incidents', {
        headers: { Origin: base },
        form: {
          project,
          action,
          version,
          id: new URL(page.url()).pathname.split('/').pop(),
          ...extra,
        },
        maxRedirects: 0,
      });
    assert.equal((await post(page, 'demo', 'Resolve', '0')).status(), 404);
    assert.equal((await post(page, 'demo', 'Analyze', '0')).status(), 404);
    await page.locator('.timeline a').first().click();
    await page.getByRole('heading', { name: 'Span waterfall' }).waitFor();
    execFileSync('docker', [
      'compose',
      'exec',
      '-T',
      'web',
      'node',
      'incident-check.mjs',
      scratch,
    ]);
    execFileSync(process.env.PYTHON || 'python', [
      'scripts/grant_project.py',
      owner,
      scratch,
      '--manage-incidents',
    ]);
    await page.goto(base + '/incidents?project=' + scratch);
    assert.equal(await page.locator('tbody tr').count(), 2);
    await page.getByRole('link', { name: 'Alerts', exact: true }).click();
    assert.equal(await page.locator('tbody tr').count(), 2);
    await page
      .locator('tbody tr')
      .filter({ hasText: 'search' })
      .locator('a')
      .click();
    assert.equal((await post(other, scratch, 'Resolve', '1')).status(), 404);
    await page.getByText(/No affected caller path/).waitFor();
    assert.equal(await page.locator('.rank-links a').count(), 0);
    assert.equal((await post(page, scratch, 'Close', '1')).status(), 409);
    assert.equal((await post(page, scratch, 'Analyze', '0')).status(), 409);
    assert.equal((await post(other, scratch, 'Analyze', '1')).status(), 404);
    await page.setViewportSize({ width: 390, height: 844 });
    const reportURL =
      base +
      '/api/report?' +
      new URLSearchParams({
        project: scratch,
        id: new URL(page.url()).pathname.split('/').pop(),
      });
    const editor = page.getByLabel('Markdown draft');
    await page.getByText('Edit and export postmortem').click();
    assert.match(await editor.inputValue(), /search · 20% errors/);
    await page.getByText('Edit and export postmortem').click();
    await page
      .getByRole('button', { name: 'Generate report', exact: true })
      .click();
    const report = page.locator('.report');
    await report.getByText('Suggested check').waitFor({ timeout: 75000 });
    const saved = await (await page.request.get(reportURL)).json();
    assert.ok(['fallback', 'local'].includes(saved.source));
    if (process.env.EXPECT_REPORT)
      assert.equal(saved.source, process.env.EXPECT_REPORT);
    assert.deepEqual(saved.citations, ['M1']);
    assert.equal(saved.evidence[0].service, 'search');
    assert.equal((await other.request.get(reportURL)).status(), 404);
    assert.equal(
      (
        await other.request.get(reportURL.replace(scratch, 'separate'))
      ).status(),
      404,
    );
    execFileSync(process.env.PYTHON || 'python', [
      'scripts/grant_project.py',
      outsider,
      scratch,
    ]);
    await other.goto(page.url());
    await other.locator('.report').getByText('Suggested check').waitFor();
    assert.equal(
      await other.locator('.report header button, .report form button').count(),
      0,
    );
    assert.equal((await post(other, scratch, 'Analyze', '1')).status(), 404);
    const feedback = {
      reportId: saved.reportId,
      note: 'M1 supports the error rate.',
    };
    const review = (actor, version, fields = feedback) =>
      post(actor, scratch, 'Confirm report', version, fields);
    assert.equal((await review(other, '1')).status(), 404);
    for (const note of ['  ', 'x'.repeat(501)])
      assert.equal(
        (await review(page, '1', { ...feedback, note })).status(),
        400,
      );
    const reviewPanel = page.locator('#report-review');
    await reviewPanel.getByText('Review explanation').click();
    const field = reviewPanel.getByRole('textbox');
    await field.fill('   ');
    assert.equal(await field.evaluate((el) => el.checkValidity()), false);
    await field.fill(feedback.note);
    await reviewPanel.getByRole('button', { name: 'Confirm report' }).click();
    await reviewPanel.getByText('Confirmed').waitFor();
    assert.equal((await review(page, '1')).status(), 409);
    await other.reload();
    await other
      .locator('#report-review')
      .getByText(feedback.note, { exact: false })
      .waitFor();
    assert.equal(await other.locator('#report-review form').count(), 0);
    await other.getByText('Edit and export postmortem').click();
    const readOnlyDraft = await other.getByLabel('Markdown draft').inputValue();
    assert.match(readOnlyDraft, /explanation confirmed/);
    assert.ok(
      !readOnlyDraft.includes(feedback.note) && !readOnlyDraft.includes(owner),
    );
    await page.getByText('Edit and export postmortem').click();
    const edited =
      (await editor.inputValue()) + '\nFollow-up assigned to María.\n';
    await editor.fill(edited);
    await report.getByRole('button', { name: 'Regenerate report' }).click();
    await report
      .locator('input[name=reportId]:not([value="' + saved.reportId + '"])')
      .waitFor({ state: 'attached', timeout: 75000 });
    assert.equal(await reviewPanel.getByText('Confirmed').count(), 0);
    await page.getByText(/Your draft still uses/).waitFor();
    assert.equal(await editor.inputValue(), edited);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download Markdown' }).click(),
    ]);
    assert.equal(
      download.suggestedFilename(),
      'sentinel-incident-' + new URL(reportURL).searchParams.get('id') + '.md',
    );
    assert.equal(readFileSync(await download.path(), 'utf8'), edited);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Reset draft' }).click();
    assert.match(await editor.inputValue(), /unreviewed/);
    assert.equal((await review(page, '2')).status(), 409);
    await reviewPanel.getByText('Review explanation').click();
    await field.fill('Review <b>sample</b> against the baseline.');
    await reviewPanel.getByRole('button', { name: 'Reject report' }).click();
    await reviewPanel.getByText('Rejected').waitFor();
    await page.getByText('Edit and export postmortem').click();
    assert.match(await editor.inputValue(), /reviewer rejected/);
    assert.ok(!(await editor.inputValue()).includes('sample</b>'));
    console.log(
      'Verified edited Markdown download, report regeneration, review state and reset.',
    );
    assert.match(await reviewPanel.innerText(), /<b>sample<\/b>/);
    assert.equal(await page.locator('.timeline li').count(), 4);
    assert.match(
      await page.locator('.timeline').innerText(),
      /M1 supports the error rate/,
    );
    assert.equal(await page.locator('.timeline .Critical').count(), 1);
    assert.match(
      await page.locator('.incident-actions').innerText(),
      /Detected/,
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    console.log(
      'Verified report generation, saved evidence and permissions using',
      saved.source,
    );
    for (const [action, status] of [
      ['Acknowledge', 'Investigating'],
      ['Identify', 'Identified'],
      ['Monitor', 'Monitoring'],
      ['Resolve', 'Resolved'],
      ['Close', 'Closed'],
      ['Reopen', 'Investigating'],
      ['Resolve', 'Resolved'],
    ]) {
      await page.getByRole('button', { name: action, exact: true }).click();
      await page
        .locator('.incident-actions')
        .getByText(status, { exact: true })
        .waitFor({ timeout: 5000 });
    }
    assert.equal((await post(page, scratch, 'Acknowledge', '1')).status(), 409);
    assert.equal(await page.locator('.timeline li').count(), 11);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.setViewportSize({ width: 1280, height: 720 });
    console.log(
      'Verified cascade, incident replay, alerts, project and action permissions, timeline and lifecycle transitions.',
    );
  }
  await page.goto(base + '/dashboard?' + scope);
  await page.getByRole('link', { name: 'Service map' }).click();
  await page.locator('.node').filter({ hasText: 'orders' }).click();
  const calls = page.locator('.connection');
  assert.equal(await calls.count(), 2);
  await calls.filter({ hasText: 'gateway → orders' }).waitFor();
  assert.equal((await other.goto(page.url())).status(), 404);
  await page.setViewportSize({ width: 390, height: 844 });
  await calls.filter({ hasText: 'orders → payments' }).click();
  await page.getByRole('heading', { name: 'payments' }).waitFor();
  assert.equal(
    await page.locator('select[name=service]').inputValue(),
    'payments',
  );
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.getByRole('link', { name: 'Performance' }).click();
  await page.getByRole('heading', { name: 'Services', exact: true }).waitFor();
  assert.equal(await page.locator('.performance').count(), 1);
  assert.match(await payments.innerText(), /503 × [1-9]/);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('link', { name: 'Log explorer' }).click();
  await page.getByLabel('Severity').selectOption('17');
  await page.getByLabel('Search').fill('checkout failed');
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByText('checkout failed', { exact: true }).first().waitFor();
  await page.locator('tbody a').first().click();
  await page.getByRole('heading', { name: 'Span waterfall' }).waitFor();
  assert.equal(await page.locator('.span').count(), 5);
  assert.ok((await page.locator('.track .failed').count()) >= 3);
  assert.equal((await other.goto(page.url())).status(), 404);
  const wrongProject = new URL(page.url());
  wrongProject.searchParams.set('project', 'separate');
  assert.equal((await other.goto(wrongProject.href)).status(), 404);
  await page.getByRole('link', { name: 'Related logs' }).click();
  assert.equal(await page.locator('tbody tr').count(), 3);
  await page.getByRole('link', { name: 'Trace explorer' }).click();
  await page.getByLabel('Search').fill(run.requests[0].trace_id);
  await page.getByRole('button', { name: 'Apply' }).click();
  assert.equal(await page.locator('tbody tr').count(), 1);
  for (let i = 0; i < 11; i++)
    assert.equal((await fetch('http://127.0.0.1:8080/checkout')).status, 200);
  await page.goto(base + '/logs?project=demo');
  await page
    .getByRole('link', { name: 'Next', exact: true })
    .waitFor({ timeout: 5000 })
    .catch(async () => {
      await page.reload();
    });
  const ids = () =>
    page
      .locator('tbody tr')
      .evaluateAll((rows) => rows.map((row) => row.dataset.record));
  const first = await ids();
  await page.getByRole('link', { name: 'Next', exact: true }).click();
  await page.getByText('Page 2', { exact: true }).waitFor();
  const second = await ids();
  assert.ok(second.length && second.every((id) => id && !first.includes(id)));
  await page.getByRole('link', { name: 'Previous' }).click();
  await page.getByText('Page 1', { exact: true }).waitFor();
  assert.ok((await ids()).every((id) => !second.includes(id)));
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.getByRole('button', { name: 'Sign out' }).click();
  assert.equal(
    new URL((await page.goto(base + '/dashboard')).url()).pathname,
    '/login',
  );
  console.log(
    'Verified sign-up/login, RED metrics, service map, filters, trace waterfall, related logs, trace search, project boundaries, mobile width and logout.',
  );
} finally {
  await browser.close();
  execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-Xq',
      '-U',
      'sentinel',
      '-d',
      'sentinel',
      '-v',
      'a=' + owner,
      '-v',
      'b=' + outsider,
      '-v',
      'scratch=' + scratch,
    ],
    {
      input:
        "DELETE FROM detector_state WHERE project=:'scratch'; DELETE FROM anomalies WHERE project=:'scratch'; DELETE FROM incident_events WHERE project=:'scratch'; DELETE FROM incidents WHERE project=:'scratch'; DELETE FROM web_users WHERE email IN (:'a',:'b');",
    },
  );
}
