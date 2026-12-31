import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';

export const original = '<p>Restore the previous release.</p>';
export const replacement = '<p>Restore the <strong>last stable release</strong> and verify health.</p>';
export const rich = '<ac:layout><ac:layout-section ac:type="single"><ac:layout-cell><h2>Checklist</h2>' +
  '<ac:structured-macro ac:name="panel"><ac:parameter ac:name="title">Before deploying</ac:parameter>' +
  '<ac:rich-text-body><ul><li>Confirm the <a href="https://example.org/runbook">runbook</a>.</li></ul></ac:rich-text-body></ac:structured-macro>' +
  '<table><tbody><tr><th>Step</th><td>Check logs</td></tr></tbody></table>' +
  '<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">Green</ac:parameter><ac:parameter ac:name="title">Ready</ac:parameter></ac:structured-macro>' +
  '<ac:structured-macro ac:name="expand"><ac:parameter ac:name="title">Details</ac:parameter><ac:rich-text-body>' +
  '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">bash</ac:parameter><ac:plain-text-body><![CDATA[echo "Ready"]]></ac:plain-text-body></ac:structured-macro>' +
  '</ac:rich-text-body></ac:structured-macro></ac:layout-cell></ac:layout-section></ac:layout>';
export const excluded = 'EXCLUDED-ZEBRA-784';
const table = '<table><tbody><tr><th>Stage</th><th>Owner</th></tr><tr><td>Production</td><td>On-call engineer</td></tr></tbody></table>';
const macro = '<ac:structured-macro ac:name="team-calendar" ac:macro-id="protected-id"><ac:parameter ac:name="key">KEEP-HIDDEN</ac:parameter></ac:structured-macro>';
const intro = '<h2>Release window</h2>' + table + '<h2>Rollback</h2>';
export const guide = intro + original + '\n<ac:image><ri:attachment ri:filename="pipeline.png" /></ac:image>' + macro +
  `<h2>Private notes</h2><p><ac:inline-comment-marker ac:ref="protect">${excluded}</ac:inline-comment-marker></p>`;
const spaces = [{ key: 'OPS', name: 'Operations' }, { key: 'LAB', name: 'Lab' }, { key: 'EU', name: 'Operations Europe' }];
type RecordPage = { id: string; title: string; space: string; parent: string; version: number; storage: string; view: string };
type Recorded = { method: string; path: string; query: Record<string, string>; body: string };
const png = readFileSync(new URL('./pipeline.png', import.meta.url));

