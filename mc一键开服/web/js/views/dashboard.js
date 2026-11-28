import { api } from '../api.js';
import { state, notify, startInstance, stopInstance } from '../state.js';
import {
  el, icon, fmtBytes, fmtDuration, fmtNumber, statusBadge, typeLabel,
  emptyState, toast, toastError, confirmDialog, modal, fmtTime, statTile,
} from '../ui.js';
import { openCreateWizard } from './create.js';

export function renderDashboard(root) {
  const running = state.instances.filter((i) => i.status === 'running').length;
  const players = state.instances.reduce((n, i) => n + (i.players?.length || 0), 0);
  const sys = state.system || {};
  const java = (sys.javas || [])[0];

  root.append(
    heroBand(running),
    el(
      'div',
      { class: 'page' },
      el(
        'div',
        { class: 'grid grid--4' },
        statTile('服务器实例', fmtNumber(state.instances.length), `${running} 台运行中`),
        statTile('在线玩家', fmtNumber(players), players ? '实时统计' : '暂无玩家'),
        statTile('可用内存', sys.freeMemMb ? fmtBytes(sys.freeMemMb * 1024 * 1024) : '—', sys.totalMemMb ? `共 ${fmtBytes(sys.totalMemMb * 1024 * 1024)}` : ''),
        statTile('Java 运行时', java ? `Java ${java.major}` : '未检测到', java ? java.vendor : '请先安装 JDK 21'),
      ),
      serversSection(),
      tipsSection(),
    ),
  );

  // 运行时长每秒原地刷新，避免整页重绘打断交互
  const timer = setInterval(() => tickUptimes(root), 1000);
  tickUptimes(root);
  return () => clearInterval(timer);
}

function tickUptimes(root) {
  for (const node of root.querySelectorAll('[data-uptime]')) {
    const startedAt = Number(node.dataset.uptime);
    if (startedAt) node.textContent = fmtDuration(Date.now() - startedAt);
  }
}

/* ── Hero band：mesh 渐变 + 营销级 pill CTA ─────────────────────── */

function heroBand(running) {
  return el(
    'section',
    { class: 'hero' },
    el('div', { class: 'hero__mesh' }),
    el('div', { class: 'hero__veil' }),
    el(
      'div',
      { class: 'hero__inner' },
      el(
        'span',
        { class: 'eyebrow' },
        el('i', { class: `dot ${running ? 'dot--running' : 'dot--stopped'}` }),
        running ? `${running} 台服务器正在运行` : '本地运行 · 无需注册 · 数据不出本机',
      ),
      el('h1', { class: 'hero__title' }, '开一个 Minecraft 服务器，只需要点一下。'),
      el(
        'p',
        { class: 'hero__lead' },
        '自动下载 Paper / Purpur / Vanilla / Fabric 核心，写好 EULA 与 server.properties，配好内存与端口，然后直接开服。插件和 Mod 也能在面板里搜到就装。',
      ),
      el(
        'div',
        { class: 'hero__cta' },
        el(
          'button',
          { class: 'btn btn--primary btn--pill', onclick: () => openCreateWizard(async () => { await refresh(); }) },
          icon('plus', 17),
          '一键开服',
        ),
        el(
          'button',
          {
            class: 'btn btn--pill btn--outline',
            onclick: () => notify('route:market'),
          },
          icon('search', 16),
          '浏览插件市场',
        ),
        state.system?.javas?.length
          ? el('span', { class: 'badge badge--mono' }, `JAVA ${java_label()}`)
          : el('span', { class: 'badge badge--err' }, '未检测到 Java'),
      ),
    ),
  );
}

function java_label() {
  const j = state.system?.javas?.[0];
  return j ? `${j.major} · ${j.vendor}` : '';
}

/* ── 服务器列表 ─────────────────────────────────────────────────── */

function serversSection() {
  const has = state.instances.length > 0;
  return el(
    'section',
    { class: 'section' },
    el(
      'div',
      { class: 'section__head' },
      el(
        'div',
        {},
        el('h2', { class: 'section__title' }, '我的服务器'),
        el('div', { class: 'section__desc' }, has ? '点击卡片进入控制台、配置与插件管理。' : '还没有服务器，从右上角的「一键开服」开始。'),
      ),
      has
        ? el(
            'button',
            { class: 'btn btn--primary', onclick: () => openCreateWizard(async () => { await refresh(); }) },
            icon('plus', 15),
            '新建',
          )
        : null,
    ),
    has
      ? el('div', { class: 'grid grid--cards' }, ...state.instances.map(instanceCard))
      : emptyState({
          title: '还没有任何服务器',
          desc: '创建一个 Paper 服务器通常只需要 1 分钟：下载核心、生成配置、启动——面板全程自动完成。',
          iconName: 'server',
          action: el(
            'button',
            { class: 'btn btn--primary btn--pill', onclick: () => openCreateWizard(async () => { await refresh(); }) },
            icon('plus', 16),
            '一键开服',
          ),
        }),
  );
}

