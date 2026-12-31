import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import type { Page } from 'playwright-core';
import { simulator, guide, original, replacement, rich, excluded } from '../test/fixtures/confluence.ts';

const demo = process.argv.includes('--demo');
const output = 'test-results';
const logs = `${output}/logs`;
rmSync(`${output}/failure.png`, { force: true });
const { launch } = await import(String('./stand.mjs'));
const sim = await simulator();
let sequence = 0;
const reply = (prompt: string) => {
  const requestId = /"requestId"\s*:\s*"([\da-f-]+)"/i.exec(prompt)?.[1];
  if (!requestId) return 'I can help with that passage.';
  const create = /new child page/.test(prompt);
  const proposal = { requestId, ...create ? { title: 'Release checklist', storage: rich } :
    { storage: prompt.includes('Long example') ? `<p>${'Long example. '.repeat(5100)}</p>` : replacement } };
  return `Proposed change ${++sequence}: ${create ? 'Add a release checklist.' : 'Verify health after rollback.'}\n\n\`\`\`confluence-proposal\n${JSON.stringify(proposal)}\n\`\`\``;
};
let stop: (() => Promise<void>) | undefined;
let page: Page | undefined;
const clean = (s: string) => { assert(!s.includes(sim.token), 'Credential disclosure'); };
const errors: string[] = [];
const calls: string[] = [];
try {
  const stand = await launch({ headed: demo, logs, reply, settings: { site: sim.site, pat: sim.token } });
  stop = stand.stop;
  const browser: Page = stand.page;
  page = browser;
  const model = () => JSON.stringify(stand.requests);
  const counts = () => ({
    requests: sim.requests.length, writes: sim.writes().length, guideVersion: sim.pages.get('10')!.version,
  });
  browser.on('pageerror', e => errors.push(e.message));
  browser.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (path.includes('/confluence/service/request')) calls.push(req.postDataJSON()?.path);
    if (path.includes('/confluence/service/transfer')) calls.push('/transfer');
  });
  browser.on('console', m => { if (m.text().includes(sim.token)) errors.push('Token in browser log'); });
  const editor = browser.locator('[data-chat-input="true"] .cm-content[contenteditable="true"]');
  const send = browser.locator('[data-chat-input-footer] button[aria-label="Send message"]');
  const rail = browser.locator('[data-context-surface="plugin:confluence"]');
  const frame = browser.frameLocator('iframe[title="Confluence"]').frameLocator('iframe');
  const button = (name: string) => frame.getByRole('button', { name, exact: true });
  const heading = (name: string) => frame.getByRole('heading', { name, exact: true }).first();
  const tab = (name: string) => frame.getByRole('tab', { name });
  const see = async (text: string) => frame.getByText(text, { exact: true }).first().waitFor();
  async function dismissInstall() {
    const dismiss = browser.getByText('Dismiss', { exact: true }).first();
    if (await dismiss.isVisible()) {
      await dismiss.click();
      await dismiss.waitFor({ state: 'hidden' });
    }
  }
  async function screenshot(name: string) {
    await dismissInstall();
    if (['preview', 'original', 'published', 'conflict'].includes(name)) {
      await frame.locator('article img[src^="blob:"]').evaluate(img => (img as HTMLImageElement).decode());
    }
    for (const f of browser.frames()) {
      clean(await f.locator('body').innerText());
      clean(await f.locator('body').innerHTML());
    }
    await browser.screenshot({ path: `${output}/${name}.png` });
  }
  async function checkWidth() {
    const outer = browser.locator('iframe[title="Confluence"]');
    await outer.evaluate(node => { node.style.width = '290px'; });
    const sizes = await frame.locator('main').evaluate(el => ({
      width: document.documentElement.clientWidth, body: document.documentElement.scrollWidth,
      overflow: el.scrollWidth - el.clientWidth,
    }));
    assert(sizes.width <= 290 && sizes.body === sizes.width && sizes.overflow <= 1, JSON.stringify(sizes));
    await outer.evaluate(node => { node.style.width = ''; });
  }
  async function select() {
    await frame.locator('article p').filter({ hasText: 'Restore the previous release.' }).first().evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await button('Comment on selection').waitFor();
  }
  async function browse() {
    await button('Children of Deployment guide').click();
    await button('Children of Release guide').click();
    await button('Health checks').click();
    await heading('Health checks').waitFor();
    await button('Spaces').click();
    await button('Operations').click();
    await frame.locator('.tree').first().getByText('Load more').click();
    await button('Service guide').click();
    await frame.locator('article a').click();
    await heading('Deployment guide').waitFor();
    await button('Back').click();
    await heading('Service guide').waitFor();
    await button('Forward').click();
    await heading('Deployment guide').waitFor();
    await button('Search').click();
    const results = frame.locator('section');
    const search = frame.getByRole('searchbox');
    const star = (name: string) => button(`Favorite ${name}`);
    const toggle = async (name: string, saved: boolean) => {
      assert.equal(await star(name).getAttribute('aria-pressed'), String(!saved));
      await star(name).click();
      await frame.locator(`button[aria-label="Favorite ${name}"][aria-pressed="${saved}"]`).first().waitFor();
    };
    await search.fill('Operations');
    await search.press('Enter');
    await results.getByRole('button', { name: 'Operations', exact: true }).waitFor();
    await results.getByText('Load more').click();
    await button('Operations Europe').waitFor();
    await search.fill('ops');
    await button('Find').click();
    await button('Operations').click();
    await results.getByRole('button', { name: 'Deployment guide', exact: true }).waitFor();
    await search.fill('Lab');
    await button('Find').click();
    await button('Lab guide').waitFor();
    await toggle('Lab', true);
    await checkWidth();
    await screenshot('search');
    await search.fill('guide');
    await button('Find').click();
    await results.getByText('Load more').click();
    await results.getByText('Service guide').waitFor();
    await frame.getByLabel('Search scope').selectOption('LAB');
    await button('Find').click();
    await results.getByText('Lab guide').waitFor();
    assert.equal(await results.getByText('Deployment guide').count(), 0);
    assert.equal(await results.getByRole('heading', { name: 'Spaces' }).count(), 0);
    await frame.getByLabel('Search scope').selectOption('OPS');
    await frame.getByRole('searchbox').fill('Deployment guide');
    await button('Find').click();
    await results.getByText('Deployment guide').click();
    await see('Version 12');
    await toggle('Deployment guide', true);
    await button('Settings').click();
    await button('Reconnect').click();
    await button('Connect').click();
    await button('Favorites').click();
    await heading('Favorites').waitFor();
    assert.equal(await star('Lab').getAttribute('aria-pressed'), 'true');
    assert.equal(await star('Deployment guide').getAttribute('aria-pressed'), 'true');
    await button('Lab').click();
    await button('Repeated headings').waitFor();
    await checkWidth();
    await screenshot('favorites');
    await star('Repeated headings').click();
    await frame.getByRole('button', { name: 'Repeated headings', exact: true }).nth(1).waitFor();
    assert.equal(await button('Lab').getAttribute('aria-expanded'), 'true');
    await star('Repeated headings').last().click();
    await frame.getByRole('button', { name: 'Repeated headings', exact: true }).nth(1).waitFor({ state: 'hidden' });
    assert.equal(await star('Repeated headings').getAttribute('aria-pressed'), 'false');
    await star('Lab').click();
    await button('Lab').waitFor({ state: 'hidden' });
    await button('Deployment guide').click();
    await see('Version 12');
    await toggle('Deployment guide', false);
    await button('Favorites').click();
    await see('Select the star beside a space or page to save it here.');
    await button('Spaces').click();
    await button('Deployment guide').click();
    await see('Version 12');
    assert.equal(stand.requests.length, 0);
    assert.equal(sim.writes().length, 0);
  }
  async function draftEdit(create = false, instructions = 'Verify health after rollback.') {
    if (create) {
      await frame.locator('footer').getByText('Ask agent to edit').click();
      await frame.getByLabel('Target').selectOption('child');
    } else {
      await select();
      await frame.locator('#selection').getByText('Ask agent to edit').click();
    }
    await frame.getByLabel('Instructions').fill(create ? 'Write a release checklist.' : instructions);
    await button('Add to draft').click();
    await button('Yes').click();
    await see('Added to the draft. Review it before sending.');
    const draft = await draftText();
    clean(draft);
    assert(!draft.includes(excluded) && !draft.includes('KEEP-HIDDEN'));
    assert.match(draft, /confluence-proposal/);
    if (create) assert(!draft.includes('Restore the'));
    return draft;
  }
  async function draftText() {
    return editor.locator('.cm-line').evaluateAll(lines => lines.map(line => line.textContent).join('\n'));
  }
  async function checkSharing() {
    const dialog = frame.locator('dialog[open]');
    const draft = () => editor.innerText();
    const clear = async () => {
      await editor.click();
      await editor.press('ControlOrMeta+a');
      await editor.press('Backspace');
      assert.equal((await draft()).trim(), '');
    };
    const annotate = async (value: string) => {
      await select();
      await button('Comment on selection').click();
      await frame.getByLabel('Your note').fill(value);
      await button('Add to draft').click();
    };
    await editor.click();
    await browser.keyboard.insertText('Existing draft.');
    await annotate('Cancelled.');
    await button('No').click();
    assert.equal((await draft()).trim(), 'Existing draft.');
    await annotate('First note.');
    await button("Yes, don't show again").click();
    await editor.getByText('My note: First note.', { exact: false }).waitFor();
    await annotate('Second note.');
    await dialog.waitFor({ state: 'hidden' });
    await editor.getByText('My note: Second note.', { exact: false }).waitFor();
    const notes = await draft();
    assert.match(notes, /Existing draft\.[\s\S]*Rollback[\s\S]*First note\.[\s\S]*Second note\./);
    assert(!notes.includes(excluded) && !notes.includes('Cancelled.'));
    await button('Settings').click();
    await button('Reset sharing consent').click();
    await button('Add page to chat').click();
    await dialog.getByText(/Your AI provider receives it/).waitFor();
    await button('Cancel').click();
    assert.equal(await draft(), notes);
    await button('Add page to chat').click();
    await frame.getByLabel('Content', { exact: true }).selectOption('0');
    const shown = await dialog.locator('blockquote').innerText();
    assert(shown.includes('On-call engineer') && !shown.includes(excluded));
    await screenshot('share');
    await button('Add to draft').click();
    await dialog.waitFor({ state: 'hidden' });
    await editor.getByText('On-call engineer', { exact: false }).waitFor();
    assert((await draftText()).includes('> ' + shown.replaceAll('\n', '\n> ')));
    assert(!(await draft()).includes(excluded));
    await clear();
    await button('Search').click();
    await frame.getByRole('searchbox').fill('Large guide');
    await button('Find').click();
    await frame.locator('section').getByText('Large guide').click();
    await button('Add page to chat').click();
    const content = frame.getByLabel('Content', { exact: true });
    assert.equal(await content.inputValue(), '0');
    await content.selectOption('page');
    await button('Add to draft').click();
    await see('Added 3 parts to the draft. Review it before sending.');
    // CodeMirror virtualizes long drafts. Use an in-memory copy event, leaving the OS clipboard alone.
    await editor.click();
    await editor.press('ControlOrMeta+a');
    const big = await editor.evaluate(node => {
      const clipboardData = new DataTransfer();
      node.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
      return clipboardData.getData('text/plain');
    });
    assert.match(big, /part 1\/3[\s\S]*part 2\/3[\s\S]*part 3\/3[\s\S]*END-LARGE/);
    assert.equal(big.replace(/\n+Confluence · part \d\/3\n> /g, '').match(/Trace 0284/g)?.length, 2900);
    await clear();
    await button('Back').click();
    await see('Version 12');
    assert.equal(stand.requests.length, 0);
    assert.equal(sim.writes().length, 0);
  }
  async function review(draft: string, fromClosedPanel = false) {
    const n = sequence + 1;
    if (fromClosedPanel) await rail.click();
    await send.click();
    const summary = browser.getByText(`Proposed change ${n}:`, { exact: false }).last();
    await summary.waitFor();
    clean(model());
    assert(!model().includes(excluded) && !model().includes('KEEP-HIDDEN'));
    const sent = stand.requests.flatMap((r: { messages: { role: string; content: string | { text: string }[] }[] }) =>
      r.messages.filter(m => m.role === 'user').map(m => typeof m.content === 'string' ? m.content : m.content.map(c => c.text).join('')));
    assert(sent.some((s: string) => s.includes(draft.trim())), 'Draft missing from model request');
    await summary.hover();
    await browser.locator('button[aria-label="More actions"]').last().click();
    await browser.getByText('Review in Confluence', { exact: true }).last().click();
    await tab('Changes').waitFor();
    await button('Publish').waitFor();
    await dismissInstall();
  }
  async function checkCreation() {
    const first = await draftEdit(true);
    await review(first, true);
    await heading('Release checklist').waitFor();
    await tab('Preview').click();
    await see('Ready · Green');
    await button('Request changes').click();
    await frame.getByLabel('Feedback').fill('Keep the checklist short.');
    await button('Add to draft').click();
    await see('Added to the draft. Review it before sending.');
    assert.equal(await button('Publish').count(), 0);
    const second = await draftText();
    assert.match(second, /Keep the checklist short/);
    assert(!second.includes('Deployment guide'));
    assert.notEqual(first.match(/"requestId":"([^"]+)"/)?.[1], second.match(/"requestId":"([^"]+)"/)?.[1]);
    assert.equal(sim.writes().length, 0);
    await review(second);
    await button('Publish').click();
    await see('Published version 1 · Release checklist');
    assert.equal(sim.writes().length, 1);
    assert.equal(sim.writes()[0].method, 'POST');
    assert.equal([...sim.pages.values()].find(p => p.title === 'Release checklist')?.storage, rich);
  }
  await browser.goto(stand.url, { waitUntil: 'domcontentloaded' });
  await editor.waitFor({ timeout: 120_000 });
  await rail.click();
  await see(sim.site);
  await button('Connect').press('Enter');
  await dismissInstall();
  await button('Operations').click();
  if (demo) await button('Deployment guide').click();
  else await browse();
  await see('Version 12');
  await frame.locator('article img[src^="blob:"]').waitFor({ state: 'attached' });
  assert(await frame.locator('article img').evaluate(async img => { await (img as HTMLImageElement).decode(); return (img as HTMLImageElement).naturalWidth; }));
  if (!demo) {
    await checkWidth();
    await checkSharing();
  }
  const draft = await draftEdit();
  assert.equal(stand.requests.length, 0);
  assert(!draft.includes('Production'));
  await review(draft);
  assert.equal(sim.writes().length, 0);
  if (demo) {
    console.log('Review the sample change in Chrome. Ctrl-C closes the isolated demo.');
    await Promise.race([once(process, 'SIGINT'), new Promise<void>(resolve => browser.once('close', () => resolve()))]);
  } else {
    await screenshot('changes');
    await checkWidth();
    await tab('Changes').press('ArrowRight');
    assert.equal(await tab('Preview').getAttribute('aria-selected'), 'true');
    await screenshot('preview');
    await tab('Original').click();
    await screenshot('original');
    await button('Discard').click();
    await see('Version 12');
    assert.equal(sim.writes().length, 0);
    assert.equal(sim.pages.get('10')!.storage, guide);
    const discarded = counts();
    await review(await draftEdit());
    await button('Publish').click();
    await see('Version 13');
    await screenshot('published');
    assert.equal(sim.pages.get('10')!.storage, guide.replace(original, replacement));
    assert.equal(sim.writes().length, 1);
    const published = counts();
    sim.reset();
    await button('Refresh').click();
    await see('Version 12');
    await review(await draftEdit());
    const colleague = sim.pages.get('10')!;
    colleague.version++;
    colleague.storage += '<p>Updated by Sam.</p>';
    colleague.view += '<p>Updated by Sam.</p>';
    await button('Publish').click();
    await frame.getByText(/destination changed/).waitFor();
    await screenshot('conflict');
    assert.equal(sim.writes().length, 0);
    assert.equal(sim.pages.get('10')!.storage, guide + '<p>Updated by Sam.</p>');
    const conflict = counts();
    sim.reset();
    await button('Refresh').click();
    await see('Version 12');
    await review(await draftEdit(false, 'Long example'));
    assert((await frame.locator('.added').textContent())!.length > 64_000);
    assert(calls.includes('/transfer'));
    await button('Discard').click();
    await see('Version 12');
    await checkCreation();
    assert.equal(calls.filter(s => s === '/transfer').length, 1);
    assert.equal(calls.filter(s => s === '/review').length, 5);
    assert.deepEqual(stand.hosted(), []);
    assert.deepEqual(errors, []);
    for (const file of readdirSync(logs)) clean(readFileSync(`${logs}/${file}`, 'utf8'));
    const evidence = { host: stand.version, chrome: stand.chrome, node: process.version, discarded, published,
      conflict, largeReviewAndCreation: { ...counts(), childVersion: [...sim.pages.values()].find(p => p.title === 'Release checklist')?.version },
      providerRequests: stand.requests.length, textReviews: calls.filter(s => s === '/review').length, byteReviews: calls.filter(s => s === '/transfer').length };
    writeFileSync(`${output}/summary.json`, JSON.stringify(evidence, null, 2) + '\n');
    console.log(evidence);
  }
} catch (error) {
  if (page && !page.isClosed()) {
    for (const f of page.frames()) {
      const info = (await f.locator('body').innerText({ timeout: 2000 }).catch(() => '')).slice(-600);
      clean(info);
      console.error(info);
    }
    console.error('Service operations', calls, 'Page errors', errors);
    await page.screenshot({ path: `${output}/failure.png` });
  }
  throw error;
} finally {
  await stop?.();
  await sim.close();
}
