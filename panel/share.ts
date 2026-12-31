import type { Context, Page, Review, Target } from '../shared.ts';
import { MAX_INSERT } from '../shared.ts';
import { insertion, parts, replyFormat, source } from './chat.ts';
import { button, call, cancel, context, current, dialog, el, field, host, notice, popup, row, selection } from './ui.ts';

type Passage = { text: string; section: string; block: number; inline: boolean };
type Kind = 'selection' | 'section' | 'page';
const heading = 'h1,h2,h3,h4,h5,h6';
const scope = () => JSON.stringify([current.connection?.id, current.directory, current.sessionId]);
function ensure(original: string) {
  if (scope() !== original || !dialog.open) throw new Error('The active chat or connection changed. Reopen this action.');
}

async function append(chunks: string[], original: string) {
  const insert = insertion(chunks);
  async function resume() {
    ensure(original);
    const failure = await insert(async text => {
      ensure(original);
      await host.compose({ text, mode: 'append' });
      // The host has one pending-input slot. Give the composer a render before the next part.
      if (chunks.length > 1) await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    ensure(original);
    if (failure) {
      popup('Incomplete draft', el('p', failure), el('p', 'Stay in this chat and resume before sending.'),
        row(cancel(), button('Resume', resume, 'primary')));
      return;
    }
    dialog.close();
    notice(`Added ${chunks.length > 1 ? `${chunks.length} parts ` : ''}to the draft. Review it before sending.`, 'success');
  }
  await resume();
}

async function consent(kind: Kind | 'preview', action: (ctx: Context, original: string) => Promise<void>) {
  const original = scope();
  const preview = dialog.firstElementChild;
  const result = await call<{ ask: boolean; alwaysAsk: boolean }>('/consent');
  if (!dialog.open || dialog.firstElementChild !== preview) return;
  ensure(original);
  let busy = false;
  async function yes(remember = false) {
    if (busy) return;
    busy = true;
    try {
      if (remember) await call('/consent', { remember: true });
      ensure(original);
      await action(context(), original);
    } finally { busy = false; }
  }
  if (kind === 'preview' || !result.ask) return yes();
  const buttons = row(button('No', () => dialog.close()), button('Yes', yes, 'primary'));
  if (!result.alwaysAsk) buttons.append(button("Yes, don't show again", () => yes(true)));
  popup(`Share this ${kind} with your AI provider when you send the message?`,
    el('p', 'Drafts may persist locally. Sending may also share text with enabled routing or classification services.'), buttons);
}

function excerpt(article: HTMLElement, titles: HTMLElement[], index: number) {
  const h = titles[index];
  const end = titles.slice(index + 1).find(n => n.tagName <= h.tagName);
  const range = document.createRange();
  range.selectNodeContents(article);
  range.setStartBefore(h);
  if (end) range.setEndBefore(end);
  const sample = el('article', '', 'doc');
  sample.style.cssText = 'position:fixed;left:-200vw;top:0;width:95vw;pointer-events:none';
  sample.append(range.cloneContents());
  document.body.append(sample);
  const text = sample.innerText.trim();
  sample.remove();
  return text;
}

export function shareDialog(page: Page, article: HTMLElement, mode: 'share' | 'comment' | 'edit', passage?: Passage) {
  selection.hidden = true;
  const titles = [...article.querySelectorAll<HTMLElement>(heading)];
  const full = article.innerText.trim();
  const long = full.length >= MAX_INSERT || parts(source(page), full).length > 1;
  const choice = el('select');
  if (passage) choice.add(new Option('Selected passage', 'selection'));
  if (mode !== 'comment') {
    if (mode === 'share' && !long) choice.add(new Option('Entire page', 'page'));
    if (long && !titles.length && mode === 'share') choice.add(new Option('Choose what to share', ''));
    titles.forEach((h, i) => choice.add(new Option(`${i + 1}. ${h.innerText}`, String(i))));
    if (mode === 'share' && long) choice.add(new Option('Entire page in labeled parts', 'page'));
    if (mode === 'edit') choice.add(new Option('New child under this page', 'child'));
  }
  const preview = el('blockquote');
  const instructions = el('textarea');
  instructions.maxLength = 5000;
  const whole = el('input');
  whole.type = 'checkbox';
  const extra = field('Include the entire page as context', whole);
  let shown: ReturnType<typeof selected>;
  const confirm = button('Add to draft', async () => {
    const { kind, target, reference, passageText, inline } = shown;
    const note = instructions.value.trim();
    if (mode !== 'share' && !note) throw new Error('Enter your note or instructions.');
    if (mode === 'edit' && (!current.sessionId || !current.directory)) throw new Error('Open an existing chat before requesting an edit.');
    if (!choice.value || (!passageText && !target)) throw new Error('Choose a section or page.');
    await consent(mode === 'share' ? 'preview' : kind, async (ctx, original) => {
      let suffix = note ? `My ${mode === 'comment' ? 'note' : 'instructions'}: ${note}` : '';
      if (mode === 'edit' && target) {
        const { requestId } = await call<{ requestId: string }>('/edit', { ...ctx, snapshot: page.snapshot, target });
        suffix += '\n' + replyFormat(requestId, target.kind === 'child', inline);
      }
      await append(parts(reference, passageText, suffix), original);
    });
  }, 'primary');
  function selected() {
    const value = choice.value;
    let target: Target | undefined;
    let section = '';
    let passageText = '';
    let inline = false;
    let kind: Kind = 'page';
    if (value === 'child') {
      target = { kind: 'child' };
    } else if (value === 'selection' && passage) {
      ({ text: passageText, section, inline } = passage);
      kind = 'selection';
      target = { kind, text: passageText, block: passage.block };
    } else if (value === 'page') {
      passageText = full;
    } else if (value !== '') {
      const title = titles[Number(value)];
      section = title.innerText.trim();
      passageText = excerpt(article, titles, Number(value));
      kind = 'section';
      target = { kind, text: section, block: Number(title.dataset.block) };
    }
    const reference = (value === 'child' ? 'Parent: ' : '') + source(page, section);
    if (mode === 'edit' && whole.checked && value !== 'child') {
      kind = 'page';
      passageText = `Target:\n${passageText}\nPage context:\n${full}`;
    }
    return { kind, target, reference, passageText, inline };
  }
  function update() {
    extra.hidden = choice.value === 'child';
    shown = selected();
    preview.textContent = shown.reference + '\n' + shown.passageText;
  }
  choice.onchange = update;
  whole.onchange = update;
  update();
  const title = mode === 'share' ? 'Add page to chat' : mode === 'comment' ? 'Comment on selection' : 'Ask agent to edit';
  const fields: HTMLElement[] = [];
  if (mode !== 'comment') fields.push(field(mode === 'edit' ? 'Target' : 'Content', choice));
  if (mode === 'edit') fields.push(extra);
  fields.push(el('small', 'Shared content'), preview);
  if (mode === 'share') fields.push(el('small', 'This goes into your draft. Your AI provider receives it when you press Send.'));
  else fields.push(field(mode === 'edit' ? 'Instructions' : 'Your note', instructions));
  popup(title, ...fields, row(cancel(), confirm));
}

export function capture(page: Page, article: HTMLElement) {
  const s = window.getSelection();
  selection.hidden = true;
  if (!s?.rangeCount || !s.toString().trim() || dialog.open) return;
  const range = s.getRangeAt(0);
  if (!article.contains(range.commonAncestorContainer)) return;
  const node = range.startContainer;
  const p = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-block]');
  const inside = p?.contains(range.endContainer);
  const title = [...article.querySelectorAll<HTMLElement>(heading)].findLast(h =>
    h.contains(node) || !!(h.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
  const text = s.toString().trim();
  const passage = { text, section: title?.innerText || '', block: inside ? Number(p?.dataset.block) : -1,
    inline: text.replace(/\s+/g, ' ') !== p?.innerText.trim().replace(/\s+/g, ' ') };
  const anchor = range.getBoundingClientRect();
  selection.replaceChildren(
    button('Comment on selection', () => shareDialog(page, article, 'comment', passage), 'primary'),
    button('Ask agent to edit', () => shareDialog(page, article, 'edit', passage)));
  selection.hidden = false;
  selection.style.left = `${Math.max(6, Math.min(anchor.left, innerWidth - selection.offsetWidth - 6))}px`;
  selection.style.top = `${Math.max(6, anchor.bottom + selection.offsetHeight + 10 < innerHeight ?
    anchor.bottom + 5 : anchor.top - selection.offsetHeight - 5)}px`;
}

export function requestChanges(review: Review, done: () => void) {
  const feedback = el('textarea');
  feedback.maxLength = 5000;
  popup('Request changes', field('Feedback', feedback), el('p', 'This replaces the proposal and adds feedback to your draft.'),
    row(cancel(), button('Add to draft', async () => {
      const note = feedback.value.trim();
      if (!note) throw new Error('Enter feedback first.');
      const original = scope();
      // Only user feedback and a new opaque ID. No Confluence content is shared again.
      const { requestId } = await call<{ requestId: string }>('/revise', { reviewId: review.reviewId, ...context() });
      ensure(original);
      done();
      await append([`Revise your previous proposal. My feedback: ${note}\n${replyFormat(requestId, review.create, !review.create && !review.before.startsWith('<'))}`], original);
    }, 'primary')));
}