function instanceCard(inst) {
  const type = typeLabel(inst.type);
  const short = inst.type === 'fabric' ? 'FAB' : inst.type.slice(0, 4).toUpperCase();

  const playBtn =
    inst.status === 'external'
      ? el(
          'button',
          {
            class: 'btn btn--sm btn--danger',
            title: '结束这个不由当前面板启动的进程',
            onclick: async (e) => {
              e.stopPropagation();
              const ok = await confirmDialog({
                title: `结束「${inst.name}」的进程？`,
                message:
                  '这个服务器不是当前面板启动的（多半是上次面板异常退出后留下的）。强制结束不会保存世界，正在玩的玩家会被踢下线。',
                confirmText: '结束进程',
                danger: true,
              });
              if (!ok) return;
              try {
                await api.killExternal(inst.id);
                toast('进程已结束', { kind: 'ok' });
                await refresh();
              } catch (err) {
                toastError(err, '操作失败');
              }
            },
          },
          icon('x', 13),
          '结束进程',
        )
      : inst.status === 'running' || inst.status === 'starting'
        ? el(
            'button',
            {
              class: 'btn btn--sm',
              onclick: async (e) => {
                e.stopPropagation();
                await stopInstance(inst.id, false);
              },
            },
            icon('stop', 13),
            inst.status === 'starting' ? '取消启动' : '停止',
          )
        : el(
            'button',
            {
              class: 'btn btn--sm btn--primary',
              disabled: inst.status === 'stopping',
              onclick: async (e) => {
                e.stopPropagation();
                await startInstance(inst.id);
              },
            },
            icon('play', 13),
            '启动',
          );

  return el(
    'article',
    {
      class: 'icard',
      tabindex: '0',
      role: 'button',
      onclick: () => notify('route:instance:' + inst.id),
      onkeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          notify('route:instance:' + inst.id);
        }
      },
    },
    el(
      'div',
      { class: 'icard__top' },
      el('div', { class: 'icard__icon' }, short),
      el(
        'div',
        { style: { flex: '1', minWidth: '0' } },
        el('div', { class: 'icard__name' }, inst.name),
        el('div', { class: 'icard__sub' }, `${type} ${inst.version}${inst.build ? ' · ' + inst.build : ''}`),
      ),
      statusBadge(inst.status),
    ),
    el(
      'div',
      { class: 'icard__desc' },
      inst.status === 'error' && inst.lastError
        ? `启动异常：${inst.lastError}`
        : inst.status === 'external'
          ? `面板发现端口 ${inst.port} 上有一个 java 进程（PID ${inst.externalPid}），但它不是当前面板启动的，看不到它的控制台。`
          : inst.status === 'running'
            ? `监听端口 ${inst.port}，已运行 ${fmtDuration(inst.uptimeMs)}。`
            : `端口 ${inst.port} · 最大内存 ${inst.memoryMb} MB · 创建于 ${fmtRelativeShort(inst.createdAt)}`,
    ),
    el(
      'div',
      { class: 'icard__stats' },
      el('span', {}, '端口 ', el('b', {}, String(inst.port))),
      el('span', {}, '玩家 ', el('b', {}, `${inst.players?.length || 0} / ${maxPlayersOf(inst)}`)),
      el('span', {}, '内存 ', el('b', {}, `${inst.memoryMb}M`)),
      inst.status === 'running' ? el('span', {}, '运行 ', el('b', { 'data-uptime': String(inst.startedAt || '') }, fmtDuration(inst.uptimeMs))) : null,
    ),
    el(
      'div',
      { class: 'icard__actions' },
      playBtn,
      el(
        'button',
        {
          class: 'btn btn--sm',
          onclick: (e) => {
            e.stopPropagation();
            notify('route:instance:' + inst.id);
          },
        },
        icon('terminal', 13),
        '控制台',
      ),
      el('div', { class: 'spacer' }),
      el(
        'button',
        {
          class: 'iconbtn iconbtn--plain',
          title: '更多操作',
          onclick: (e) => {
            e.stopPropagation();
            openInstanceMenu(inst);
          },
        },
        icon('menu', 15),
      ),
    ),
  );
}

