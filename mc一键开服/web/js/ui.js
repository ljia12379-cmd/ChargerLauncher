/* ── 极简 hyperscript：创建 DOM，天然防注入 ─────────────────────── */

export function el(tag, props = null, ...children) {
  const node = document.createElement(tag);

  if (props && typeof props === 'object' && !(props instanceof Node) && !Array.isArray(props)) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value') node.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'autofocus' || k === 'hidden') node[k] = Boolean(v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  } else if (props !== null && props !== undefined) {
    children.unshift(props);
  }

  append(node, children);
  return node;
}

function append(node, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false || c === true) continue;
    node.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function frag(...children) {
  const f = document.createDocumentFragment();
  append(f, children);
  return f;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function mount(parent, ...children) {
  clear(parent);
  append(parent, children);
  return parent;
}

/* ── SVG 图标（stroke 线性，1.75 粗细，与 Geist 气质一致）────────── */

const ICONS = {
  dashboard: 'M3 13h8V3H3v10Zm0 8h8v-6H3v6Zm10 0h8V11h-8v10Zm0-18v6h8V3h-8Z',
  server: 'M4 4h16v6H4V4Zm0 10h16v6H4v-6ZM7 7h.01M7 17h.01',
  plug: 'M9 3v6M15 3v6M6 9h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6V9Zm6 15v-3',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-2-1.2L14.5 2h-4l-.4 2.6a7.5 7.5 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7.5 7.5 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z',
  plus: 'M12 5v14M5 12h14',
  play: 'M7 4.5v15l12-7.5-12-7.5Z',
  stop: 'M7 7h10v10H7z',
  terminal: 'M4 5h16v14H4V5Zm3 4 3 3-3 3m6 0h4',
  sliders: 'M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4',
  folder: 'M3 6h6l2 2h10v11H3V6Z',
  archive: 'M3 5h18v4H3V5Zm2 4h14v11H5V9Zm5 3h4',
  refresh: 'M20 11a8 8 0 1 0-1.6 5M20 5v6h-6',
  trash: 'M4 7h16M9 7V4h6v3m-8 0 1 14h8l1-14',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm10 2-4.5-4.5',
  download: 'M12 4v11m0 0-4-4m4 4 4-4M4 20h16',
  users: 'M16 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM21 20v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  cpu: 'M6 6h12v12H6V6Zm-3 3h3m-3 6h3m12-6h3m-3 6h3M9 3v3m6-3v3M9 18v3m6-3v3',
  check: 'M5 13l4 4L19 7',
  x: 'M6 6l12 12M18 6 6 18',
  warn: 'M12 3 2 20h20L12 3Zm0 6v5m0 3h.01',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13h.01M11 12h1v5h1',
  chevron: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  save: 'M5 4h11l3 3v13H5V4Zm3 0v6h7V4M8 20v-6h8v6',
  menu: 'M4 7h16M4 12h16M4 17h16',
  copy: 'M9 9h11v11H9V9ZM5 15V4h11',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  java: 'M9 19c-4 1 1 2 4 2 3 0 6-1 6-1M12 3c3 3-2 5-2 8 0 2 1 3 1 3M8 12c-2 2 0 4 2 5',
  book: 'M4 4.5A1.5 1.5 0 0 1 5.5 3H19v14H5.5A1.5 1.5 0 0 0 4 18.5v-14ZM4 18.5A1.5 1.5 0 0 0 5.5 20H19v-3M8 7h7M8 10.5h5',
  compass: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm2.5-11.5-1.5 4-4 1.5 1.5-4 4-1.5Z',
  wrench: 'M15.5 3a5.5 5.5 0 0 0-5 7.8L4 17.3V21h3.7l6.5-6.5A5.5 5.5 0 0 0 21 8.5L18 11l-2-2 2.5-3a5.4 5.4 0 0 0-3-3Z',
  shield: 'M12 3l8 3v6c0 4.5-3.2 8-8 9.5C7.2 20 4 16.5 4 12V6l8-3Zm-2.5 9 2 2 4-4',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0 0c2.5-2.4 3.8-5.4 3.8-9S14.5 5.4 12 3M12 21c-2.5-2.4-3.8-5.4-3.8-9S9.5 5.4 12 3M3.5 9h17M3.5 15h17',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0-14v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z',
  desktop: 'M4 5h16v10H4V5Zm4 15h8m-4-5v5',
  sparkle: 'M12 3.5 13.9 9l5.6 1.9-5.6 1.9L12 18.4l-1.9-5.6L4.5 10.9 10.1 9 12 3.5ZM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z',
};

export function icon(name, size = 16, extraClass = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  if (extraClass) svg.setAttribute('class', extraClass);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name] || ICONS.info);
  svg.appendChild(p);
  return svg;
}

