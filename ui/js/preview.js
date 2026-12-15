// The PDF a report would send now, rendered by the server (10–20 seconds) and shown in a large dialog. With one
// PDF per value, the dialog renders one chosen value at a time.
import { h, put } from './dom.js';
import { request } from './api.js';
import { openDialog, select, progress, notice, announce } from './ui.js';

export function openPreview({ schedule, choices = [], value = null }) {
  let controller = null;
  let url = null;
  const status = h('div', { class: 'preview-status' });
  const warnings = h('div');
  const frameBox = h('div', { class: 'preview-frame' });
  const download = h('a', { class: 'btn btn-secondary', hidden: true }, 'Download PDF');
  const picker = choices.length ? select(choices.map(c => [c.value, c.text]), value ?? choices[0].value, { 'aria-label': 'Value to preview' }) : null;
  const tools = h('div', { class: 'preview-tools' },
    picker ? h('label', { class: 'preview-pick' }, h('span', { class: 'muted' }, 'Prepared for'), picker) : null,
    download);
  const d = openDialog({
    title: 'Preview',
    size: 'full',
    headExtra: tools,
    body: [status, warnings, frameBox],
    onClose: () => { controller?.abort(); if (url) URL.revokeObjectURL(url); },
  });
  picker?.addEventListener('change', render);

  async function render() {
    controller?.abort();
    controller = new AbortController();
    if (url) { URL.revokeObjectURL(url); url = null; }
    put(frameBox);
    put(warnings);
    download.hidden = true;
    const p = progress('Rendering the PDF in Chromium. This usually takes 10 to 20 seconds.');
    put(status, p.el);
    announce('Rendering the preview.');
    try {
      const res = await request('POST', 'preview', { schedule, value: picker ? picker.value : value }, { signal: controller.signal });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || `The preview failed (${res.status}).`);
      }
      const list = decodeURIComponent(res.headers.get('X-Report-Warnings') || '').split(' | ').filter(Boolean);
      const file = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'preview.pdf';
      url = URL.createObjectURL(await res.blob());
      const seconds = p.seconds();
      put(status, h('p', { class: 'muted' }, `Rendered in ${seconds} s. This is the PDF as it would be sent now; nothing was sent.`));
      if (list.length) put(warnings, notice('warn', h('p', {}, 'Grafana reported:'), h('ul', {}, list.map(w => h('li', {}, w)))));
      frameBox.append(h('iframe', { src: url, title: `Preview of ${file}` }));
      download.href = url;
      download.download = file;
      download.hidden = false;
      announce(`The preview is ready${list.length ? `, with ${list.length} warning${list.length === 1 ? '' : 's'}` : ''}.`);
    } catch (e) {
      if (e.name === 'AbortError') return;
      put(status, notice('error', ...e.message.split('\n').map(m => h('p', {}, m))));
      announce(`The preview failed. ${e.message}`);
    } finally {
      p.stop();
    }
  }
  render();
  return d;
}
