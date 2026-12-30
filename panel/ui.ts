import { connectHost } from '@openchamber/sdk';
import type { Connection, Context } from '../shared.ts';
import { MAX_INPUT } from '../shared.ts';

export const host = connectHost();
export const current = {
  connection: undefined as Connection | undefined,
  sessionId: '', directory: '', bytes: false,
};
export const context = (): Context => ({ sessionId: current.sessionId, directory: current.directory });
export const dialog = document.querySelector('dialog')!;
export const main = document.querySelector('main')!;
export const footer = document.querySelector('footer')!;
export const selection = document.querySelector<HTMLElement>('#selection')!;
const status = document.querySelector<HTMLElement>('#notice')!;

export function el<T extends keyof HTMLElementTagNameMap>(tag: T, value = '', cls = '') {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = value;
  return node;
}
export function row(...children: HTMLElement[]) {
  const box = el('div', '', 'row');
  box.append(...children);
  return box;
}
export function notice(message = '', cls = '') {
  const dest = dialog.open ? dialog.querySelector<HTMLElement>('[role=alert]')! : status;
  dest.textContent = message;
  dest.className = cls;
  dest.hidden = !message;
}
export function report(error: unknown) {
  notice(error instanceof Error ? error.message : 'Operation failed.', 'error');
}
export function button(label: string, click: () => unknown, cls = '') {
  const b = el('button', label, cls);
  b.type = 'button';
  b.onclick = async () => {
    if (b.disabled) return;
    b.disabled = true;
    try { await click(); } catch (e) { report(e); } finally { b.disabled = false; }
  };
  return b;
}
export function popup(title: string, ...content: HTMLElement[]) {
  const h = el('h2', title);
  h.id = 'dialog-title';
  const alert = el('p');
  alert.setAttribute('role', 'alert');
  dialog.replaceChildren(h, ...content, alert);
  if (!dialog.open) dialog.showModal();
  dialog.querySelector<HTMLElement>('textarea,select,button')?.focus();
}
export const cancel = () => button('Cancel', () => dialog.close());
export function field(label: string, control: HTMLElement) {
  const wrapper = el('label', label);
  control.setAttribute('aria-label', label);
  wrapper.append(control);
  return wrapper;
}

export async function call<T>(path: string, input: object = {}): Promise<T> {
  const connection = current.connection?.id;
  const body = JSON.stringify({ connection, ...input });
  const bytes = new TextEncoder().encode(body);
  if (bytes.length > MAX_INPUT) throw new Error('Proposal exceeds the local byte limit. Request a smaller change.');
  if (body.length > 64_000 && !current.bytes) throw new Error('This host cannot send large proposals. Request a shorter change or update OpenChamber.');
  const response = await host.serviceRequest({
    method: 'POST', path, ...(body.length > 64_000 ? { bytes } : { body }),
  }).catch(() => {
    throw new Error(path === '/publish' ?
      'Publication could not be confirmed. Check Confluence before making a fresh request.' :
      'Cannot reach the local service. Check the extension approval and connection.');
  });
  if (connection !== current.connection?.id) throw new Error('Connection changed. Reopen the page.');
  const data = JSON.parse(response.body);
  if (response.status !== 200) throw new Error(data.error || 'Confluence operation failed.');
  return data;
}

const blobs: string[] = [];
export function releaseImages() {
  blobs.splice(0).forEach(url => URL.revokeObjectURL(url));
}
export function reset() {
  dialog.close();
  selection.hidden = true;
  releaseImages();
  main.replaceChildren();
  footer.replaceChildren();
  main.scrollTop = 0;
  notice();
}

export function documentView(html: string, snapshot: string) {
  const article = el('article', '', 'doc');
  // Only service-generated allowlisted HTML enters the panel. Never inject chat or raw body.view.
  article.innerHTML = html;
  for (const img of article.querySelectorAll<HTMLImageElement>('img[data-image]')) {
    const unavailable = () => img.replaceWith(el('span', `${img.alt} · attachment restricted or unavailable`, 'fallback'));
    img.onerror = unavailable;
    void call<{ type: string; base64: string }>('/image', { snapshot, key: Number(img.dataset.image) }).then(data => {
      if (!img.isConnected) return;
      const bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: data.type }));
      blobs.push(url);
      img.src = url;
    }).catch(unavailable);
  }
  return article;
}
