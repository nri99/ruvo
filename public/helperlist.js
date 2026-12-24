// The helpers of one agent for the Plan tab: who does what, what waits, and what Ruvo found when it checked their work.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const CHECKED = { done: ['done', 'done, checked by Ruvo'], partial: ['partial', 'partly done'], failed: ['failed', 'failed'] };

export function helperState(a) {
  if (a.pendingApprovals || a.question || a.status === 'waiting') return { cls: 'waiting', text: 'waiting for you' };
  if (a.status === 'running') return { cls: 'in_progress', text: a.activity || 'working' };
  if (a.status === 'queued') return { cls: 'waiting', text: 'waiting for its turn' };
  const known = CHECKED[a.checked?.state];
  if (known) return { cls: known[0], text: `${known[1]}${a.checked.notes?.length ? `: ${a.checked.notes.join('; ')}` : ''}` };
  return a.status === 'error' ? { cls: 'failed', text: 'failed' } : { cls: 'waiting', text: 'not checked' };
}

export function helpersHtml(agents, parentId) {
  const mine = [...agents].filter((a) => a.parentId && a.parentId === parentId).sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0));
  if (!mine.length) return '';
  return `<div class="plan-count muted">Helpers (${mine.length})</div><ul class="helpers">${mine.map((a) => {
    const s = helperState(a);
    return `<li class="${s.cls}"><button type="button" data-helper="${esc(a.id)}"><b>${esc(a.name)}</b><span>${esc(a.lastTask)}</span><small>${esc(s.text)}</small></button></li>`;
  }).join('')}</ul>`;
}
