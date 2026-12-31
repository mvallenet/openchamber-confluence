import { request as http } from 'node:http';
import { request as https } from 'node:https';
import * as tls from 'node:tls';
import { randomUUID } from 'node:crypto';
import type { Batch, Page, Ref, Space } from '../shared.ts';
import { Problem, check, pageId, text } from './errors.ts';
import { sanitize, type View } from './view.ts';

export type Snapshot = { page: Page; storage: string; view: View };
const badSite = 'Set the HTTPS site URL including its context path, without credentials, query or fragment.';
const invalid = 'Unexpected Confluence response. Check the site URL and access.';
const network = 'Cannot reach Confluence. Check your network, VPN and trusted certificates.';
const tlsOptions = typeof tls.getCACertificates === 'function' ?
  { ca: [...tls.getCACertificates('default'), ...tls.getCACertificates('system')] } : {};

export function destination(raw: string, pat: string) {
  check(raw && pat && !/[\s\x00-\x1f]/.test(pat), 'Set the site URL and personal access token in Settings → Extensions → Confluence.');
  check(/^https?:\/\/[^/?#\\@\s]+(?:\/[\w.~!-]+)*\/?$/.test(raw) && !/\/\.{1,2}(?:\/|$)/.test(raw), badSite);
  let url: URL;
  try { url = new URL(raw); } catch { throw new Problem(badSite); }
  // Only a disposable, port-bound loopback credential can ever travel over HTTP.
  if (url.protocol !== 'https:') check(url.hostname === '127.0.0.1' && url.port && raw.startsWith(`http://127.0.0.1:${url.port}`) &&
    pat.startsWith(`loopback:${url.port}:`) && /^loopback:\d+:[a-f0-9-]{36}$/.test(pat), badSite);
  return url.href.replace(/\/$/, '');
}

function failure(status: number) {
  const messages: Record<number, string> = {
    400: 'Confluence rejected this request. Check the title, content and destination.',
    401: 'Token invalid or expired. Enter a new personal access token in Settings.',
    403: 'Access denied. Check your Confluence permissions.',
    404: 'Page or space missing, restricted, or site URL incorrect.',
    409: 'Version conflict. Refresh and start a fresh request.',
    429: 'Confluence rate limit reached. Try again later.',
  };
  return new Problem(messages[status] || (status >= 300 && status < 400 ?
    'Confluence redirected the request. Check the canonical site URL and sign-in.' : 'Confluence is unavailable.'), status);
}

function format(data: Buffer) {
  if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (data.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (/^GIF8[79]a$/.test(data.subarray(0, 6).toString())) return 'image/gif';
  if (data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return '';
}

export function ref(row: Ref): Ref {
  return { id: pageId(row.id), title: text(row.title) };
}
export function space(row: Space): Space {
  return { key: spaceKey(row.key), name: text(row.name) };
}
const validKey = (key: string) => /^~?[\w.-]{1,255}$/.test(key) && key !== '.' && key !== '..';
function spaceKey(key: unknown): string {
  check(typeof key === 'string' && validKey(key), 'Invalid space key.');
  return key;
}
const quote = (s: string) => `"${s.replace(/["\\]/g, '\\$&').replace(/[\r\n\t]/g, ' ')}"`;

export class Site {
  url: string;
  #pat: string;
  constructor(raw: string, pat: string) {
    this.url = destination(raw, pat);
    this.#pat = pat;
  }

  // A fresh socket per call precludes connection-pool retries. Never follow a Location header.
  async #fetch(path: string, method: string, body?: unknown, image = false) {
    const url = new URL(this.url + path);
    check(url.href.startsWith(this.url + '/'));
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const limit = image ? 4_000_000 : 12_000_000;
    const request = url.protocol === 'https:' ? https : http;
    try {
      return await new Promise<{ data: Buffer; type: string }>((resolve, reject) => {
        const req = request(url, {
          ...tlsOptions, agent: false, method, signal: AbortSignal.timeout(10_000),
          headers: { authorization: `Bearer ${this.#pat}`, accept: image ? 'image/*' : 'application/json',
            ...(payload && { 'content-type': 'application/json', 'content-length': payload.length }) },
        }, res => {
          const status = res.statusCode || 500;
          if (status < 200 || status >= 300) {
            reject(failure(status));
            res.destroy();
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          const tooBig = () => {
            reject(new Problem('Confluence content exceeds the local size limit.', 413));
            res.destroy();
          };
          if (Number(res.headers['content-length']) > limit) return tooBig();
          res.on('data', chunk => {
            size += chunk.length;
            if (size > limit) return tooBig();
            chunks.push(chunk);
          });
          res.on('error', reject);
          res.on('end', () => resolve({ data: Buffer.concat(chunks), type: (res.headers['content-type'] || '').split(';')[0].trim().toLowerCase() }));
        });
        req.on('error', reject);
        req.end(payload);
      });
    } catch (e) {
      if (e instanceof Problem) throw e;
      throw new Problem(network, 503);
    }
  }

  async #api(path: string, query: Record<string, string> = {}, method = 'GET', body?: unknown) {
    const { data, type } = await this.#fetch(`/rest/api${path}?${new URLSearchParams(query)}`, method, body);
    if (type !== 'application/json' || data.includes(this.#pat)) throw new Problem(invalid, 502);
    try { return JSON.parse(data.toString('utf8')); } catch { throw new Problem(invalid, 502); }
  }

  async account() {
    const user = await this.#api('/user/current');
    check(user?.type === 'known', 'Sign in with a valid personal access token.');
    // The 10.2.19 Person schema guarantees no userKey; the connection is also bound to the PAT.
    const identity = user.userKey || user.username;
    return { key: text(identity || user.displayName), account: text(user.displayName || user.username), stable: !!identity };
  }

  async #batch<T>(path: string, query: Record<string, string>, start: number, map: (r: never) => T): Promise<Batch<T>> {
    check(Number.isSafeInteger(start) && start >= 0);
    const data = await this.#api(path, { ...query, start: String(start), limit: '25' });
    check(Array.isArray(data?.results), invalid);
    const items: T[] = data.results.map(map);
    return { items, next: data._links?.next && items.length ? start + items.length : null };
  }
  spaces(start: number, term?: string) {
    if (!term) return this.#batch('/space', { status: 'current' }, start, space);
    const name = /^[\p{L}\d]+$/u.test(term) ? term + '*' : term;
    const key = validKey(term) ? ` OR space.key = ${quote(term.toUpperCase())}` : '';
    const cql = `type = space AND (space.title ~ ${quote(name)}${key})`;
    return this.#batch('/search', { cql, expand: 'space' }, start, (row: { space?: Space; entity?: Space }) => {
      const match = row.space ?? row.entity;
      check(match, invalid);
      return space(match);
    });
  }
  roots(key: string, start: number) {
    return this.#batch(`/space/${encodeURIComponent(spaceKey(key))}/content/page`, { depth: 'root' }, start, ref);
  }
  children(parent: string, start: number) {
    return this.#batch(`/content/${pageId(parent)}/child/page`, {}, start, ref);
  }
  search(term: string, key: string, start: number) {
    const cql = `type = page${key ? ' AND space = ' + quote(spaceKey(key)) : ''} AND text ~ ${quote(text(term, 300))}`;
    return this.#batch('/content/search', { cql }, start, ref);
  }
  async find(key: string, title: string) {
    const batch = await this.#batch('/content', { type: 'page', status: 'current', spaceKey: spaceKey(key), title: text(title) }, 0, ref);
    check(!batch.next && batch.items.length <= 1, 'The page title is ambiguous.');
    return batch.items[0]?.id;
  }
  async read(id: string): Promise<Snapshot> {
    const data = await this.#api(`/content/${pageId(id)}`, { status: 'current', expand: 'version,ancestors,space,body.storage,body.view' });
    check(data?.id === id && data.type === 'page' && data.status === 'current' &&
      Number.isSafeInteger(data.version?.number) && data.version.number > 0 && Array.isArray(data.ancestors) &&
      typeof data.body?.storage?.value === 'string' && typeof data.body?.view?.value === 'string', invalid);
    const view = sanitize(data.body.view.value, this.url);
    const page: Page = {
      ...ref(data), snapshot: randomUUID(), space: space(data.space), ancestors: data.ancestors.map(ref),
      version: data.version.number, url: `${this.url}/pages/viewpage.action?pageId=${id}`, html: view.html,
    };
    return { page, storage: data.body.storage.value, view };
  }
  async image(snapshot: Snapshot, key: number) {
    check(Number.isInteger(key) && snapshot.view.images[key]);
    const { data, type } = await this.#fetch(snapshot.view.images[key], 'GET', undefined, true);
    check(type && format(data) === type, 'Unsupported or invalid attachment.');
    return { type, base64: data.toString('base64') };
  }
  async write(page: Page, title: string, complete: string, create: boolean) {
    const body = { type: 'page', status: 'current', title, body: { storage: { representation: 'storage', value: complete } } };
    const data = create ?
      await this.#api('/content', {}, 'POST', { ...body, space: { key: page.space.key }, ancestors: [{ id: page.id }] }) :
      await this.#api(`/content/${page.id}`, { conflictPolicy: 'abort' }, 'PUT', { ...body, version: { number: page.version + 1 } });
    try { return pageId(data?.id); } catch { throw new Problem(invalid, 502); }
  }
}
