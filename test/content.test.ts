import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReply, insertion, parts, replyFormat } from '../panel/chat.ts';
import { candidate, locate } from '../service/storage.ts';
import { sanitize } from '../service/view.ts';
import { destination } from '../service/site.ts';
import { rich, original, guide, replacement } from './fixtures/confluence.ts';

const site = 'https://wiki.example/confluence';
const view = sanitize(original, site);
const target = { kind: 'selection', text: 'Restore the previous release.', block: 0 } as const;
const propose = (s: string) => candidate('', view, site, undefined, s);

test('only one complete proposal from a selected reply, with no trailing text, duplicates or overrides', () => {
  const proposal = { requestId: 'abc', storage: '<p>Hello</p>' };
  const fence = (s: string) => '```confluence-proposal\n' + s + '\n```';
  const block = fence(JSON.stringify(proposal));
  assert.deepEqual(parseReply(`Summary.\n\n${block}\n`), proposal);
  assert.equal(parseReply(replyFormat('abc', true)).requestId, 'abc');
  for (const bad of [block + '\n' + block, block.slice(0, -2), block + '\nmore', fence('oops'), fence('[]'),
    fence('{"requestId":"x","storage":"y","storage":"z"}'), fence(JSON.stringify({ ...proposal, id: '10' })),
    fence('{"requestId":"x"}'), 'x'.repeat(199_999) + '\n' + block]) assert.throws(() => parseReply(bad));
});

test('ordered insertions preserve all content across UTF-16 boundaries and resume from first missing part', async () => {
  const long = '🙂'.repeat(30_000) + '\nLast line';
  const chunks = parts('Source', long, 'My note');
  assert(chunks.length > 3);
  chunks.forEach((s, i) => {
    assert(s.length <= 16_000 && s.isWellFormed());
    assert(s.startsWith(`Confluence · part ${i + 1}/${chunks.length}\n`));
  });
  assert.equal(chunks.map((s, i) => s.slice(s.indexOf('\n') + (i ? 3 : 1))).join(''), '> Source\n> ' + long.replace('\n', '\n> ') + '\n\nMy note');
  const spaced = 'Trace 0284. '.repeat(2900) + 'END-LARGE';
  const trimmed = parts('Source', spaced).map(s => s.trim().replace(/^Confluence · part \d+\/\d+\n> /, ''));
  assert.equal(trimmed.join(''), 'Source\n> ' + spaced);
  assert(parts('Reference', 'z'.repeat(15_900), 'My complete instructions'.repeat(200)).at(-1)?.endsWith('My complete instructions'.repeat(200)));
  const write = insertion(chunks);
  const sent: string[] = [];
  assert.match(await write(async text => { if (sent.length === 1) throw Error(); sent.push(text); }), /Missing parts 2/);
  assert.equal(await write(async text => { sent.push(text); }), '');
  assert.deepEqual(sent, chunks);
});

test('view sanitization strips executable content and remote resources and scopes attachment references', () => {
  const safe = sanitize(`<script>alert(1)</script><style>body{display:none}</style><p hidden>secret</p>
    <iframe src="https://evil.example"></iframe><iframe srcdoc="<script>bad</script>"></iframe>
    <div data-macro-name="widget">hidden text</div><div class="panel" style="background:url(https://evil.example)">Info</div>
    <a href="javascript:alert(1)">bad</a><a href="/confluence/pages/viewpage.action?pageId=17">Known</a>
    <a href="/confluence/display/OPS/Deployment+guide">Pretty</a><img src="/confluence/download/attachments/10/x.png?version=1&bad=bad" onerror="bad">
    <img src="https://evil.example/confluence/download/attachments/10/x.png"><img src="/download/attachments/10/x.png">
    <img src="/confluence/download/attachments/10/..%2fprofile"><svg onload="bad"></svg>`, site);
  assert.doesNotMatch(safe.html, /script|onerror|evil|<iframe|secret|hidden text|javascript|<svg|src=|style=/);
  assert.match(safe.html, /data-page="17"/);
  assert.match(safe.html, /data-space="OPS" data-title="Deployment guide"/);
  assert.match(safe.html, /Unsupported macro: widget/);
  assert.deepEqual(safe.images, ['/download/attachments/10/x.png?version=1']);
});

