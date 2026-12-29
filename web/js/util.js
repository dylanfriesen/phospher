// Small shared helpers: DOM building, formatting, toasts.

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** h('div', {class:'x', onclick: fn, text:'hi'}, child, ...) — never parses HTML. */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function fmtTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function debounce(fn, ms) {
  let t = 0;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

let toastRoot = null;
const recent = new Map();

/** Transient message, optionally with one action button. Repeats within 3 s are dropped. */
export function toast(message, { action = null, timeout = 5000, kind = 'info' } = {}) {
  if (!toastRoot) toastRoot = document.getElementById('toasts');
  if (!toastRoot) return;
  const key = kind + message;
  const now = Date.now();
  if (recent.get(key) > now - 3000) return;
  recent.set(key, now);

  const close = () => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  };
  const el = h(
    'div',
    { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    h('span', { class: 'toast-msg', text: message }),
    action &&
      h('button', {
        class: 'toast-act',
        text: action.label,
        onclick: () => {
          close();
          action.fn();
        },
      }),
    h('button', { class: 'toast-x', 'aria-label': 'Dismiss', text: '×', onclick: close })
  );
  toastRoot.append(el);
  while (toastRoot.children.length > 4) toastRoot.firstElementChild.remove();
  if (timeout) setTimeout(close, timeout);
}
