import { isGuestMessageItem, type GuestItem } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { favoriteId, type Batch, type Connection, type Favorite, type Page, type Ref, type Review, type Space } from '../shared.ts';
import { parseReply } from './chat.ts';
import { showReview } from './review.ts';
import { capture, shareDialog } from './share.ts';
import { button, call, current, dialog, documentView, el, footer, host, main, notice, popup, report, reset, row, selection } from './ui.ts';

const nav = document.querySelector('nav')!;
let site = '';
let history: string[] = [];
let position = -1;
let revision = 0;
let reading: { page: Page; article: HTMLElement } | undefined;
let opening: Promise<void> | undefined;
let reviewing = false;
let delivered = '';

function navigate() {
  revision++;
  reading = undefined;
  reviewing = false;
  reset();
  const back = button('←', () => go(position - 1));
  const forward = button('→', () => go(position + 1));
  back.disabled = position <= 0;
  forward.disabled = position >= history.length - 1;
  back.setAttribute('aria-label', 'Back');
  forward.setAttribute('aria-label', 'Forward');
  nav.replaceChildren(back, forward, button('Spaces', browse), button('Favorites', favorites),
    button('Search', () => browse(true)), button('Settings', settings, 'end'));
}

function settings() {
  const c = current.connection!;
  popup('Confluence settings', el('p', c.account), el('p', c.site, 'muted'),
    el('p', 'Change the site URL, token or sharing defaults in Settings → Extensions → Confluence.'),
    row(button('Reconnect', () => setup()), button('Reset sharing consent', async () => {
      await call('/consent', { remember: false });
      dialog.close();
      notice('You will be asked again for annotations and edit requests.');
    }), button('Close', () => dialog.close())));
}