/* ── 格式化 ─────────────────────────────────────────────────────── */

export function fmtBytes(n) {
  if (!n && n !== 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = Number(n);
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function fmtNumber(n) {
  if (n === null || n === undefined) return '—';
  return Number(n).toLocaleString('zh-CN');
}

export function fmtDuration(ms) {
  if (!ms || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  if (m) return `${m} 分 ${sec} 秒`;
  return `${sec} 秒`;
}

export function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

export function fmtRelative(ts) {
  if (!ts) return '—';
  const diff = Date.now() - ts;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 2592000000) return `${Math.floor(diff / 86400000)} 天前`;
  return fmtTime(ts);
}

export const STATUS_TEXT = {
  running: '运行中',
  starting: '启动中',
  stopping: '停止中',
  stopped: '已停止',
  error: '异常',
  external: '外部运行中',
};

export function statusBadge(status) {
  const cls =
    { running: 'badge--ok', starting: 'badge--warn', stopping: 'badge--warn', error: 'badge--err', external: 'badge--violet' }[status] || '';
  const title =
    status === 'external'
      ? '这个服务器进程不是当前面板启动的（多半是上次面板异常退出留下的），面板看不到它的控制台输出'
      : undefined;
  return el('span', { class: `badge ${cls}`, title }, el('i', { class: `dot dot--${status}` }), STATUS_TEXT[status] || status);
}

export function typeLabel(type) {
  return (
    {
      paper: 'Paper',
      purpur: 'Purpur',
      vanilla: 'Vanilla',
      fabric: 'Fabric',
      forge: 'Forge',
      neoforge: 'NeoForge',
      velocity: 'Velocity',
      waterfall: 'Waterfall',
    }[type] || type
  );
}

/* ── Toast ──────────────────────────────────────────────────────── */

let toastHost = null;

export function toast(message, { kind = 'info', title = '', timeout = 5200 } = {}) {
  if (!toastHost) {
    toastHost = el('div', { class: 'toasts' });
    document.body.appendChild(toastHost);
  }
  const node = el(
    'div',
    { class: `toast toast--${kind}`, role: 'status' },
    el('i', { class: 'toast__bar' }),
    el(
      'div',
      { class: 'toast__text' },
      title ? el('div', { class: 'toast__title' }, title) : null,
      el('div', {}, message),
    ),
    el('button', { class: 'iconbtn iconbtn--plain', style: { width: '22px', height: '22px' }, onclick: () => node.remove() }, icon('x', 13)),
  );
  toastHost.appendChild(node);
  if (timeout) setTimeout(() => node.remove(), timeout);
  return node;
}

export function toastError(err, title = '出错了') {
  return toast(err?.message || String(err), { kind: 'err', title, timeout: 9000 });
}

/* ── Modal ──────────────────────────────────────────────────────── */

export function modal({ title, desc, body, footer, wide = false, onClose }) {
  const overlay = el('div', { class: 'overlay' });
  const card = el('div', { class: `modal${wide ? ' modal--wide' : ''}`, role: 'dialog', 'aria-modal': 'true' });

  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };

  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };

  card.append(
    el(
      'div',
      { class: 'modal__head' },
      el('div', { style: { flex: '1', minWidth: '0' } }, el('div', { class: 'modal__title' }, title), desc ? el('div', { class: 'modal__desc' }, desc) : null),
      el('button', { class: 'iconbtn iconbtn--plain', onclick: close, 'aria-label': '关闭' }, icon('x', 15)),
    ),
    el('div', { class: 'modal__body' }, body),
    footer ? el('div', { class: 'modal__foot' }, footer) : null,
  );

  overlay.appendChild(card);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  return { close, el: card, body: card.querySelector('.modal__body') };
}

