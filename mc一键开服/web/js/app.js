import { state, subscribe, bootstrap, connectEvents, notify } from './state.js';
import { el, icon, mount, toastError, typeLabel, fmtDuration } from './ui.js';
import { themeSwitch } from './theme.js';
import { renderDashboard } from './views/dashboard.js';
import { renderInstance } from './views/instance.js';
import { renderMarket } from './views/market.js';
import { renderSettings } from './views/settings.js';
import { renderDocs } from './views/docs.js';
import { renderAi } from './views/ai.js';
import { openCreateWizard } from './views/create.js';

const app = document.getElementById('app');
const sidebarHost = document.getElementById('sidebar');
const topbarHost = document.getElementById('topbar');
const mainHost = document.getElementById('main');

let disposeView = null;

/* ── 路由解析 ───────────────────────────────────────────────────── */

function parseRoute(hash) {
  const raw = String(hash || '').replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  if (!parts.length) return { name: 'dashboard' };
  if (parts[0] === 'market') return { name: 'market' };
  if (parts[0] === 'settings') return { name: 'settings' };
  if (parts[0] === 'docs') return { name: 'docs', topic: parts[1] || null, item: parts[2] || null };
  if (parts[0] === 'ai') return { name: 'ai' };
  if (parts[0] === 's') return { name: 'instance', id: parts[1], tab: parts[2] || 'console' };
  return { name: 'dashboard' };
}

function routeToHash(r) {
  if (r.name === 'dashboard') return '#/';
  if (r.name === 'market') return '#/market';
  if (r.name === 'settings') return '#/settings';
  if (r.name === 'docs') return `#/docs${r.topic ? '/' + r.topic : ''}${r.item ? '/' + r.item : ''}`;
  if (r.name === 'ai') return '#/ai';
  if (r.name === 'instance') return `#/s/${r.id}/${r.tab || 'console'}`;
  return '#/';
}

function applyRouteFromLocation() {
  state.route = parseRoute(location.hash);
  render();
}

/* ── 通告（notify 的自定义 route 消息）─────────────────────────── */

const NAV = new Set(['dashboard', 'market', 'docs', 'ai', 'settings', 'instance']);

subscribe((reason) => {
  if (reason.startsWith('route:')) {
    const [, rest] = reason.split('route:');
    let next;
    if (rest.startsWith('instance:')) {
      const [, id, tab] = rest.split(':');
      next = { name: 'instance', id, tab: tab || 'console' };
    } else if (rest.startsWith('docs:')) {
      const [, topic, item] = rest.split(':');
      next = { name: 'docs', topic: topic || null, item: item || null };
    } else {
      next = { name: rest };
    }
    const hash = routeToHash(next);
    if (location.hash === hash) {
      state.route = next;
      render();
    } else {
      location.hash = hash;
    }
    return;
  }

  if (reason === 'reload') {
    render();
    return;
  }

  // 实例页自己订阅事件并局部更新，整页重绘会打断控制台与表单
  if (state.route.name === 'instance') {
    patch();
    return;
  }

  // 纯计时事件只刷新运行时长文本
  if (reason === 'tick') {
    tickUptimes();
    return;
  }

  // 高频事件（日志、下载进度）不值得重绘整页
  if (reason === 'progress' || reason === 'task' || reason.startsWith('log')) {
    patch();
    return;
  }

  scheduleRender(reason);
});

function tickUptimes() {
  for (const node of mainHost.querySelectorAll('[data-uptime]')) {
    const startedAt = Number(node.dataset.uptime);
    if (startedAt) node.textContent = fmtDuration(Date.now() - startedAt);
  }
}

let renderQueued = false;
function scheduleRender(reason) {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    patch(reason);
  });
}

/** 只刷新侧栏/顶栏等常驻区域，视图本身在实例页由自身订阅处理。 */
function patch() {
  paintSidebar();
  paintTopbar();
}

/* ── 侧边栏 ─────────────────────────────────────────────────────── */