function setup(message = '') {
  revision++;
  reset();
  reviewing = false;
  reading = undefined;
  current.connection = undefined;
  history = [];
  position = -1;
  nav.replaceChildren(el('strong', 'Confluence'));
  main.append(el('h1', 'Connect to Data Center'),
    el('p', 'Set your site URL and personal access token in Settings → Extensions → Confluence.'),
    el('p', /[@?#]/.test(site) ? 'Remove credentials, query and fragment from the site URL.' : site || 'Site not configured', 'meta'),
    button('Connect', () => connect(true), 'primary'));
  if (message) notice(message, 'error');
}

async function connect(explicit: boolean) {
  const seq = revision;
  try {
    const connection = await call<Connection>(explicit ? '/connect' : '/status', { site });
    if (seq !== revision) return;
    current.connection = connection;
    browse();
  } catch (e) {
    if (seq === revision && explicit) report(e);
  }
}

function list<T>(box: HTMLElement, path: string, args: object, render: (item: T) => HTMLElement) {
  async function load(start: number) {
    const loading = el('small', 'Loading…');
    box.append(loading);
    try {
      const { items, next } = await call<Batch<T>>(path, { ...args, start });
      if (!loading.isConnected) return;
      loading.remove();
      for (const item of items) box.append(render(item));
      if (!start && !items.length) box.append(el('small', 'No results'));
      if (next !== null) {
        const more = button('Load more', () => { more.remove(); return load(next); }, 'plain wide');
        box.append(more);
      }
    } catch (e) {
      if (loading.isConnected) {
        loading.replaceWith(button('Retry', () => { box.replaceChildren(); return load(0); }));
        report(e);
      }
    }
  }
  return load(0);
}
function star(item: Favorite) {
  const c = current.connection!;
  const id = favoriteId(item);
  const name = 'key' in item ? item.name : item.title;
  const b = button('', async () => {
    const saved = !c.favorites[id];
    await call('/favorite', { item, saved });
    if (saved) c.favorites[id] = item;
    else delete c.favorites[id];
    for (const other of main.querySelectorAll<HTMLButtonElement>('.star')) {
      if (other.dataset.favorite === id) update(other);
    }
    updateFavorites(item, saved);
  }, 'plain star');
  function update(control: HTMLButtonElement) {
    const saved = !!c.favorites[id];
    control.textContent = saved ? '★' : '☆';
    control.title = saved ? `Remove ${name} from favorites` : `Add ${name} to favorites`;
    control.setAttribute('aria-pressed', String(saved));
  }
  b.dataset.favorite = id;
  b.setAttribute('aria-label', `Favorite ${name}`);
  update(b);
  return b;
}

function favorites() {
  navigate();
  const list = el('div', '', 'favorites');
  list.append(el('p', 'Select the star beside a space or page to save it here.', 'muted'));
  for (const title of ['Spaces', 'Pages']) {
    const group = el('section', '', title.toLowerCase());
    group.append(el('h2', title));
    list.append(group);
  }
  main.append(el('h1', 'Favorites'), list);
  for (const item of Object.values(current.connection!.favorites)) updateFavorites(item, true);
}

// Keep expanded spaces open when a child page is starred.
function updateFavorites(item: Favorite, saved: boolean) {
  const group = main.querySelector('key' in item ? '.favorites .spaces' : '.favorites .pages');
  if (!group) return;
  const id = favoriteId(item);
  const existing = document.getElementById(id);
  if (!saved) existing?.remove();
  else if (!existing) {
    const entry = 'key' in item ? branch(item) : link(item);
    entry.id = id;
    group.append(entry);
  }
}

function link(p: Ref) {
  const item = el('div', '', 'item');
  item.append(button(p.title, () => open({ id: p.id }), 'plain wide'), star(p));
  return item;
}
function branch(item: Favorite): HTMLElement {
  const space = 'key' in item;
  const box = el('div');
  const children = el('div', '', 'tree');
  children.hidden = true;
  const name = space ? item.name : item.title;
  const toggle = button('›', async () => {
    children.hidden = !children.hidden;
    toggle.setAttribute('aria-expanded', String(!children.hidden));
    toggle.firstChild!.textContent = children.hidden ? '›' : '⌄';
    if (children.hidden || children.childElementCount) return;
    if (space) await list<Ref>(children, '/roots', { space: item.key }, branch);
    else await list<Ref>(children, '/children', { parent: item.id }, branch);
  }, space ? 'plain wide' : 'plain toggle');
  if (space) toggle.append(`  ${name} `, el('small', item.key));
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-label', space ? name : `Children of ${name}`);
  const itemRow = space ? el('div', '', 'item') : link(item);
  itemRow.prepend(toggle);
  if (space) itemRow.append(star(item));
  box.append(itemRow, children);
  return box;
}
function browse(focus = false) {
  navigate();
  const c = current.connection!;
  const search = el('input');
  search.type = 'search';
  search.maxLength = 300;
  search.placeholder = 'Search spaces and pages';
  search.setAttribute('aria-label', search.placeholder);
  const spaces = el('select');
  spaces.setAttribute('aria-label', 'Search scope');
  spaces.add(new Option('All spaces', ''));
  function addSpace(s: Space) {
    if (![...spaces.options].some(o => o.value === s.key)) spaces.add(new Option(s.name, s.key));
  }
  function showSpace(s: Space) {
    addSpace(s);
    return branch(s);
  }
  for (const item of Object.values(c.favorites)) if ('key' in item) addSpace(item);
  const home = el('div');
  const results = el('section');
  results.hidden = true;
  const clear = () => {
    results.replaceChildren();
    results.hidden = true;
    home.hidden = false;
  };
  const run = async () => {
    const term = search.value.trim();
    clear();
    if (!term) return;
    home.hidden = true;
    results.hidden = false;
    const pages = el('div');
    if (!spaces.value) {
      const matches = el('div');
      results.append(el('h2', 'Spaces'), matches);
      void list<Space>(matches, '/spaces', { term }, showSpace);
    }
    results.append(el('h2', 'Pages'), pages);
    await list<Ref>(pages, '/search', { term, space: spaces.value }, link);
  };
  search.onkeydown = event => { if (event.key === 'Enter') void run(); };
  search.oninput = clear;
  spaces.onchange = () => {
    search.placeholder = spaces.value ? 'Search pages in this space' : 'Search spaces and pages';
    search.setAttribute('aria-label', search.placeholder);
    clear();
  };
  const form = row(search, spaces, button('Find', run));
  form.classList.add('search');
  main.append(form, results, home);
  if (c.recent.length) home.append(el('h2', 'Recent pages'), ...c.recent.map(link));
  const tree = el('div');
  home.append(el('h2', 'Spaces'), tree, el('p', c.account, 'meta'));
  void list<Space>(tree, '/spaces', {}, showSpace);
  if (focus) search.focus();
}

async function go(index: number) {
  if (index >= 0 && index < history.length) await open({ id: history[index] }, index);
}
async function open(ref: { id: string } | { space: string; title: string }, index?: number) {
  const seq = ++revision;
  notice('Loading page…');
  const page = await call<Page>('/page', ref);
  if (seq === revision) showPage(page, index);
}
function showPage(page: Page, index?: number) {
  if (index !== undefined) position = index;
  else if (history[position] !== page.id) {
    history.splice(++position, Infinity, page.id);
  }
  const c = current.connection!;
  c.recent = [{ id: page.id, title: page.title }, ...c.recent.filter(p => p.id !== page.id)].slice(0, 10);
  navigate();
  const crumbs = el('div', '', 'crumbs');
  crumbs.append(button(page.space.name, browse, 'plain'), star(page.space));
  for (const a of page.ancestors) crumbs.append(' / ', button(a.title, () => open({ id: a.id }), 'plain'));
  const article = documentView(page.html, page.snapshot);
  const external = button('Open in Confluence', () => host.openUrl(page.url), 'plain');
  const refresh = button('Refresh', () => open({ id: page.id }), 'plain end');
  const meta = row(el('span', `Version ${page.version}`), external, refresh);
  meta.classList.add('meta');
  const title = el('div', '', 'item');
  title.append(el('h1', page.title, 'wide'), star({ id: page.id, title: page.title }));
  main.append(crumbs, title, meta, article);
  footer.append(button('Add page to chat', () => shareDialog(page, article, 'share')),
    button('Ask agent to edit', () => shareDialog(page, article, 'edit'), 'primary'));
  reading = { page, article };
}

async function selected(item: GuestItem | null) {
  if (!item) delivered = '';
  if (!item || !isGuestMessageItem(item) || item.action !== 'review' || item.role !== 'assistant') return;
  // OpenChamber pushes the current item with both ready and item, including theme updates.
  const key = `${item.sessionId}:${item.messageId}:${item.text.length}`;
  if (delivered === key) return;
  delivered = key;
  await opening;
  if (delivered !== key) return;
  if (!current.connection) throw new Error('Connect and start a fresh request from the page.');
  if (reviewing) browse();
  if (!item.directory || item.directory !== current.directory || item.sessionId !== current.sessionId)
    throw new Error('Open the reply in its original project and chat.');
  const ctx = { sessionId: item.sessionId, directory: item.directory };
  const seq = ++revision;
  const result = await call<Review>('/review', { ...ctx, messageId: item.messageId, proposal: parseReply(item.text) });
  if (seq !== revision || delivered !== key || ctx.sessionId !== current.sessionId || ctx.directory !== current.directory) return;
  reading = undefined;
  reviewing = true;
  nav.replaceChildren(el('strong', 'Review in Confluence'));
  showReview(result, ctx, showPage, async id => {
    try { await open({ id }); }
    catch (e) { browse(); throw e; }
  });
}

main.onclick = event => {
  const a = (event.target as Element).closest('a');
  if (!a) return;
  event.preventDefault();
  const { page, space, title, external } = a.dataset;
  if (external) void host.openUrl(external).catch(report);
  else if (!reviewing) {
    if (page) void open({ id: page }).catch(report);
    else if (space && title) void open({ space, title }).catch(report);
  }
};
document.onselectionchange = () => {
  if (reading && !selection.contains(document.activeElement)) capture(reading.page, reading.article);
};
selection.onmousedown = e => e.preventDefault();
main.onscroll = () => { selection.hidden = true; };
document.onkeydown = e => { if (e.key === 'Escape') selection.hidden = true; };
function changeChat() {
  delivered = '';
  dialog.close();
  selection.hidden = true;
  if (reviewing && current.connection) browse();
}
host.onReady(ctx => {
  applyHostReady(ctx, document.documentElement);
  current.bytes = !!ctx.features?.serviceBytes;
});
host.onDirectory(directory => {
  if (current.directory !== (directory || '')) changeChat();
  current.directory = directory || '';
});
host.onSession(session => {
  if (current.sessionId !== (session?.id || '')) changeChat();
  current.sessionId = session?.id || '';
});
host.onSettings(settings => {
  const next = settings.site?.trim() || '';
  if (site !== next || !nav.childElementCount) {
    site = next;
    setup();
    if (site) opening = connect(false);
  } else if (settings['reset-consent'] === 'true' && current.connection) {
    void call('/consent', { remember: false }).catch(report);
  }
});
host.onItem(item => { void selected(item).catch(report); });
