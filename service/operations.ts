import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { favoriteId, type Connection, type Context, type Favorite, type Ref, type Review, type Target } from '../shared.ts';
import { check, Problem, text } from './errors.ts';
import { ref, Site, type Snapshot, space } from './site.ts';
import { candidate, locate, type Range } from './storage.ts';

type Settings = Record<string, string>;
type State = {
  pins: Record<string, string>;
  favorites?: Record<string, Connection['favorites']>;
  active?: { id: string; fingerprint: string; user: string; remembered: boolean; recent: Ref[] };
};
type Edit = {
  context: Context; base: Snapshot; range?: Range; expires: number;
  review?: { id: string; title: string; complete: string; messageId: string };
};
type Input = Record<string, unknown>;
const stale = 'This page or its destination changed. Refresh and start a fresh request.';
const lost = 'Request expired, used or unavailable. Open the page and start a fresh request.';
const reconnect = 'Connection changed. Reconnect in the Confluence panel.';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function scope(input: Input) {
  return { directory: text(input.directory, 4096), sessionId: text(input.sessionId) };
}
function sameScope(ctx: Context, input: Input) {
  check(ctx.directory === input.directory && ctx.sessionId === input.sessionId, 'This request belongs to a different project or chat.');
}
function exact(input: Input, keys: string[]) {
  check(Object.keys(input).every(k => keys.includes(k)), 'Unexpected fields. The destination and reviewed change cannot be overridden.');
}
function sameBase(a: Snapshot, b: Snapshot) {
  const p = a.page, q = b.page;
  return p.id === q.id && p.version === q.version && p.title === q.title && p.space.key === q.space.key &&
    JSON.stringify(p.ancestors.map(r => r.id)) === JSON.stringify(q.ancestors.map(r => r.id)) && a.storage === b.storage;
}

