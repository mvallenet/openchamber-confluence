import type { Context, Page, Review } from '../shared.ts';
import { requestChanges } from './share.ts';
import { button, call, context, current, documentView, el, footer, main, notice, releaseImages, report, reset } from './ui.ts';

function changes({ before, after }: Review) {
  const tree = el('div');
  let start = 0, tail = 0;
  while (start < before.length && before[start] === after[start]) start++;
  if (start && /[\uD800-\uDBFF]/.test(before[start - 1])) start--;
  while (tail < Math.min(before.length, after.length) - start && before.at(-tail - 1) === after.at(-tail - 1)) tail++;
  if (tail && /[\uDC00-\uDFFF]/.test(before.at(-tail)!)) tail--;
  function diff(label: string, value: string, cls: string) {
    const end = value.length - tail;
    const code = el('pre', '', cls);
    code.append(value.slice(0, start), el('mark', value.slice(start, end)), value.slice(end));
    tree.append(el('strong', label), code);
  }
  if (before) diff('− Removed', before, 'removed');
  diff('+ Added', after, 'added');
  tree.append(el('p', 'Exact Confluence storage, including formatting and macro parameters.', 'muted'));
  return tree;
}

export function showReview(review: Review, ctx: Context, back: (page: Page) => void, refresh: (id: string) => Promise<void>) {
  reset();
  const { page, title, create, reviewId } = review;
  const connection = current.connection!;
  const where = [page.space.name, ...page.ancestors.map(p => p.title), ...(create ? [page.title] : [])].join(' / ');
  const tabs = el('div', '', 'tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Review');
  const panel = el('div');
  panel.setAttribute('role', 'tabpanel');
  panel.id = 'review-tab';
  panel.tabIndex = 0;
  main.append(el('div', (create ? 'New child in ' : '') + where, 'muted'), el('h1', title),
    el('div', `${create ? 'Parent' : 'Base'} version ${page.version} · ${connection.account}\n${connection.site}`, 'meta'), tabs, panel);
  const labels = ['Changes', 'Preview', 'Original'];
  const buttons = labels.map((label, index) => {
    const b = button(label, () => select(index));
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', panel.id);
    b.id = `tab-${index}`;
    b.onkeydown = event => {
      const next = { ArrowRight: (index + 1) % 3, ArrowLeft: (index + 2) % 3, Home: 0, End: 2 }[event.key];
      if (next !== undefined) {
        event.preventDefault();
        select(next);
        buttons[next].focus();
      }
    };
    return b;
  });
  tabs.append(...buttons);
  function select(index: number) {
    releaseImages();
    buttons.forEach((b, i) => {
      b.setAttribute('aria-selected', String(i === index));
      b.tabIndex = i === index ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', buttons[index].id);
    main.scrollTop = 0;
    if (index === 0) panel.replaceChildren(changes(review));
    if (index === 1) {
      panel.replaceChildren(el('small', 'Local approximation · macros and layouts may differ on the site.'), documentView(review.preview, page.snapshot));
      const changed = panel.querySelector('.changed');
      if (changed && changed.getBoundingClientRect().top > innerHeight - 100) changed.scrollIntoView({ block: 'center' });
    }
    if (index === 2) panel.replaceChildren(create ? el('p', 'New page. There is no previous version.') : documentView(page.html, page.snapshot));
  }
  select(0);
  buttons[0].focus();
  const valid = () => ctx.sessionId === current.sessionId && ctx.directory === current.directory && connection === current.connection;
  const payload = { reviewId, ...ctx };
  const disable = () => {
    footer.replaceChildren(button('Return to page', () => refresh(page.id)));
  };
  const publish = button('Publish', async () => {
    if (!valid()) throw new Error('Review this proposal in its original chat.');
    footer.replaceChildren(el('span', 'Publishing…'));
    try {
      const result = await call<{ page: Page; reconciled: boolean }>('/publish', payload);
      if (!valid()) return;
      back(result.page);
      notice(`${result.reconciled ? 'Confirmed' : 'Published'} version ${result.page.version} · ${result.page.title}`, 'success');
    } catch (e) {
      if (!valid()) return;
      disable();
      if (e instanceof Error && /changed|conflict/i.test(e.message)) await refresh(page.id).catch(() => {});
      report(e);
    }
  }, 'primary');
  footer.append(publish, button('Request changes', () => requestChanges(review, disable)), button('Discard', async () => {
    if (!valid()) return;
    footer.replaceChildren();
    try {
      await call('/discard', { ...context(), reviewId });
      if (valid()) back(page);
    } catch (e) { disable(); throw e; }
  }, 'plain end'));
}