function maxPlayersOf(inst) {
  return inst.maxPlayers || 20;
}

function fmtRelativeShort(ts) {
  if (!ts) return '—';
  const d = Math.floor((Date.now() - ts) / 86400000);
  return d > 0 ? `${d} 天前` : '今天';
}

/* ── 实例更多操作 ───────────────────────────────────────────────── */

function openInstanceMenu(inst) {
  const m = modal({
    title: inst.name,
    desc: `${typeLabel(inst.type)} ${inst.version} · ${inst.status === 'running' ? '运行中' : '已停止'}`,
    body: el(
      'div',
      { class: 'stack stack--xs' },
      menuRow('terminal', '打开控制台', () => { m.close(); notify('route:instance:' + inst.id); }),
      menuRow('sliders', '编辑服务器配置', () => { m.close(); notify('route:instance:' + inst.id + ':properties'); }),
      menuRow('plug', '管理插件 / Mod', () => { m.close(); notify('route:instance:' + inst.id + ':plugins'); }),
      menuRow('archive', '备份与恢复', () => { m.close(); notify('route:instance:' + inst.id + ':backups'); }),
      menuRow('settings', '实例设置', () => { m.close(); notify('route:instance:' + inst.id + ':settings'); }),
      el('hr', { class: 'hairline' }),
      menuRow('trash', '删除这个服务器', async () => {
        m.close();
        const ok = await confirmDialog({
          title: `删除「${inst.name}」？`,
          message: '将从面板移除该实例。世界存档会保留在 data/servers 下，需要彻底删除请勾选下一步。',
          confirmText: '继续',
          danger: true,
        });
        if (!ok) return;
        const wipe = await confirmDialog({
          title: '同时删除服务器文件？',
          message: '选择「彻底删除」会连世界存档、插件与日志一起删掉，无法恢复。选择「仅移除」只从面板列表里去掉。',
          confirmText: '彻底删除',
          danger: true,
        });
        try {
          await api.deleteInstance(inst.id, wipe);
          toast(`已删除 ${inst.name}`, { kind: 'ok' });
          await refresh();
        } catch (err) {
          toastError(err, '删除失败');
        }
      }, 'danger'),
    ),
  });
}

function menuRow(iconName, label, onClick, tone = '') {
  return el(
    'button',
    {
      class: 'navrow',
      style: tone === 'danger' ? { color: 'var(--error)' } : {},
      onclick: onClick,
    },
    icon(iconName, 15, 'navrow__icon'),
    el('span', { class: 'navrow__label' }, label),
    icon('chevron', 14),
  );
}

/* ── 使用提示 ───────────────────────────────────────────────────── */

function tipsSection() {
  const tips = [
    {
      title: '让朋友连进来',
      body: '把本机内网 IP 发给同一局域网的伙伴即可。公网联机需要在路由器做端口映射，或使用内网穿透。',
      icon: 'users',
    },
    {
      title: '选哪一个核心',
      body: 'Paper 兼容原版且性能最好，绝大多数情况选它。想装 Mod 选 Fabric。只有需要纯净原版行为时才用 Vanilla。',
      icon: 'cpu',
    },
    {
      title: '内存怎么给',
      body: '小型生存服 2–4 GB 足够。分配过多反而会因为 GC 停顿变卡，记得给系统留至少 2 GB。',
      icon: 'sliders',
    },
  ];
  return el(
    'section',
    { class: 'section' },
    el('h2', { class: 'section__title' }, '开服之后，你可能会问'),
    el('div', { class: 'section__desc' }, '面板把这些常见问题都做成了可点的按钮，而不是文档。'),
    el(
      'div',
      { class: 'grid grid--3', style: { marginTop: '16px' } },
      ...tips.map((t) =>
        el(
          'div',
          { class: 'card card--flat' },
          el('div', { class: 'row' }, el('div', { class: 'icard__icon', style: { width: '30px', height: '30px' } }, icon(t.icon, 15))),
          el('div', { class: 'card__title', style: { marginTop: '12px' } }, t.title),
          el('div', { class: 'card__desc' }, t.body),
        ),
      ),
    ),
  );
}

export async function refresh() {
  const { instances } = await api.instances();
  state.instances = instances;
  notify('instances');
}
