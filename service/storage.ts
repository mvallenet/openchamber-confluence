import { SaxesParser } from 'saxes';
import type { Target } from '../shared.ts';
import { check, Problem } from './errors.ts';
import { escape, heading, inline, normalize, sanitize, type View } from './view.ts';

type Element = {
  name: string; attrs: Record<string, string>; parts: (Element | string)[];
  start: number; end: number; openEnd: number;
};
const children = (e: Element) => e.parts.filter(p => typeof p !== 'string');
const content = (e: Element): string => e.parts.map(p => typeof p === 'string' ? p : content(p)).join('');
const invalid = 'Unsupported or unsafe native storage. Request a simpler Confluence fragment.';
const unclear = 'Cannot match this passage safely. Select a unique, simpler paragraph or section without macros or protected markup.';

function parse(source: string, proposal: boolean) {
  const root: Element = { name: '', attrs: {}, parts: [], start: 0, end: source.length, openEnd: 0 };
  const stack = [root];
  const parser = new SaxesParser({ fragment: true, xmlns: false });
  const fail = () => { throw new Problem(proposal ? invalid : unclear); };
  parser.on('error', fail);
  parser.on('doctype', fail);
  parser.on('processinginstruction', fail);
  parser.on('xmldecl', fail);
  if (!proposal) Object.assign(parser.ENTITIES, { nbsp: '\u00a0', ndash: '–', mdash: '—', hellip: '…', copy: '©' });
  let start = 0;
  parser.on('opentagstart', () => { start = source.lastIndexOf('<', parser.position - 1); });
  parser.on('opentag', tag => {
    if (stack.length > 64) fail();
    const node: Element = { name: tag.name, attrs: tag.attributes, parts: [], start, openEnd: parser.position, end: 0 };
    stack.at(-1)!.parts.push(node);
    stack.push(node);
  });
  parser.on('closetag', () => { stack.pop()!.end = parser.position; });
  parser.on('text', t => stack.at(-1)!.parts.push(t));
  parser.on('cdata', t => {
    if (proposal && !['ac:plain-text-body', 'ac:plain-text-link-body'].includes(stack.at(-1)!.name)) fail();
    stack.at(-1)!.parts.push(t);
  });
  if (proposal) parser.on('comment', fail);
  parser.write(source).close();
  return root;
}

const blocks = new Set('h1 h2 h3 h4 h5 h6 p pre blockquote hr ul ol table ac:layout ac:structured-macro'.split(' '));
const phrasing = new Set([...inline, 'br', 'a', 'ac:link']);
const layouts = new Map([['single', 1], ['two_equal', 2], ['two_left_sidebar', 2], ['two_right_sidebar', 2], ['three_equal', 3], ['three_with_sidebars', 3]]);
const params = new Map([
  ['panel', ['title']], ['expand', ['title']], ['status', ['title', 'colour', 'subtle']],
  ['code', ['title', 'language', 'linenumbers', 'collapse', 'firstline']],
]);
const allowedChildren = new Map([
  ['ul', ['li']], ['ol', ['li']], ['table', ['thead', 'tbody', 'tfoot', 'tr']],
  ['thead', ['tr']], ['tbody', ['tr']], ['tfoot', ['tr']], ['tr', ['td', 'th']],
  ['ac:layout', ['ac:layout-section']], ['ac:layout-section', ['ac:layout-cell']],
]);