function paintSidebar() {
  const running = state.instances.filter((i) => i.status === 'running').length;

  const navRow = (id, iconName, label, meta) =>
    el(
      'button',
      {
        class: 'navrow',
        'aria-current': String(state.route.name === id),
        onclick: () => {
          // 已经在这一页就别重绘了 —— 官方文档页有搜索框，整页重绘会把焦点和输入丢掉
          if (state.route.name === id) {
            document.querySelector('.main')?.scrollTo({ top: 0, behavior: 'smooth' });
            return;
          }
          notify('route:' + id);
        },
      },
      icon(iconName, 15, 'navrow__icon'),
      el('span', { class: 'navrow__label' }, label),
      meta ? el('span', { class: 'navrow__meta' }, meta) : null,
    );

  mount(
    sidebarHost,
    el(
      'div',
      { class: 'side__list' },
      navRow('dashboard', 'dashboard', '启动台'),
      navRow('market', 'search', '插件市场'),
      navRow('ai', 'sparkle', 'AI 助手'),
      navRow('docs', 'book', '官方文档'),
      navRow('settings', 'settings', '面板设置'),
    ),
    el(
      'div',
      {},
      el(
        'div',
        { class: 'side__group-label', style: { display: 'flex', alignItems: 'center', gap: '6px' } },
        '服务器实例',
        running ? el('span', { class: 'badge badge--ok badge--mono' }, String(running)) : null,
      ),
      el(
        'div',
        { class: 'side__list' },
        state.instances.length
          ? state.instances.map((i) =>
              el(
                'button',
                {
                  class: 'navrow',
                  'aria-current': String(state.route.name === 'instance' && state.route.id === i.id),
                  onclick: () => notify('route:instance:' + i.id),
                  title: `${i.name} · ${typeLabel(i.type)} ${i.version}`,
                },
                el('i', { class: `dot dot--${i.status}` }),
                el('span', { class: 'navrow__label' }, i.name),
                el('span', { class: 'navrow__meta' }, String(i.port)),
              ),
            )
          : el('div', { class: 'caption muted', style: { padding: '4px 12px' } }, '还没有实例'),
      ),
    ),
    el(
      'div',
      { style: { marginTop: 'auto' } },
      el(
        'button',
        { class: 'btn btn--block', onclick: () => openCreateWizard(async () => notify('reload')) },
        icon('plus', 15),
        '新建服务器',
      ),
      el(
        'div',
        { class: 'caption muted', style: { padding: '12px 4px 0', lineHeight: '16px' } },
        '数据全部保存在本机 data/ 目录，面板只在需要下载时联网。',
      ),
    ),
  );
}

/* ── 顶栏 ───────────────────────────────────────────────────────── */

function paintTopbar() {
  const sse = state.connections.sse;
  const java = (state.system?.javas || [])[0];

  mount(
    topbarHost,
    el('span', { class: 'eyebrow' }, breadcrumbText()),
    el('div', { class: 'topbar__spacer' }),
    el(
      'span',
      { class: 'badge badge--mono', title: sse ? '与面板的实时通道已连接' : '实时通道断开，正在重连…' },
      el('i', { class: `dot ${sse ? 'dot--running' : 'dot--error'}` }),
      sse ? 'LIVE' : 'RECONNECTING',
    ),
    java
      ? el('span', { class: 'badge badge--mono', title: java.path }, `JAVA ${java.major}`)
      : el('span', { class: 'badge badge--err' }, 'NO JAVA'),
    el(
      'button',
      {
        class: 'iconbtn',
        title: '官方文档：开服、Java、联机、插件、报错排查',
        'aria-label': '打开官方文档',
        onclick: () => notify('route:docs'),
      },
      icon('book', 15),
    ),
    themeSwitch(),
    el(
      'button',
      { class: 'btn btn--primary', onclick: () => openCreateWizard(async () => notify('reload')) },
      icon('plus', 15),
      '一键开服',
    ),
  );
}

function breadcrumbText() {
  const r = state.route;
  if (r.name === 'market') return '插件市场';
  if (r.name === 'docs') return '官方文档';
  if (r.name === 'ai') return 'AI 助手';
  if (r.name === 'settings') return '面板设置';
  if (r.name === 'instance') {
    const inst = state.instances.find((i) => i.id === r.id);
    return inst ? `${inst.name} / ${tabLabel(r.tab)}` : '实例';
  }
  return '启动台';
}

function tabLabel(tab) {
  return (
    {
      console: '控制台',
      connect: '联机',
      properties: '服务器配置',
      files: '文件',
      plugins: '插件 / Mod',
      backups: '备份',
      settings: '实例设置',
    }[tab] || '控制台'
  );
}

/* ── 主区域渲染 ─────────────────────────────────────────────────── */

function render() {
  disposeView?.();
  disposeView = null;
  mainHost.scrollTop = 0;

  const r = state.route;
  const frag = document.createDocumentFragment();

  try {
    if (r.name === 'market') {
      renderMarket(frag);
    } else if (r.name === 'settings') {
      renderSettings(frag);
    } else if (r.name === 'docs') {
      disposeView = renderDocs(frag, r) || null;
    } else if (r.name === 'ai') {
      disposeView = renderAi(frag) || null;
    } else if (r.name === 'instance') {
      disposeView = renderInstance(frag, r.id, r.tab) || null;
    } else {
      disposeView = renderDashboard(frag) || null;
    }
  } catch (err) {
    console.error(err);
    toastError(err, '页面渲染失败');
    frag.appendChild(el('div', { class: 'page' }, el('div', { class: 'card card--flat' }, String(err.message))));
  }

  mount(mainHost, frag);
  paintSidebar();
  paintTopbar();
}

/* ── 启动 ───────────────────────────────────────────────────────── */

window.addEventListener('hashchange', applyRouteFromLocation);

(async function boot() {
  mount(mainHost, el('div', { class: 'page' }, el('div', { class: 'skel', style: { height: '220px' } })));
  try {
    await bootstrap();
  } catch (err) {
    mount(
      mainHost,
      el(
        'div',
        { class: 'page' },
        el('div', { class: 'empty' }, el('div', { class: 'empty__title' }, '面板后端没有响应'), el('div', { class: 'empty__desc' }, String(err.message))),
      ),
    );
    return;
  }
  connectEvents();
  state.route = parseRoute(location.hash);
  render();
})();