export async function simulator(context = '/confluence') {
  const pages = new Map<string, RecordPage>();
  const requests: Recorded[] = [];
  const faults = {
    next: 0, write: 0, drop: false, dropAfter: false, malformed: false, redirect: '', image: 0, imageType: 'image/png',
    imageBytes: png, pageSize: 1, account: 'Taylor Chen',
  };
  const add = (id: string, title: string, storage: string, parent = '', space = 'OPS', view = storage, version = 1) =>
    pages.set(id, { id, title, space, parent, version, storage, view });
  const reset = () => {
    pages.clear();
    requests.length = 0;
    const view = intro + original + `<p><img src="${context}/download/attachments/10/pipeline.png?version=1" alt="Deployment pipeline"></p>` +
      `<div class="conf-macro" data-macro-name="team-calendar">interactive content</div><h2>Private notes</h2><p>${excluded}</p>`;
    add('10', 'Deployment guide', guide, '', 'OPS', view, 12);
    add('11', 'Service guide', `<p><a href="${context}/pages/viewpage.action?pageId=10">Deployment guide</a></p>`);
    add('12', 'Release guide', '<p>Release steps</p>', '10');
    add('13', 'Health checks', '<h2>Checks</h2><p>Probe the API.</p>', '12');
    add('14', 'Large guide', '<h2>Overview</h2><p>Intro only.</p><h2>Logs</h2><p>' + 'Trace 0284. '.repeat(2900) + 'END-LARGE</p>', '10');
    add('15', 'Repeated headings', '<h2>Same</h2><p>Duplicate.</p><h2>Same</h2><p>Duplicate.</p>', '', 'LAB');
    add('16', 'Lab guide', '<h2>Plan</h2><p>Plan the test.</p><h3>Scope</h3><p>Lab only.</p><h2>Other</h2><p>Keep.</p>', '', 'LAB');
  };
  reset();
  const ref = (p: RecordPage) => ({ id: p.id, title: p.title, type: 'page', status: 'current', space: spaces.find(s => s.key === p.space) });
  const full = (p: RecordPage) => {
    const ancestors = [];
    for (let a = pages.get(p.parent); a; a = pages.get(a.parent)) ancestors.unshift(ref(a));
    return { ...ref(p), ancestors, version: { number: p.version }, body: {
      storage: { representation: 'storage', value: p.storage }, view: { representation: 'view', value: p.view },
    } };
  };
  let token = '';
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    const query = Object.fromEntries(url.searchParams);
    const method = req.method!;
    let body = '';
    for await (const chunk of req) body += chunk;
    const path = url.pathname.slice(context.length);
    requests.push({ path, method, query, body });
    const send = (status: number, obj: unknown = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (!url.pathname.startsWith(context + '/')) return send(404);
    if (req.headers.authorization !== `Bearer ${token}`) return send(401);
    if (faults.redirect) {
      res.setHeader('location', faults.redirect);
      return send(302);
    }
    if (faults.next) {
      const code = faults.next;
      faults.next = 0;
      return send(code, { message: `sensitive error: ${token}` });
    }
    const batch = (items: unknown[]) => {
      const start = Number(query.start || 0);
      const limit = Math.min(faults.pageSize, Number(query.limit || 25));
      const results = items.slice(start, start + limit);
      send(200, { results, start, limit, size: results.length, _links: start + limit < items.length ? { next: `${url.pathname}?start=${start + limit}` } : {} });
    };
    const api = path.replace(/^\/rest\/api(?=\/)/, '');
    const id = /^\/content\/(\d+)$/.exec(api)?.[1];
    const page = id && pages.get(id);
    const all = [...pages.values()];
    if (method === 'GET' && path === '/download/attachments/10/pipeline.png') {
      if (faults.image) return send(faults.image);
      res.writeHead(200, { 'Content-Type': faults.imageType });
      return res.end(faults.imageBytes);
    }
    if (path === api) return send(404);
    if (method === 'GET') {
      if (api === '/user/current') return send(200, { type: 'known', userKey: faults.account, displayName: faults.account });
      if (api === '/space') return batch(spaces);
      if (api === '/search' && query.expand === 'space') {
        const cql = /^type = space AND \(space\.title ~ "((?:[^"\\]|\\.)*)"(?: OR space\.key = "([~\w.-]+)")?\)$/.exec(query.cql);
        if (!cql) return send(400);
        const term = cql[1].replace(/\\(.)/g, '$1').toLowerCase();
        return batch(spaces.filter(s => s.key === cql[2] || (term.endsWith('*')
          ? s.name.toLowerCase().startsWith(term.slice(0, -1)) : s.name.toLowerCase() === term))
          .map(s => s.key === 'LAB' ? { entity: s } : { space: s }));
      }
      if (id) return page && query.status === 'current' ? send(200, full(page)) : send(404);
      const roots = /^\/space\/([^/]+)\/content\/page$/.exec(api);
      if (roots && query.depth === 'root') return batch(all.filter(p => p.space === roots[1] && !p.parent).map(ref));
      const child = /^\/content\/(\d+)\/child\/page$/.exec(api);
      if (child) return batch(all.filter(p => p.parent === child[1]).map(ref));
      if (api === '/content/search') {
        const cql = /^type = page(?: AND space = "((?:[^"\\]|\\.)*)")? AND text ~ "((?:[^"\\]|\\.)*)"$/.exec(query.cql);
        if (!cql) return send(400);
        const term = cql[2].replace(/\\(.)/g, '$1').toLowerCase();
        return batch(all.filter(p => (!cql[1] || p.space === cql[1]) && `${p.title} ${p.view}`.toLowerCase().includes(term)).map(ref));
      }
      if (api === '/content' && query.title && query.spaceKey) return batch(all.filter(p => p.title === query.title && p.space === query.spaceKey).map(ref));
    }
    if ((method === 'PUT' && page) || (method === 'POST' && api === '/content')) {
      if (faults.write) return send(faults.write);
      if (faults.drop) return res.destroy();
      const data = JSON.parse(body);
      const storage = data.body?.storage?.value;
      if (data.type !== 'page' || !storage || data.body.storage.representation !== 'storage' || data.status !== 'current') return send(400);
      let written: RecordPage;
      if (page) {
        if (query.conflictPolicy !== 'abort' || data.version.number !== page.version + 1 || data.title !== page.title) return send(409);
        if (!page.storage.includes(original) || storage !== page.storage.replace(original, replacement)) return send(400);
        page.version++;
        page.storage = storage;
        page.view = page.view.replace(original, replacement);
        written = page;
      } else {
        const parent = pages.get(data.ancestors?.[0]?.id);
        if (!parent || parent.space !== data.space.key || all.some(p => p.title === data.title && p.space === parent.space)) return send(400);
        if (storage !== rich) return send(400);
        const newId = String(100 + pages.size);
        add(newId, data.title, storage, parent.id, parent.space, '<h2>Checklist</h2><div class="panel">Before deploying</div><p>Ready</p><pre>echo "Ready"</pre>');
        written = pages.get(newId)!;
      }
      if (faults.dropAfter) return res.destroy();
      if (faults.malformed) return send(200, {});
      return send(200, full(written));
    }
    return send(404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  token = `loopback:${port}:${randomUUID()}`;
  return {
    site: `http://127.0.0.1:${port}${context}`, token, pages, requests, reset, faults,
    writes: () => requests.filter(r => r.method !== 'GET'),
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
