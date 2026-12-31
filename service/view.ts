import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

type Node = DefaultTreeAdapterTypes.ChildNode;
export type Unit = { html: string; tag: string; text: string; simple: boolean };
export type View = { html: string; units: Unit[]; images: string[] };
export const heading = /^h[1-6]$/;
export const inline = new Set('strong b i em u s del strike sub sup code span small'.split(' '));
const safe = new Set([...inline, ...'p h1 h2 h3 h4 h5 h6 div pre blockquote ol ul li dl dt dd hr br table thead tbody tr th td tfoot caption colgroup col a img kbd mark section article details summary time'.split(' ')]);
const suppress = new Set('style script link base meta noscript svg math template audio video source picture form input button select textarea canvas'.split(' '));
const macros = new Set(['panel', 'status', 'expand', 'code', 'note', 'info', 'tip', 'warning', 'noformat']);
const classes = ['panel', 'panelHeader', 'panelContent', 'aui-message', 'aui-lozenge', 'confluence-information-macro', 'status', 'code', 'layout', 'cell', 'expand-container'];
export const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();

function local(raw: string, site: string) {
  try {
    const url = new URL(raw, site + '/');
    const base = new URL(site);
    const prefix = base.pathname.replace(/\/$/, '');
    if (url.origin !== base.origin || url.username || url.password || !url.pathname.startsWith(prefix + '/')) return;
    return { path: url.pathname.slice(prefix.length), url };
  } catch { return; }
}

function link(raw: string, site: string) {
  const found = local(raw, site);
  if (found) {
    const { path, url } = found;
    const id = url.searchParams.get('pageId') || /^\/spaces\/[^/]+\/pages\/(\d+)/.exec(path)?.[1];
    if (id && /^[1-9]\d*$/.test(id)) return `data-page="${id}"`;
    const pretty = /^\/display\/([^/]+)\/(.+)$/.exec(path);
    if (pretty) {
      try {
        return `data-space="${escape(decodeURIComponent(pretty[1]))}" data-title="${escape(decodeURIComponent(pretty[2].replaceAll('+', ' ')))}"`;
      } catch { return ''; }
    }
  }
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && !url.username && !url.password) return `data-external="${escape(url.href)}"`;
  } catch { /* Leave unrecognised links as plain text. */ }
  return '';
}

// Parse without a browser resource loader. Emit only our own elements and attributes.
export function sanitize(html: string, site: string): View {
  const images: string[] = [];
  const units: Unit[] = [];
  const render = (node: Node, unit: Unit, top: boolean, depth: number): string => {
    if (depth > 100) throw new Error('View nesting limit');
    if (node.nodeName === '#text' && 'value' in node) {
      unit.text += node.value;
      return escape(node.value);
    }
    if (!('tagName' in node)) return '';
    const tag = node.tagName;
    const attr = (name: string) => node.attrs.find(a => a.name === name)?.value || '';
    const cls = attr('class').split(/\s+/);
    const macro = attr('data-macro-name');
    if (top) unit.tag = tag;
    if (top ? !(heading.test(tag) || tag === 'p') : !inline.has(tag)) unit.simple = false;
    if (suppress.has(tag) || attr('hidden') || node.attrs.some(a => a.name === 'hidden') || attr('aria-hidden') === 'true' ||
        /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr('style')) || cls.some(c => ['hidden', 'assistive', 'aui-helper-hidden'].includes(c))) {
      unit.simple = false;
      return '';
    }
    if ((macro && !macros.has(macro)) || (!macro && cls.includes('conf-macro')) ||
        ['iframe', 'object', 'embed'].includes(tag)) {
      unit.simple = false;
      return `<span class="fallback">Unsupported macro: ${escape(macro || 'interactive content')}</span>`;
    }
    if (tag === 'img') {
      const attachment = local(attr('src'), site);
      const name = escape(attr('alt') || 'Image');
      if (!attachment || !/^\/download\/attachments\/[1-9]\d*\/[^/]+$/.test(attachment.path) || /%2f|%5c|%25/i.test(attachment.path)) {
        return `<span class="fallback">${name} · image unavailable</span>`;
      }
      const version = attachment.url.searchParams.get('version');
      const key = images.push(attachment.path + (version && /^\d+$/.test(version) ? `?version=${version}` : '')) - 1;
      return `<img data-image="${key}" alt="${name}">`;
    }
    const inner = node.childNodes.map(n => render(n, unit, false, depth + 1)).join('');
    if (!safe.has(tag)) return inner;
    if (tag === 'a') {
      const target = link(attr('href'), site);
      return target ? `<a href="#" ${target}>${inner}</a>` : inner;
    }
    const keep = classes.filter(name => cls.includes(name));
    if (macro && !keep.includes(macro)) keep.push(macro);
    let attrs = keep.length ? ` class="${keep.join(' ')}"` : '';
    if (top && (tag === 'p' || heading.test(tag))) attrs += ` data-block="${units.length}"`;
    if (tag === 'td' || tag === 'th') {
      for (const key of ['colspan', 'rowspan']) if (/^[1-9]\d?$/.test(attr(key))) attrs += ` ${key}="${attr(key)}"`;
    }
    return `<${tag}${attrs}>` + (['br', 'hr', 'col'].includes(tag) ? '' : `${inner}</${tag}>`);
  };
  for (const node of parseFragment(html).childNodes) {
    const unit: Unit = { tag: '', text: '', html: '', simple: true };
    unit.html = render(node, unit, true, 0);
    if (unit.html.trim()) units.push(unit);
  }
  return { units, images, html: units.map(u => u.html).join('') };
}