test('storage supports native rich content and exposes parameter and formatting changes', () => {
  assert.match(propose(rich).preview, /Ready · Green/);
  assert.match(propose(rich.replace('Green', 'Blue')).preview, /Ready · Blue/);
  const status = '<p><ac:structured-macro ac:name="status"><ac:parameter ac:name="title">Ready</ac:parameter><ac:parameter ac:name="colour">Green</ac:parameter></ac:structured-macro></p>';
  const rendered = sanitize('<p><span data-macro-name="status">Ready</span></p>', site);
  const statusTarget = { ...target, text: 'Ready' };
  const update = candidate(status, rendered, site, locate(status, rendered, statusTarget), status.replace('Green', 'Blue'));
  assert.equal(update.before, status);
  assert.match(update.preview, /Ready · Blue/);
  assert.throws(() => locate(status.replace('ac:name="status"', 'ac:name="status" ac:macro-id="protected"'), rendered, statusTarget));
  const native = '<p><ac:link><ri:page ri:content-title="Deploy" /><ac:plain-text-link-body><![CDATA[Guide]]></ac:plain-text-link-body></ac:link></p>';
  assert.equal(propose(native).complete, native);
  assert.match(propose(native).preview, /Guide/);
  for (const bad of ['<script>x</script>', '<p onmouseover="evil">Hello</p>', '<span>unwrapped</span>',
    '<!DOCTYPE test [<!ENTITY x SYSTEM "file:///etc/hosts">]><p>&x;</p>', '<p>&secret;</p>', '<?probe foo?><p>x</p>',
    '<p><a href="java&#115;cript:evil()">bad</a></p>', '<p><a href="data:text/html,test">bad</a></p>',
    '<p><a href="https://u:pw@example.org/">bad</a></p>', '<p style="color:red">text</p>', '<p>broken',
    '<ac:structured-macro ac:name="widget"/>', rich.replace('title', 'unsupported'), rich.replace('Green', 'red;url(javascript:1)'),
    '<p><ac:structured-macro ac:name="html" /></p>', '<p><img src="remote" /></p>', '<p><!-- comment --></p>',
    '<p><ac:structured-macro ac:name="status"><ac:parameter ac:name="title"><script/></ac:parameter></ac:structured-macro></p>',
    '<ac:layout><ac:layout-section ac:type="single"></ac:layout-section></ac:layout>']) assert.throws(() => propose(bad));
});

test('selection maps only to a unique native range; protected structures and identifiers stay untouched', () => {
  const storage = '<p>🙂 One &amp; two</p>\r\n' + guide;
  const range = locate(storage, view, target);
  assert.equal(candidate(storage, view, site, range, replacement).complete, storage.replace(original, replacement));
  const partial = locate(storage, view, { ...target, text: 'previous' });
  assert.equal(candidate(storage, view, site, partial, '<em>stable</em>').complete, storage.replace('previous', '<em>stable</em>'));
  assert.throws(() => candidate(storage, view, site, partial, '<p>stable</p>'));
  for (const bad of [original + original, `<ac:structured-macro>${original}</ac:structured-macro>`,
    original.replace('<p>', '<p id="protected">'), original.replace('previous', '<ac:inline-comment-marker>previous</ac:inline-comment-marker>'),
    original.replace('previous', '<ac:image/>previous')]) assert.throws(() => locate(bad, view, target));
  assert.throws(() => locate(original, sanitize(original + original, site), target));
  const mixed = original.replace('previous', '<em>previous</em>');
  assert.throws(() => locate(mixed, view, { ...target, text: 'previous' }));
  const selected = { kind: 'section', text: 'A', block: 0 } as const;
  const section = '<h2>A</h2><p>First</p><h3>B</h3><p>Second</p>';
  const next = '<h2>C</h2><p>Other</p>';
  const whole = section + next;
  const part = locate(whole, sanitize(whole, site), selected);
  assert.equal(whole.slice(part.start, part.end), section);
  for (const unsafe of [section, section + section, section + '<ac:structured-macro/>' + next])
    assert.throws(() => locate(unsafe, sanitize(unsafe, site), selected));
});

test('credentials cannot be sent to a different origin, port or path through input normalization', () => {
  assert.equal(destination('https://wiki.example/', 'secret'), 'https://wiki.example');
  assert.equal(destination(site + '/', 'secret'), site);
  for (const raw of ['http://wiki.example', 'http://127.0.0.1:8080', 'https://user:pass@wiki.example', site + '?query',
    site + '#fragment', site + '/../admin', site + '/%2e%2e', site + '//admin', 'https://wiki.example\\@other.example'])
    assert.throws(() => destination(raw, 'secret'));
});