export function confirmDialog({ title, message, confirmText = '确认', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      m.close();
      resolve(v);
    };
    const m = modal({
      title,
      desc: message,
      body: el('div', { style: { height: '4px' } }),
      onClose: () => done(false),
      footer: [
        el('button', { class: 'btn', onclick: () => done(false) }, '取消'),
        el('button', { class: `btn ${danger ? 'btn--danger' : 'btn--primary'}`, onclick: () => done(true) }, confirmText),
      ],
    });
  });
}

/* ── 小组件 ─────────────────────────────────────────────────────── */

export function switchField({ label, checked, onChange, help }) {
  const input = el('input', { type: 'checkbox', checked, onchange: (e) => onChange?.(e.target.checked) });
  return el(
    'label',
    { class: 'switch' },
    input,
    el('i', { class: 'switch__track' }),
    el('span', { class: 'switch__label' }, label, help ? el('div', { class: 'field__help' }, help) : null),
  );
}

export function statTile(label, value, sub) {
  return el('div', { class: 'stat' }, el('div', { class: 'stat__label' }, label), el('div', { class: 'stat__value' }, value), sub ? el('div', { class: 'stat__sub' }, sub) : null);
}

export function emptyState({ title, desc, action, iconName = 'server' }) {
  return el(
    'div',
    { class: 'empty' },
    el('div', { class: 'empty__art' }, icon(iconName, 24)),
    el('div', { class: 'empty__title' }, title),
    desc ? el('div', { class: 'empty__desc' }, desc) : null,
    action ? el('div', { style: { marginTop: '8px' } }, action) : null,
  );
}

/** 按钮带自动 loading 态 */
export function busyButton(opts, task) {
  const btn = el('button', { class: opts.class || 'btn', ...(opts.attrs || {}) }, opts.label);
  if (opts.onClick) btn.addEventListener('click', opts.onClick);
  return btn;
}

export function inlineBusy(btn, labelWhileBusy) {
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = labelWhileBusy;
  return () => {
    btn.disabled = false;
    btn.textContent = original;
  };
}

/** 复制到剪贴板。面板跑在 127.0.0.1 上，属于安全上下文，clipboard API 可用。 */
export async function copyText(text) {
  const value = String(text);
  try {
    await navigator.clipboard.writeText(value);
    toast(value, { kind: 'ok', title: '已复制，发给朋友就行', timeout: 2600 });
    return true;
  } catch {
    // 兜底：老浏览器 / 权限被拒
    try {
      const ta = el('textarea', { style: { position: 'fixed', opacity: '0' } });
      ta.value = value;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      toast(value, { kind: 'ok', title: '已复制', timeout: 2600 });
      return true;
    } catch {
      toast(value, { kind: 'info', title: '复制失败，请手动选中', timeout: 10000 });
      return false;
    }
  }
}

/** 一行「标签 + 等宽值 + 复制按钮」 */
export function copyRow(label, value, { hint } = {}) {
  if (!value) return null;
  return el(
    'div',
    { class: 'copyrow' },
    el('div', { class: 'copyrow__label' }, label, hint ? el('div', { class: 'field__help' }, hint) : null),
    el(
      'div',
      { class: 'copyrow__value' },
      el('code', { class: 'copyrow__code' }, value),
      el(
        'button',
        { class: 'btn btn--sm', onclick: () => copyText(value) },
        icon('copy', 12),
        '复制',
      ),
    ),
  );
}