// Validation and the approximate local rendering walk the same tree. No remote macro conversion.
function render(node: Element, inlineOnly = false): string {
  const { name, attrs, parts } = node;
  const keys = Object.keys(attrs);
  const kids = children(node);
  const only = (...names: string[]) => check(keys.every(k => names.includes(k)), invalid);
  const noText = () => check(parts.every(p => typeof p !== 'string' || !p.trim()), invalid);
  const body = () => parts.map(p => typeof p === 'string' ? escape(p) : render(p)).join('');
  if (name === 'ac:structured-macro') {
    only('ac:name', 'ac:schema-version');
    const macro = attrs['ac:name'];
    const allowed = params.get(macro);
    check(allowed && (!attrs['ac:schema-version'] || attrs['ac:schema-version'] === '1'), invalid);
    noText();
    const values = new Map<string, string>();
    let inner = '';
    let hasBody = false;
    for (const child of kids) {
      if (child.name === 'ac:parameter') {
        const key = child.attrs['ac:name'];
        const value = content(child);
        check(!hasBody && Object.keys(child.attrs).length === 1 && allowed.includes(key) && !values.has(key) &&
          !children(child).length && value.length <= 255 && !/[<>\u0000-\u001f]/.test(value), invalid);
        if (key === 'colour') check(/^(Grey|Red|Yellow|Green|Blue)$/.test(value), invalid);
        if (key === 'language') check(/^[\w#+.-]{1,32}$/.test(value), invalid);
        if (key === 'firstline') check(/^\d{1,6}$/.test(value), invalid);
        if (['subtle', 'collapse', 'linenumbers'].includes(key)) check(/^(true|false)$/.test(value), invalid);
        values.set(key, value);
      } else {
        check(!hasBody && macro !== 'status' && !Object.keys(child.attrs).length, invalid);
        hasBody = true;
        if (macro === 'code') {
          check(child.name === 'ac:plain-text-body' && !children(child).length, invalid);
          inner = `<pre><code>${escape(content(child))}</code></pre>`;
        } else {
          check(child.name === 'ac:rich-text-body', invalid);
          inner = render(child);
        }
      }
    }
    check(macro === 'status' ? values.get('title')?.trim() : hasBody, invalid);
    const label = escape(values.get('title') || (macro === 'expand' ? 'Details' : ''));
    if (macro === 'status') return `<span class="status">${label} · ${escape(values.get('colour') || 'Grey')}</span>`;
    return `<div class="panel"><strong>${label}</strong>${inner}</div>`;
  }
  if (name === 'ac:link') {
    only();
    noText();
    const [page, label] = kids;
    check(kids.length <= 2 && page?.name === 'ri:page' && !page.parts.length &&
      Object.keys(page.attrs).every(k => ['ri:content-title', 'ri:space-key'].includes(k)) && page.attrs['ri:content-title']?.trim(), invalid);
    if (label) check(label.name === 'ac:plain-text-link-body' && !children(label).length && !Object.keys(label.attrs).length, invalid);
    return `<u>${escape(label ? content(label) : page.attrs['ri:content-title'])}</u>`;
  }
  let attributes = '';
  if (name === 'a') {
    only('href', 'title');
    let url: URL;
    try { url = new URL(attrs.href); } catch { throw new Problem(invalid); }
    check(url.protocol === 'https:' && !url.username && !url.password && /^https:\/\/[^\s\\]+$/i.test(attrs.href), invalid);
    attributes = ` href="${escape(url.href)}"`;
  } else if (name === 'td' || name === 'th') {
    only('colspan', 'rowspan');
    for (const k of keys) {
      check(/^[1-9]\d?$/.test(attrs[k]), invalid);
      attributes += ` ${k}="${attrs[k]}"`;
    }
  } else if (name === 'ac:layout-section') {
    only('ac:type');
    check(layouts.get(attrs['ac:type']) === kids.length, invalid);
  } else only();

  const allowed = allowedChildren.get(name);
  if (allowed) {
    noText();
    check(kids.length && kids.every(k => allowed.includes(k.name)), invalid);
  } else if (name === 'hr' || name === 'br') {
    check(!parts.length, invalid);
    return `<${name}>`;
  } else if (inlineOnly || name === 'p' || heading.test(name) || phrasing.has(name) || name === 'pre') {
    check(kids.every(k => phrasing.has(k.name) || (k.name === 'ac:structured-macro' && k.attrs['ac:name'] === 'status' && !inlineOnly)), invalid);
  } else {
    const blockOnly = !name || name === 'ac:layout-cell' || name === 'ac:rich-text-body';
    if (blockOnly) noText();
    check(kids.every(k => blocks.has(k.name) || (!blockOnly && phrasing.has(k.name))), invalid);
  }
  if (!name || name === 'ac:rich-text-body') return body();
  if (name.startsWith('ac:layout')) return `<div class="${name === 'ac:layout-section' ? 'layout' : 'cell'}">${body()}</div>`;
  return `<${name}${attributes}>${body()}</${name}>`;
}

export type Range = {
  start: number; end: number; first: number; last: number;
  partial?: { prefix: string; suffix: string; tag: string };
};

function simple(node: Element): boolean {
  return !Object.keys(node.attrs).length && children(node).every(k => inline.has(k.name) && simple(k));
}

// A standalone, identifier-free status has one visible label; its colour is storage-only.
function statusLabel(node: Element) {
  const [macro] = children(node);
  if (node.name !== 'p' || Object.keys(node.attrs).length || node.parts.length !== 1 ||
    macro?.name !== 'ac:structured-macro' || macro.attrs['ac:name'] !== 'status') return;
  const title = children(macro).find(n => n.attrs['ac:name'] === 'title');
  if (title) return normalize(content(title));
}

function sectionEnd(tags: string[], start: number) {
  let end = start;
  while (end + 1 < tags.length && !(heading.test(tags[end + 1]) && tags[end + 1] <= tags[start])) end++;
  return end;
}

// Resolve against both representations. Never use a rendered offset in storage.
export function locate(storage: string, view: View, target: Exclude<Target, { kind: 'child' }>): Range {
  const first = target.block;
  const unit = view.units[first];
  check(Number.isInteger(first) && unit?.simple && normalize(target.text), unclear);
  const root = parse(storage, false);
  const nodes = children(root);
  const key = normalize(unit.text);
  const matches = nodes.filter(n => n.name === unit.tag && (normalize(content(n)) === key || statusLabel(n) === key));
  check(key && matches.length === 1 && view.units.filter(u => normalize(u.text) === key).length === 1, unclear);
  const a = matches[0];
  const index = nodes.indexOf(a);
  let last = first;
  let end = index;
  if (target.kind === 'section') {
    check(heading.test(unit.tag) && normalize(target.text) === key, unclear);
    last = sectionEnd(view.units.map(u => u.tag), first);
    end = sectionEnd(nodes.map(n => n.name), index);
    check(last - first === end - index, unclear);
  } else {
    check(target.kind === 'selection', unclear);
    const selected = normalize(target.text);
    const unique = (s: string) => s.includes(selected) && s.indexOf(selected) === s.lastIndexOf(selected);
    check(unique(normalize(content(root))) && unique(normalize(view.units.map(u => u.text).join(' '))), unclear);
  }
  for (let i = index; i <= end; i++) {
    const u = view.units[first + i - index];
    if (target.kind === 'selection' && statusLabel(a) === key && normalize(target.text) === key && u.html.includes('class="status"')) {
      try { render(a); } catch { throw new Problem(unclear); }
      continue;
    }
    check(u.simple && u.tag === nodes[i].name && simple(nodes[i]) && normalize(u.text) === normalize(content(nodes[i])), unclear);
    if (i !== index) check(!storage.slice(nodes[i - 1].end, nodes[i].start).trim(), unclear);
  }
  const range: Range = { start: a.start, end: nodes[end].end, first, last };
  const raw = storage.slice(range.start, range.end);
  check(!raw.includes('<!'), unclear);
  if (target.kind === 'selection' && normalize(target.text) !== key) {
    const passage = target.text.trim();
    const plain = content(a);
    const offset = plain.indexOf(passage);
    check(!children(a).length && offset >= 0 && storage.slice(a.openEnd, a.openEnd + plain.length) === plain, unclear);
    range.start = a.openEnd + offset;
    range.end = range.start + passage.length;
    range.partial = { prefix: plain.slice(0, offset), suffix: plain.slice(offset + passage.length), tag: a.name };
  }
  // An individual paragraph may be the only block; a section must never replace a whole page.
  check(target.kind !== 'section' || index > 0 || end < nodes.length - 1, unclear);
  return range;
}

export function candidate(storage: string, view: View, site: string, range: Range | undefined, fragment: string) {
  check(fragment.trim() && fragment.length < 200_000 && fragment.isWellFormed(), invalid);
  const tree = parse(fragment, true);
  const partial = range?.partial;
  let html = render(tree, !!partial);
  if (partial) html = `<${partial.tag}>${escape(partial.prefix)}${html}${escape(partial.suffix)}</${partial.tag}>`;
  const result = sanitize(html, site).html;
  check(result.trim(), invalid);
  if (!range) return { before: '', complete: fragment, preview: result };
  const { start, end, first, last } = range;
  const context = (from: number, to?: number) => view.units.slice(from, to).map(u => u.html).join('');
  const before = storage.slice(start, end);
  check(before !== fragment, 'This proposal makes no change.');
  return { before, complete: storage.slice(0, start) + fragment + storage.slice(end),
    preview: context(0, first) + `<div class="changed">${result}</div>` + context(last + 1) };
}