export function operations(dataDir: string, readSettings: () => Promise<Settings>) {
  const file = join(dataDir, 'connection.json');
  const state: State = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { pins: {} };
  const snapshots = new Map<string, Snapshot>();
  const edits = new Map<string, Edit>();
  const save = (next = state) => {
    writeFileSync(file + '.new', JSON.stringify(next), { mode: 0o600 });
    renameSync(file + '.new', file);
  };
  function clear() {
    edits.clear();
    snapshots.clear();
    delete state.active;
    save();
  }
  function client(settings: Settings) {
    const site = new Site(settings.site?.trim(), settings.pat);
    const fingerprint = digest(settings.pat);
    const pin = state.pins[fingerprint];
    if (pin && pin !== digest(site.url)) {
      clear();
      throw new Problem('This token is pinned to another site or context path. Configure a new token and reconnect.');
    }
    if (state.active && state.active.fingerprint !== fingerprint) clear();
    if (settings['reset-consent'] === 'true' && state.active?.remembered) {
      state.active.remembered = false;
      save();
    }
    return { site, fingerprint };
  }
  function remember(snap: Snapshot, active: NonNullable<State['active']>) {
    check(state.active === active, reconnect);
    const { id, title, snapshot } = snap.page;
    snapshots.set(snapshot, snap);
    if (snapshots.size > 12) snapshots.delete(snapshots.keys().next().value!);
    active.recent = [{ id, title }, ...active.recent.filter(r => r.id !== id)].slice(0, 10);
    save();
    return snap.page;
  }
  function makeRequest(ctx: Context, base: Snapshot, range?: Range) {
    const requestId = randomUUID();
    if (edits.size >= 24) edits.delete(edits.keys().next().value!);
    edits.set(requestId, { context: ctx, base, range, expires: Date.now() + 30 * 60_000 });
    return { requestId };
  }
  return async (path: string, input: Input) => {
    for (const [id, edit] of edits) if (edit.expires <= Date.now()) edits.delete(id);
    const settings = await readSettings();
    const { site, fingerprint } = client(settings);
    const alwaysAsk = settings['reset-consent'] === 'true';
    const active = state.active;
    // Display names alone can belong to multiple accounts. In that case also bind to the token.
    const owner = (user: { key: string; stable: boolean }) =>
      digest(JSON.stringify([site.url, user.key, user.stable ? null : fingerprint]));
    if (path === '/connect' || path === '/status') {
      if (!active && path !== '/connect') throw new Problem('Confirm the site and connect to Confluence.');
      check(settings.site.trim() === input.site, reconnect);
      if (!state.pins[fingerprint]) {
        state.pins[fingerprint] = digest(site.url);
        save();
      }
      const user = await site.account();
      const { key, account } = user;
      check(client(await readSettings()).fingerprint === fingerprint && state.active === active, reconnect);
      if (!active || active.user !== key) {
        clear();
        if (path !== '/connect') throw new Problem(reconnect);
        state.active = { id: randomUUID(), fingerprint, user: key, remembered: false, recent: [] };
        save();
      }
      const favorites = state.favorites?.[owner(user)] ?? {};
      return { id: state.active!.id, account, site: site.url, recent: state.active!.recent, favorites, alwaysAsk } satisfies Connection;
    }
    check(active && active.id === input.connection, reconnect);
    const verify = async () => {
      const user = await site.account();
      if (user.key !== active.user && state.active === active) clear();
      check(client(await readSettings()).fingerprint === fingerprint && state.active === active, reconnect);
      return user;
    };
    const snapshot = () => {
      const snap = snapshots.get(text(input.snapshot));
      check(snap, 'This page snapshot is unavailable. Reopen the page.');
      return snap;
    };
    const start = (input.start ?? 0) as number;
    switch (path) {
      case '/spaces': return site.spaces(start, input.term === undefined ? undefined : text(input.term, 300).trim());
      case '/favorite': {
        exact(input, ['connection', 'item', 'saved']);
        const item = input.item as Favorite;
        check(item && typeof item === 'object' && !Array.isArray(item) && typeof input.saved === 'boolean');
        exact(item, 'key' in item ? ['key', 'name'] : ['id', 'title']);
        const entry = 'key' in item ? space(item) : ref(item);
        const user = owner(await verify());
        const favorites = { ...state.favorites?.[user] };
        if (input.saved) favorites[favoriteId(entry)] = entry;
        else delete favorites[favoriteId(entry)];
        const next = { ...state.favorites, [user]: favorites };
        save({ ...state, favorites: next });
        state.favorites = next;
        return {};
      }
      case '/roots': return site.roots(text(input.space), start);
      case '/children': return site.children(text(input.parent), start);
      case '/search': return site.search(text(input.term), input.space ? text(input.space) : '', start);
      case '/page': {
        const id = input.id ? text(input.id) : await site.find(text(input.space), text(input.title));
        check(id, 'Page missing or restricted.');
        return remember(await site.read(id), active);
      }
      case '/image': return site.image(snapshot(), input.key as number);
      case '/consent': {
        await verify();
        const ask = (await readSettings())['reset-consent'] === 'true';
        if (input.remember === false || (input.remember === true && !ask)) {
          active.remembered = input.remember;
          save();
        }
        return { ask: ask || !active.remembered, alwaysAsk: ask };
      }
      case '/edit': {
        const snap = snapshot();
        const target = input.target as Target;
        check(target && typeof target === 'object');
        await verify();
        if (target.kind === 'child') return makeRequest(scope(input), snap);
        text(target.text, 200_000);
        return makeRequest(scope(input), snap, locate(snap.storage, snap.view, target));
      }
      case '/review': {
        exact(input, ['connection', 'directory', 'sessionId', 'messageId', 'proposal']);
        const proposal = input.proposal as Input;
        check(proposal && typeof proposal === 'object' && !Array.isArray(proposal));
        const edit = edits.get(text(proposal.requestId));
        check(edit, lost);
        sameScope(edit.context, input);
        const create = !edit.range;
        exact(proposal, create ? ['requestId', 'storage', 'title'] : ['requestId', 'storage']);
        const { page, storage, view } = edit.base;
        const title = create ? text(proposal.title, 255) : page.title;
        check(title === title.trim() && !/[\r\n\t]/.test(title), 'Invalid page title.');
        const after = text(proposal.storage, 199_999);
        const { complete, preview, before } = candidate(storage, view, site.url, edit.range, after);
        const messageId = text(input.messageId);
        // The frame can receive the opening item again after the host's ready handshake.
        const prior = edit.review;
        const reviewId = prior && prior.messageId === messageId && prior.title === title && prior.complete === complete ? prior.id : randomUUID();
        edit.review = { id: reviewId, title, complete, messageId };
        return { reviewId, page, title, create, before, after, preview } satisfies Review;
      }
      case '/discard':
      case '/revise':
      case '/publish': {
        exact(input, ['connection', 'directory', 'sessionId', 'reviewId']);
        const reviewId = text(input.reviewId);
        const entry = [...edits].find(([, e]) => e.review?.id === reviewId);
        check(entry, lost);
        const [requestId, edit] = entry;
        sameScope(edit.context, input);
        // Consume before the first await: two simultaneous approvals cannot both write.
        edits.delete(requestId);
        if (path === '/discard') return {};
        if (path === '/revise') return makeRequest(edit.context, edit.base, edit.range);
        const { title, complete } = edit.review!;
        const { page } = edit.base;
        const create = !edit.range;
        const latest = await site.read(page.id);
        if (!sameBase(edit.base, latest)) throw new Problem(stale, 409);
        if (create && await site.find(page.space.key, title)) throw new Problem('A page with this title already exists. Request a different title.', 409);
        await verify();
        let id: string | undefined;
        let uncertain = false;
        try {
          id = await site.write(page, title, complete, create);
        } catch (e) {
          if (e instanceof Problem && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 413) throw e;
          uncertain = true;
        }
        // Even a lost response may follow a committed write. Only reads are safe here.
        try {
          if (uncertain) id = create ? await site.find(page.space.key, title) : page.id;
          check(id && (create || id === page.id));
          const current = await site.read(id);
          const p = current.page;
          check(p.title === title && p.space.key === page.space.key && p.version === (create ? 1 : page.version + 1) &&
            (!create || p.ancestors.at(-1)?.id === page.id) && (!uncertain || current.storage === complete));
          return { page: remember(current, active), reconciled: uncertain };
        } catch {
          throw new Problem('Publication could not be confirmed. Check Confluence before making a fresh request. No write was retried.', 502);
        }
      }
      default: throw new Problem('Unknown operation.', 404);
    }
  };
}
