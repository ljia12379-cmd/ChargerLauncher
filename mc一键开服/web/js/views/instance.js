import { api } from '../api.js';
import { state, notify, startInstance, stopInstance } from '../state.js';
import { bus } from '../events.js';
import {
  el, icon, mount, fmtBytes, fmtDuration, fmtNumber, fmtTime, fmtRelative,
  statusBadge, typeLabel, toast, toastError, confirmDialog, modal, statTile, copyText, copyRow,
} from '../ui.js';

const TABS = [
  { id: 'console', label: '控制台' },
  { id: 'connect', label: '联机' },
  { id: 'properties', label: '服务器配置' },
  { id: 'files', label: '文件' },
  { id: 'plugins', label: '插件 / Mod' },
  { id: 'backups', label: '备份' },
  { id: 'settings', label: '实例设置' },
];

export function renderInstance(root, id, tab = 'console') {
  const inst = state.instances.find((i) => i.id === id);
  if (!inst) {
    root.append(
      el(
        'div',
        { class: 'page' },
        el('div', { class: 'empty' }, el('div', { class: 'empty__title' }, '找不到这个服务器'), el('div', { class: 'empty__desc' }, '它可能已经被删除了。')),
      ),
    );
    return () => {};
  }

  const body = el('div', { class: 'page' });
  const head = detailHeader(inst, tab);
  root.append(head.node, body);

  const cleanup = head.cleanup;
  let tabCleanup = null;

  const paint = () => {
    tabCleanup?.();
    tabCleanup = null;
    const render = TAB_RENDER[tab] || TAB_RENDER.console;
    const out = render(inst);
    mount(body, out.node);
    tabCleanup = out.cleanup || null;
  };
  paint();

  const unsub = bus.on((e) => {
    if (e.type === 'instance' && e.id === inst.id) {
      const fresh = state.instances.find((i) => i.id === inst.id);
      if (fresh) {
        inst.status = fresh.status;
        inst.lastError = fresh.lastError;
        inst.uptimeMs = fresh.uptimeMs;
        inst.players = fresh.players;
      }
    }
  });

  return () => {
    cleanup?.();
    tabCleanup?.();
    unsub();
  };
}

/* ── 详情页头部 ─────────────────────────────────────────────────── */

function detailHeader(inst, activeTab) {
  const actions = el('div', { class: 'row' });
  const statusHost = el('div', { class: 'dhead__status' });
  let isRunning = inst.status === 'running' || inst.status === 'starting' || inst.status === 'stopping';

  function paintStatus() {
    isRunning = inst.status === 'running' || inst.status === 'starting' || inst.status === 'stopping';
    mount(
      statusHost,
      el('i', { class: `dot dot--${inst.status}` }),
      el('b', {}, { running: 'RUNNING', starting: 'STARTING', stopping: 'STOPPING', stopped: 'STOPPED', error: 'ERROR', external: 'EXTERNAL' }[inst.status] || 'STOPPED'),
      inst.status === 'running' ? el('span', {}, fmtDuration(inst.uptimeMs)) : null,
      inst.status === 'external' ? el('span', {}, `PID ${inst.externalPid}`) : null,
    );

    mount(
      actions,
      inst.status === 'external'
        ? el(
            'button',
            {
              class: 'btn btn--danger',
              title: '结束这个不由当前面板启动的进程',
              onclick: async () => {
                const ok = await confirmDialog({
                  title: '结束这个进程？',
                  message:
                    '它的控制台不在面板里，面板没法优雅地保存世界。强制结束可能造成区块损坏，正在玩的玩家会被踢下线。',
                  confirmText: '结束进程',
                  danger: true,
                });
                if (!ok) return;
                try {
                  await api.killExternal(inst.id);
                  toast('进程已结束', { kind: 'ok' });
                  notify('reload');
                } catch (err) {
                  toastError(err, '操作失败');
                }
              },
            },
            icon('x', 14),
            '结束进程',
          )
        : isRunning
          ? el('button', { class: 'btn', onclick: () => stopInstance(inst.id, false) }, icon('stop', 14), '停止')
          : el(
              'button',
              { class: 'btn btn--primary', disabled: inst.status === 'stopping', onclick: () => startInstance(inst.id) },
              icon('play', 14),
              '启动',
            ),
      isRunning
        ? el('button', { class: 'btn btn--danger', title: '强制结束进程', onclick: () => forceStop(inst) }, icon('x', 14), '强制')
        : null,
      el('button', { class: 'iconbtn', title: '刷新', onclick: () => notify('reload') }, icon('refresh', 15)),
    );
  }
  paintStatus();

  const tabsHost = el('div', { class: 'tabs' });
  function paintTabs() {
    mount(
      tabsHost,
      ...TABS.map((t) =>
        el(
          'button',
          {
            class: 'tab',
            role: 'tab',
            'aria-selected': String(t.id === activeTab),
            onclick: () => {
              if (t.id === activeTab) return;
              notify('route:instance:' + inst.id + ':' + t.id);
            },
          },
          t.label,
        ),
      ),
    );
  }
  paintTabs();

  const node = el(
    'div',
    { class: 'dhead' },
    el(
      'div',
      { class: 'dhead__inner' },
      el(
        'div',
        { class: 'dhead__top' },
        el('div', { class: 'dhead__icon' }, inst.type === 'fabric' ? 'FAB' : inst.type.slice(0, 4).toUpperCase()),
        el(
          'div',
          { style: { minWidth: '0' } },
          el('div', { class: 'dhead__name truncate' }, inst.name),
          el(
            'div',
            { class: 'dhead__meta' },
            el('span', { class: 'badge badge--mono' }, `${typeLabel(inst.type)} ${inst.version}`),
            el('span', { class: 'badge badge--mono' }, `端口 ${inst.port}`),
            el('span', { class: 'badge badge--mono' }, `${inst.memoryMb} MB`),
            inst.build ? el('span', { class: 'badge badge--mono' }, String(inst.build)) : null,
          ),
        ),
        el('div', { class: 'spacer' }),
        statusHost,
        actions,
      ),
      el('div', { class: 'dhead__tabs' }, tabsHost),
    ),
  );

  const unsub = bus.on((e) => {
    if ((e.type === 'instance' || e.type === 'players') && e.id === inst.id) {
      paintStatus();
    }
  });
  const tick = setInterval(paintStatus, 1000);

  return {
    node,
    cleanup: () => {
      unsub();
      clearInterval(tick);
    },
  };
}

async function forceStop(inst) {
  const ok = await confirmDialog({
    title: '强制结束进程？',
    message: '强制结束不会保存世界，可能造成区块损坏。只有在服务器卡死、无法正常停止时才这么做。',
    confirmText: '强制结束',
    danger: true,
  });
  if (ok) await stopInstance(inst.id, true);
}

/* ── Tab: 控制台 ────────────────────────────────────────────────── */

function tabConsole(inst) {
  const logHost = el('div', { class: 'console__log' });
  const input = el('input', {
    placeholder: '输入服务器指令，例如 say 大家好 / op Steve / whitelist add Alex',
    spellcheck: 'false',
    onkeydown: (e) => {
      if (e.key === 'Enter') send();
      if (e.key === 'ArrowUp') historyPrev();
    },
  });
  const sendBtn = el('button', { onclick: send }, '发送');

  const history = [];
  let historyIdx = -1;

  function historyPrev() {
    if (!history.length) return;
    historyIdx = Math.min(historyIdx + 1, history.length - 1);
    input.value = history[historyIdx] || '';
  }

  async function send() {
    const cmd = input.value.trim();
    if (!cmd) return;
    history.unshift(cmd);
    historyIdx = -1;
    input.value = '';
    try {
      await api.command(inst.id, cmd);
    } catch (err) {
      toastError(err, '指令发送失败');
    }
  }

  function lineClass(stream, text) {
    if (stream === 'stderr') return 'console__line--stderr';
    if (stream === 'system' || stream === 'input') return 'console__line--system';
    if (/\b(WARN|WARNING)\b/.test(text)) return 'console__line--warn';
    if (/\b(ERROR|SEVERE|Exception)\b/.test(text)) return 'console__line--stderr';
    return '';
  }

  function appendLines(entries) {
    const atBottom = logHost.scrollHeight - logHost.scrollTop - logHost.clientHeight < 60;
    for (const e of entries) {
      logHost.appendChild(el('div', { class: lineClass(e.stream, e.line) }, e.line));
    }
    while (logHost.childElementCount > 3000) logHost.removeChild(logHost.firstChild);
    if (atBottom) logHost.scrollTop = logHost.scrollHeight;
  }

  api
    .logs(inst.id, 800)
    .then(({ logs }) => {
      logHost.replaceChildren();
      if (!logs.length) {
        logHost.appendChild(el('div', { class: 'console__empty' }, '暂无输出。点击「启动」后日志会实时出现在这里。'));
      } else {
        appendLines(logs);
        logHost.scrollTop = logHost.scrollHeight;
      }
      input.disabled = inst.status !== 'running';
      sendBtn.disabled = inst.status !== 'running';
    })
    .catch((err) => {
      logHost.replaceChildren(el('div', { class: 'console__line--stderr' }, String(err.message)));
    });

  const off = bus.on((e) => {
    if (e.type === 'log' && e.id === inst.id) appendLines([{ line: e.line, stream: e.stream }]);
    if (e.type === 'instance' && e.id === inst.id) {
      const live = e.status === 'running';
      input.disabled = !live;
      sendBtn.disabled = !live;
    }
  });

  const consoleNode = el(
    'div',
    { class: 'console' },
    el(
      'div',
      { class: 'console__bar' },
      el(
        'div',
        { class: 'console__dots' },
        el('i', { style: { background: 'var(--term-dot-red)' } }),
        el('i', { style: { background: 'var(--term-dot-amber)' } }),
        el('i', { style: { background: 'var(--term-dot-green)' } }),
      ),
      el('span', { class: 'console__title' }, `${inst.name} · stdout`),
      el('div', { class: 'spacer' }),
      el(
        'button',
        { class: 'tab', style: { height: '22px', color: 'var(--term-mute)', background: 'transparent' }, onclick: () => logHost.replaceChildren() },
        '清屏',
      ),
    ),
    logHost,
    el('div', { class: 'console__input' }, input, sendBtn),
  );

  /* 右侧侧栏 */
  const playersHost = el('div', { class: 'stack stack--xs' });
  function paintPlayers() {
    const players = inst.players || [];
    mount(
      playersHost,
      players.length
        ? el(
            'div',
            { class: 'row row--wrap', style: { gap: '6px' } },
            ...players.map((p) => el('span', { class: 'badge badge--ok' }, p)),
          )
        : el('div', { class: 'caption muted' }, inst.status === 'running' ? '当前没有玩家在线。' : '服务器未运行。'),
    );
  }
  paintPlayers();

  const quick = [
    ['列出玩家', 'list'],
    ['保存世界', 'save-all'],
    ['广播消息', 'say 服务器将在 5 分钟后重启'],
    ['切换白天', 'time set day'],
    ['切换晴天', 'weather clear'],
    ['重载白名单', 'whitelist reload'],
  ];

  const sidebar = el(
    'div',
    { class: 'stack stack--md' },
    el(
      'div',
      { class: 'card card--flat' },
      el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, '在线玩家'), el('span', { class: 'badge badge--mono' }, `${(inst.players || []).length} / ${inst.maxPlayers || 20}`)),
      playersHost,
    ),
    el(
      'div',
      { class: 'card card--flat' },
      el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, '快捷指令')),
      el(
        'div',
        { class: 'stack stack--xs' },
        ...quick.map(([label, cmd]) =>
          el(
            'button',
            {
              class: 'navrow',
              disabled: inst.status !== 'running',
              onclick: async () => {
                try {
                  await api.command(inst.id, cmd);
                } catch (err) {
                  toastError(err);
                }
              },
            },
            icon('terminal', 14, 'navrow__icon'),
            el('span', { class: 'navrow__label' }, label),
            el('span', { class: 'navrow__meta mono' }, cmd.split(' ')[0]),
          ),
        ),
      ),
    ),
    infoCard(inst),
  );

  const offPlayers = bus.on((e) => {
    if (e.type === 'players' && e.id === inst.id) {
      inst.players = e.players || [];
      paintPlayers();
    }
    if (e.type === 'instance' && e.id === inst.id) {
      inst.status = e.status;
      paintPlayers();
    }
  });

  return {
    node: el(
      'div',
      { class: 'split' },
      el('div', { class: 'console-wrap' }, consoleNode),
      sidebar,
    ),
    cleanup: () => {
      off();
      offPlayers();
    },
  };
}

function infoCard(inst) {
  const isInstaller = inst.type === 'forge' || inst.type === 'neoforge';
  const rows = [
    ['类型', typeLabel(inst.type)],
    ['版本', inst.version],
    ['端口', String(inst.port)],
    ['最大内存', `${inst.memoryMb} MB`],
    // Forge/NeoForge 装完之后安装器就被删了，核心文件不是单个 jar，
    // 所以这里显示加载器版本和实际的启动方式，而不是一个已经不存在的文件名
    isInstaller
      ? ['加载器', `${typeLabel(inst.type)} ${inst.loaderVersion || inst.build || ''}`.trim()]
      : ['核心文件', inst.jar || 'server.jar'],
    isInstaller
      ? ['启动方式', inst.launch?.mode === 'args' ? '参数文件（libraries）' : inst.launch?.mode === 'jar' ? 'universal jar' : '未知']
      : null,
    ['创建时间', fmtTime(inst.createdAt)],
    ['累计运行', fmtDuration(inst.playtimeMs || 0)],
  ].filter(Boolean);
  return el(
    'div',
    { class: 'card card--flat' },
    el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, '实例信息')),
    el(
      'table',
      { class: 'table' },
      el(
        'tbody',
        {},
        ...rows.map(([k, v]) => el('tr', {}, el('td', { class: 'muted', style: { width: '88px' } }, k), el('td', { class: 'truncate' }, v))),
      ),
    ),
  );
}

/* ── Tab: server.properties ─────────────────────────────────────── */

function tabProperties(inst) {
  const host = el('div', { class: 'stack stack--lg' });
  const dirty = new Map();

  const saveBar = el(
    'div',
    {
      class: 'row row--wrap',
      style: {
        position: 'sticky',
        bottom: '0',
        zIndex: '20',
        width: '100%',
        maxWidth: '100%',
        boxSizing: 'border-box',
        background: 'var(--canvas-soft)',
        borderTop: '1px solid var(--hairline)',
        padding: '12px 0',
        gap: '8px',
      },
    },
    el('span', { class: 'caption muted', style: { flex: '1 1 240px', minWidth: '0' } }, '修改后需要重启服务器才会完全生效，部分设置支持 /reload。'),
    el('button', { class: 'btn', onclick: () => render() }, '放弃修改'),
    el('button', {
      class: 'btn btn--primary',
      onclick: async (e) => {
        const btn = e.currentTarget;
        if (!dirty.size) return toast('没有需要保存的修改', { kind: 'info' });
        btn.disabled = true;
        btn.textContent = '保存中…';
        try {
          await api.saveProperties(inst.id, Object.fromEntries(dirty));
          dirty.clear();
          toast('配置已写入 server.properties', { kind: 'ok' });
          await refreshOne(inst.id);
        } catch (err) {
          toastError(err, '保存失败');
        } finally {
          btn.disabled = false;
          btn.textContent = '保存修改';
        }
      },
    }, '保存修改'),
  );

  function field(f) {
    const current = String(inst.__props?.[f.key] ?? '');
    const commit = (v) => {
      dirty.set(f.key, String(v));
      inst.__props[f.key] = String(v);
    };

    let input;
    if (f.type === 'boolean') {
      input = el(
        'label',
        { class: 'switch' },
        el('input', { type: 'checkbox', checked: current === 'true', onchange: (e) => commit(e.target.checked) }),
        el('i', { class: 'switch__track' }),
        el('span', { class: 'switch__label' }, current === 'true' ? '开启' : '关闭'),
      );
    } else if (f.type === 'select') {
      input = el(
        'select',
        { class: 'select', onchange: (e) => commit(e.target.value) },
        ...f.options.map((o) => el('option', { value: o, selected: o === current }, o)),
      );
    } else {
      input = el('input', {
        class: 'input',
        type: f.type === 'number' ? 'number' : 'text',
        value: current,
        min: f.min,
        max: f.max,
        onchange: (e) => commit(e.target.value),
      });
    }

    return el(
      'div',
      { class: 'prop' },
      el(
        'div',
        {},
        el('div', { class: 'prop__label' }, f.label),
        el('div', { class: 'prop__key' }, f.key),
        f.help ? el('div', { class: 'prop__help' }, f.help) : null,
      ),
      input,
    );
  }

  async function render() {
    dirty.clear();
    host.replaceChildren(el('div', { class: 'skel', style: { height: '320px' } }));
    try {
      const { schema, values } = await api.properties(inst.id);
      inst.__props = values;
      mount(
        host,
        ...schema.map((group) =>
          el(
            'div',
            { class: 'card card--flat' },
            el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, group.group), el('span', { class: 'badge badge--mono' }, `${group.fields.length} 项`)),
            el('div', {}, ...group.fields.map(field)),
          ),
        ),
        saveBar,
      );
    } catch (err) {
      mount(host, el('div', { class: 'card card--flat' }, String(err.message)));
    }
  }

  render();
  return { node: host };
}

async function refreshOne(id) {
  try {
    const { instance } = await api.instance(id);
    const idx = state.instances.findIndex((i) => i.id === id);
    if (idx >= 0) state.instances[idx] = instance;
    notify('instances');
  } catch {
    /* ignore */
  }
}

/* ── Tab: 文件 ──────────────────────────────────────────────────── */

function tabFiles(inst) {
  const host = el('div', { class: 'stack stack--md' });
  const crumbs = el('div', { class: 'crumbs' });
  const listHost = el('div', { class: 'filelist' });
  let cwd = '.';

  async function load(p = '.') {
    cwd = p;
    listHost.replaceChildren(el('div', { class: 'skel', style: { height: '40px', margin: '8px' } }));
    try {
      const { path: cur, entries } = await api.files(inst.id, p);

      mount(
        crumbs,
        el('button', { onclick: () => load('.') }, '根目录'),
        ...cur
          .split('/')
          .filter((x) => x && x !== '.')
          .map((seg, i, arr) =>
            el(
              'span',
              { class: 'row', style: { gap: '4px' } },
              icon('chevron', 11),
              el('button', { onclick: () => load(arr.slice(0, i + 1).join('/')) }, seg),
            ),
          ),
      );

      if (!entries.length) {
        mount(listHost, el('div', { class: 'caption muted', style: { padding: '16px' } }, '这个文件夹是空的。'));
        return;
      }

      mount(
        listHost,
        ...entries.map((e) =>
          el(
            'button',
            {
              class: 'filerow',
              onclick: () => (e.dir ? load(`${cur === '.' ? '' : cur + '/'}${e.name}`) : openEditor(cur, e)),
            },
            icon(e.dir ? 'folder' : e.editable ? 'terminal' : 'archive', 15),
            el('span', { class: 'filerow__name' }, e.name),
            e.dir ? el('span', { class: 'filerow__size' }, '文件夹') : el('span', { class: 'filerow__size' }, fmtBytes(e.size)),
            el('span', { class: 'filerow__size' }, fmtRelative(e.mtime)),
          ),
        ),
      );
    } catch (err) {
      mount(listHost, el('div', { class: 'caption', style: { color: 'var(--error)', padding: '16px' } }, err.message));
    }
  }

  async function openEditor(dir, entry) {
    const rel = `${dir === '.' ? '' : dir + '/'}${entry.name}`;
    let content = '';
    try {
      const res = await api.readFile(inst.id, rel);
      content = res.content;
    } catch (err) {
      return toastError(err, '无法打开文件');
    }

    const area = el('textarea', { class: 'textarea textarea--mono', style: { minHeight: '340px', width: '100%' }, spellcheck: 'false' });
    area.value = content;

    const m = modal({
      title: entry.name,
      desc: rel,
      wide: true,
      body: area,
      footer: [
        el('span', { class: 'caption muted' }, `${content.split('\n').length} 行 · ${fmtBytes(entry.size)}`),
        el('div', { class: 'spacer' }),
        el('button', { class: 'btn', onclick: () => m.close() }, '取消'),
        el('button', {
          class: 'btn btn--primary',
          onclick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              await api.writeFile(inst.id, rel, area.value);
              toast(`${entry.name} 已保存`, { kind: 'ok' });
              m.close();
              load(cwd);
            } catch (err) {
              toastError(err, '保存失败');
            } finally {
              e.currentTarget.disabled = false;
            }
          },
        }, '保存'),
      ],
    });
  }

  load('.');
  return {
    node: el(
      'div',
      { class: 'card card--flat' },
      el('div', { class: 'card__head', style: { marginBottom: '8px' } }, el('div', { class: 'card__title' }, '服务器文件'), el('div', { class: 'spacer' }), el('button', { class: 'btn btn--sm', onclick: () => load(cwd) }, icon('refresh', 13), '刷新')),
      crumbs,
      el('hr', { class: 'hairline' }),
      listHost,
    ),
  };
}

/* ── Tab: 插件 / Mod ────────────────────────────────────────────── */

function tabPlugins(inst) {
  const isMod = inst.type === 'fabric';
  const supported = ['paper', 'purpur', 'fabric', 'velocity', 'waterfall'].includes(inst.type);

  const installedHost = el('div', { class: 'stack stack--xs' });
  const resultsHost = el('div', { class: 'grid grid--two' });

  const query = el('input', { class: 'input', placeholder: isMod ? '搜索 Mod，例如 lithium / jei' : '搜索插件，例如 EssentialsX / LuckPerms' });
  const searchBtn = el('button', { class: 'btn btn--primary', onclick: () => doSearch() }, icon('search', 14), '搜索');
  query.addEventListener('keydown', (e) => e.key === 'Enter' && doSearch());

  async function loadInstalled() {
    installedHost.replaceChildren(el('div', { class: 'skel', style: { height: '44px' } }));
    try {
      const { installed } = await api.plugins(inst.id);
      if (!installed.length) {
        mount(installedHost, el('div', { class: 'caption muted' }, `还没有安装任何${isMod ? ' Mod' : '插件'}。`));
        return;
      }
      mount(
        installedHost,
        ...installed.map((p) =>
          el(
            'div',
            { class: 'filerow', style: { cursor: 'default' } },
            icon('archive', 15),
            el('span', { class: 'filerow__name', style: p.disabled ? { opacity: '0.5', textDecoration: 'line-through' } : {} }, p.name),
            el('span', { class: 'filerow__size' }, fmtBytes(p.size)),
            el(
              'button',
              {
                class: 'btn btn--sm',
                title: p.disabled ? '启用' : '停用',
                onclick: async () => {
                  try {
                    await api.togglePlugin(inst.id, p.name);
                    loadInstalled();
                  } catch (err) {
                    toastError(err);
                  }
                },
              },
              p.disabled ? '启用' : '停用',
            ),
            el(
              'button',
              {
                class: 'btn btn--sm btn--danger',
                onclick: async () => {
                  const ok = await confirmDialog({ title: `删除 ${p.name}？`, message: '文件会从服务器目录里删除。', confirmText: '删除', danger: true });
                  if (!ok) return;
                  try {
                    await api.removePlugin(inst.id, p.name);
                    loadInstalled();
                    toast('已删除', { kind: 'ok' });
                  } catch (err) {
                    toastError(err);
                  }
                },
              },
              icon('trash', 12),
            ),
          ),
        ),
      );
    } catch (err) {
      mount(installedHost, el('div', { class: 'caption', style: { color: 'var(--error)' } }, err.message));
    }
  }

  async function doSearch(offset = 0) {
    const q = query.value.trim();
    if (!q) return;
    resultsHost.replaceChildren(el('div', { class: 'skel', style: { height: '90px' } }), el('div', { class: 'skel', style: { height: '90px' } }));
    try {
      const res = await api.search({ q, type: inst.type, version: inst.version, limit: 20, offset });
      if (!res.hits.length) {
        mount(resultsHost, el('div', { class: 'caption muted' }, `没有找到适配 ${typeLabel(inst.type)} ${inst.version} 的结果。试试换个关键词，或清空版本筛选。`));
        return;
      }
      mount(resultsHost, ...res.hits.map((h) => pluginCard(h)));
    } catch (err) {
      mount(resultsHost, el('div', { class: 'caption', style: { color: 'var(--error)' } }, `搜索失败：${err.message}`));
    }
  }

  function pluginCard(hit) {
    const btn = el('button', { class: 'btn btn--sm btn--primary' }, icon('download', 12), '安装');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = '安装中…';
      try {
        const res = await api.installPlugin(inst.id, { projectId: hit.id });
        toast(`${res.file} 已安装到 ${res.folder}/`, { kind: 'ok', title: '安装成功' });
        loadInstalled();
      } catch (err) {
        toastError(err, '安装失败');
      } finally {
        btn.disabled = false;
        btn.replaceChildren(icon('download', 12), document.createTextNode('安装'));
      }
    });

    return el(
      'div',
      { class: 'pcard' },
      hit.icon ? el('img', { class: 'pcard__icon', src: hit.icon, alt: '', loading: 'lazy' }) : el('div', { class: 'pcard__icon' }),
      el(
        'div',
        { class: 'pcard__body' },
        el('div', { class: 'pcard__title truncate' }, hit.title),
        el('div', { class: 'pcard__desc' }, hit.description),
        el(
          'div',
          { class: 'pcard__meta' },
          el('span', { class: 'badge badge--mono' }, `${fmtNumber(hit.downloads)} 次下载`),
          el('span', { class: isMod ? 'badge badge--violet' : 'badge badge--info' }, isMod ? 'Mod' : '插件'),
          hit.serverSide === 'unsupported' ? el('span', { class: 'badge badge--warn' }, '仅客户端') : null,
          ...(hit.categories || []).filter((c) => !['mod', 'plugin'].includes(c)).slice(0, 3).map((c) => el('span', { class: 'badge' }, c)),
        ),
      ),
      el('div', { style: { display: 'flex', alignItems: 'center' } }, btn),
    );
  }

  loadInstalled();

  if (!supported) {
    return {
      node: el(
        'div',
        {},
        el(
          'div',
          { class: 'empty' },
          el('div', { class: 'empty__art' }, icon('warn', 24)),
          el('div', { class: 'empty__title' }, `${typeLabel(inst.type)} 不支持插件或 Mod`),
          el('div', { class: 'empty__desc' }, 'Vanilla 是官方原版核心，要装插件请改用 Paper / Purpur，要装 Mod 请改用 Fabric。'),
        ),
      ),
    };
  }

  return {
    node: el(
      'div',
      { class: 'stack stack--lg' },
      el(
        'div',
        { class: 'card card--flat' },
        el(
          'div',
          { class: 'card__head' },
          el('div', {}, el('div', { class: 'card__title' }, `已安装的${isMod ? ' Mod' : '插件'}`), el('div', { class: 'card__desc' }, isMod ? '位于 mods/ 文件夹' : '位于 plugins/ 文件夹')),
          el('button', { class: 'btn btn--sm', onclick: loadInstalled }, icon('refresh', 13), '刷新'),
        ),
        installedHost,
      ),
      el(
        'div',
        { class: 'card card--flat' },
        el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, `从 Modrinth 搜索${isMod ? ' Mod' : '插件'}`), el('span', { class: 'badge badge--mono' }, `已按 ${typeLabel(inst.type)} ${inst.version} 过滤`)),
        el('div', { class: 'input-group', style: { marginBottom: '16px' } }, query, searchBtn),
        resultsHost,
      ),
    ),
  };
}

/* ── Tab: 备份 ──────────────────────────────────────────────────── */

function tabBackups(inst) {
  const host = el('div', { class: 'stack stack--xs' });

  const noteInput = el('input', { class: 'input', placeholder: '备注（可选），例如：加完新插件之前' });

  async function load() {
    host.replaceChildren(el('div', { class: 'skel', style: { height: '60px' } }));
    try {
      const { backups } = await api.backups(inst.id);
      if (!backups.length) {
        mount(host, el('div', { class: 'caption muted' }, '还没有备份。备份会打包整个世界文件夹、配置和插件（跳过 logs/）。'));
        return;
      }
      mount(
        host,
        ...backups.map((b) =>
          el(
            'div',
            { class: 'filerow', style: { cursor: 'default' } },
            icon('archive', 15),
            el('div', { class: 'stack', style: { flex: '1', minWidth: '0' } }, el('span', { class: 'filerow__name' }, b.file), b.note ? el('span', { class: 'caption muted' }, b.note) : null),
            el('span', { class: 'filerow__size' }, fmtBytes(b.size)),
            el('span', { class: 'filerow__size' }, fmtRelative(b.at)),
            el('a', { class: 'btn btn--sm', href: `/api/instances/${inst.id}/backups/download?file=${encodeURIComponent(b.file)}`, download: '' }, icon('download', 12), '下载'),
            el(
              'button',
              {
                class: 'btn btn--sm btn--danger',
                onclick: async () => {
                  const ok = await confirmDialog({ title: '删除这个备份？', message: b.file, confirmText: '删除', danger: true });
                  if (!ok) return;
                  try {
                    await api.deleteBackup(inst.id, b.file);
                    load();
                  } catch (err) {
                    toastError(err);
                  }
                },
              },
              icon('trash', 12),
            ),
          ),
        ),
      );
    } catch (err) {
      mount(host, el('div', { class: 'caption', style: { color: 'var(--error)' } }, err.message));
    }
  }

  const makeBtn = el(
    'button',
    {
      class: 'btn btn--primary',
      onclick: async () => {
        makeBtn.disabled = true;
        makeBtn.textContent = '打包中…';
        try {
          const { backup } = await api.createBackup(inst.id, noteInput.value.trim());
          toast(`已生成 ${backup.file}（${fmtBytes(backup.size)}）`, { kind: 'ok', title: '备份完成' });
          noteInput.value = '';
          load();
        } catch (err) {
          toastError(err, '备份失败');
        } finally {
          makeBtn.disabled = false;
          makeBtn.replaceChildren(icon('archive', 14), document.createTextNode('立即备份'));
        }
      },
    },
    icon('archive', 14),
    '立即备份',
  );

  load();

  return {
    node: el(
      'div',
      { class: 'stack stack--md' },
      el(
        'div',
        { class: 'card card--flat' },
        el('div', { class: 'card__head' }, el('div', {}, el('div', { class: 'card__title' }, '创建备份'), el('div', { class: 'card__desc' }, '服务器运行时也可以备份，建议先执行 save-all。最多保留最近 20 份。'))),
        el('div', { class: 'input-group' }, noteInput, makeBtn),
      ),
      el('div', { class: 'card card--flat' }, el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, '备份历史')), host),
    ),
  };
}

/* ── Tab: 实例设置 ──────────────────────────────────────────────── */

function tabSettings(inst) {
  const javas = state.system?.javas || [];

  const nameInput = el('input', { class: 'input', value: inst.name });
  const portInput = el('input', { class: 'input', type: 'number', value: String(inst.port), min: '1', max: '65535' });
  const maxMem = Math.max(1024, (state.system?.totalMemMb || 8192) - 1024);
  const memInput = el('input', { class: 'input', type: 'number', value: String(inst.memoryMb), min: '512', step: '512', max: String(maxMem) });
  const javaSelect = el(
    'select',
    { class: 'select' },
    el('option', { value: '' }, `自动选择（推荐 Java ${state.system?.recommendedJava || 21}+）`),
    ...javas.map((j) => el('option', { value: j.path, selected: inst.javaPath === j.path }, `${j.vendor} ${j.major} — ${j.path}`)),
  );
  const flagsInput = el('textarea', {
    class: 'textarea textarea--mono',
    placeholder: '留空使用面板默认的 G1GC 参数，每行一个参数',
  });
  flagsInput.value = (inst.jvmFlags || []).join('\n');

  return {
    node: el(
      'div',
      { class: 'split' },
      el(
        'div',
        { class: 'stack stack--md' },
        el(
          'div',
          { class: 'card card--flat' },
          el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, '基础设置')),
          el(
            'div',
            { class: 'stack stack--md' },
            el('div', { class: 'field' }, el('label', { class: 'field__label' }, '服务器名称'), nameInput),
            el(
              'div',
              { class: 'grid grid--two' },
              el('div', { class: 'field' }, el('label', { class: 'field__label' }, '端口'), portInput, el('div', { class: 'field__help' }, '会同步写入 server.properties。')),
              el('div', { class: 'field' }, el('label', { class: 'field__label' }, '最大内存 (MB)'), memInput),
            ),
          ),
        ),
        el(
          'div',
          { class: 'card card--flat' },
          el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, 'Java 与 JVM')),
          el(
            'div',
            { class: 'stack stack--md' },
            el('div', { class: 'field' }, el('label', { class: 'field__label' }, 'Java 运行时'), javaSelect, el('div', { class: 'field__help' }, javas.length ? `本机检测到 ${javas.length} 个 JVM。` : '未检测到任何 JVM，请先安装 JDK 21。')),
            el('div', { class: 'field' }, el('label', { class: 'field__label' }, '自定义 JVM 参数'), flagsInput, el('div', { class: 'field__help' }, '留空则使用面板推荐参数（Paper 官方 Aikar 风格 G1GC 调优）。')),
          ),
        ),
        el(
          'div',
          { class: 'row' },
          el(
            'button',
            {
              class: 'btn btn--primary',
              onclick: async (e) => {
                const btn = e.currentTarget;
                btn.disabled = true;
                btn.textContent = '保存中…';
                try {
                  const patch = {
                    name: nameInput.value.trim() || inst.name,
                    port: Number(portInput.value) || inst.port,
                    memoryMb: Number(memInput.value) || inst.memoryMb,
                    javaPath: javaSelect.value,
                    jvmFlags: flagsInput.value.split('\n').map((s) => s.trim()).filter(Boolean),
                  };
                  const { instance } = await api.updateInstance(inst.id, patch);
                  const idx = state.instances.findIndex((i) => i.id === inst.id);
                  if (idx >= 0) state.instances[idx] = instance;
                  notify('instances');
                  toast('设置已保存', { kind: 'ok' });
                } catch (err) {
                  toastError(err, '保存失败');
                } finally {
                  btn.disabled = false;
                  btn.textContent = '保存设置';
                }
              },
            },
            icon('save', 14),
            '保存设置',
          ),
        ),
        dangerZone(inst),
      ),
      el(
        'div',
        { class: 'stack stack--md' },
        infoCard(inst),
        el(
          'div',
          { class: 'card card--flat' },
          el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, '数据目录')),
          el('div', { class: 'mono caption dim', style: { wordBreak: 'break-all' } }, `data/servers/${inst.id}`),
          el('div', { class: 'field__help', style: { marginTop: '8px' } }, '世界存档、插件与配置都在这里。删掉这个文件夹等于彻底重置服务器。'),
        ),
      ),
    ),
  };
}

function dangerZone(inst) {
  return el(
    'div',
    { class: 'card', style: { boxShadow: 'var(--e1)', border: '1px solid var(--error-soft)' } },
    el('div', { class: 'card__head' }, el('div', { class: 'card__title', style: { color: 'var(--error)' } }, '危险操作')),
    el(
      'div',
      { class: 'row row--between row--wrap' },
      el('div', { class: 'small dim', style: { maxWidth: '48ch' } }, '删除实例会先尝试停止服务器。可以选择只从面板移除，或连同世界存档一起删除。'),
      el(
        'button',
        {
          class: 'btn btn--danger',
          onclick: async () => {
            if (['running', 'starting', 'stopping'].includes(inst.status)) {
              return toast('请先停止服务器', { kind: 'warn' });
            }
            const ok = await confirmDialog({ title: `删除「${inst.name}」？`, message: '这一步不可撤销。', confirmText: '继续', danger: true });
            if (!ok) return;
            const wipe = await confirmDialog({ title: '删除服务器文件？', message: '「彻底删除」会连世界存档一起删掉。', confirmText: '彻底删除', danger: true });
            try {
              await api.deleteInstance(inst.id, wipe);
              toast('已删除', { kind: 'ok' });
              const idx = state.instances.findIndex((i) => i.id === inst.id);
              if (idx >= 0) state.instances.splice(idx, 1);
              notify('route:dashboard');
            } catch (err) {
              toastError(err, '删除失败');
            }
          },
        },
        icon('trash', 14),
        '删除实例',
      ),
    ),
  );
}

/* ── Tab: 联机 / 内网穿透 ───────────────────────────────────────── */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 把「还没共享」这种状态也表达成一颗状态点 */
function statusDot(kind) {
  return el('i', { class: `dot dot--${kind}` });
}

function tabConnect(inst) {
  const statusHost = el('div', { class: 'card card--flat' });
  const detailHost = el('div', { class: 'stack stack--md' });
  const tunnelHost = el('div');
  const host = el('div', { class: 'stack stack--md' }, statusHost, detailHost, tunnelHost);

  let status = null;
  let diagnose = null;
  let diagnosing = false;

  /* ── 一张卡就把「发给朋友什么地址」讲完 ── */

  function shareCard() {
    const c = status?.connect || {};
    const lan = status?.lan;
    const reachable = c.enabled && c.verified === true;
    const body = el('div', { class: 'stack stack--md' });

    // 第一优先：已经有一条能用的地址，直接给出去
    if (reachable) {
      body.append(
        el(
          'div',
          { class: 'addr' },
          el('div', { class: 'addr__label' }, '把这个地址发给朋友'),
          el('div', { class: 'addr__value' }, c.address),
          el('div', { class: 'addr__hint' }, '已从公网验证可达'),
          el(
            'div',
            { class: 'row', style: { marginTop: '12px' } },
            el(
              'button',
              { class: 'btn btn--sm', style: { background: 'var(--term-chip)', color: 'var(--term-chip-fg)' }, onclick: () => copyText(c.address) },
              icon('copy', 12),
              '复制地址',
            ),
          ),
        ),
      );
    }

    // 状态行：一句话说清现在能不能连
    const state = reachable
      ? { dot: 'running', text: '外网的朋友可以连了' }
      : status?.listening
        ? { dot: 'stopped', text: '服务器在跑，但外网还连不进来' }
        : { dot: 'stopped', text: '服务器没在运行，先到控制台点「启动」' };

    body.append(
      el(
        'div',
        { class: 'row row--wrap', style: { gap: '10px' } },
        el('span', { class: 'row', style: { gap: '6px' } }, statusDot(state.dot), el('span', { class: 'small' }, state.text)),
      ),
    );

    // 主操作：只给一个
    const actions = el('div', { class: 'row row--wrap' });
    if (reachable) {
      actions.append(
        el('button', { class: 'btn', onclick: (e) => run(e.currentTarget, 'reverify') }, icon('refresh', 14), '重新检测'),
        el('button', { class: 'btn btn--ghost', onclick: (e) => run(e.currentTarget, 'disable') }, '关闭联机'),
      );
    } else {
      actions.append(
        el(
          'button',
          { class: 'btn btn--primary btn--lg', disabled: !status?.listening, onclick: (e) => run(e.currentTarget, 'enable') },
          icon('plug', 16),
          '一键开启联机',
        ),
      );
      if (!status?.listening) actions.append(el('span', { class: 'badge badge--warn' }, '请先启动服务器'));
    }
    body.append(actions);

    // 同 WiFi 的朋友根本不需要开联机，这条一直有用
    if (lan?.text) {
      body.append(
        el(
          'div',
          { class: 'row row--between row--wrap', style: { borderTop: '1px solid var(--hairline)', paddingTop: '12px' } },
          el(
            'div',
            {},
            el('div', { class: 'small' }, '同一个 WiFi 下的朋友'),
            el('div', { class: 'field__help' }, '不用开联机，直接连这个就行'),
          ),
          el(
            'div',
            { class: 'row', style: { gap: '8px' } },
            el('code', { class: 'copyrow__code' }, lan.text),
            el('button', { class: 'btn btn--sm', onclick: () => copyText(lan.text) }, icon('copy', 12)),
          ),
        ),
      );
    }

    return body;
  }

  function paintStatus() {
    const c = status?.connect || {};
    const reachable = c.enabled && c.verified === true;

    mount(
      statusHost,
      el(
        'div',
        { class: 'card__head' },
        el(
          'div',
          {},
          el('div', { class: 'card__title' }, '让朋友连进来'),
          el(
            'div',
            { class: 'card__desc' },
            reachable ? '端口已映射到公网，并验证通过' : '面板会自己判断该走哪条路，跟着下面的提示点就行',
          ),
        ),
        reachable
          ? el('span', { class: 'badge badge--ok' }, '已开启')
          : c.enabled
            ? el('span', { class: 'badge badge--warn' }, '待打通')
            : el('span', { class: 'badge' }, '未开启'),
      ),
      shareCard(),
      // 自动开启是省心开关，不是每次都要决策的事，放到主操作下面
      el(
        'label',
        { class: 'switch', style: { marginTop: '16px' } },
        el('input', {
          type: 'checkbox',
          checked: Boolean(c.auto),
          onchange: async (e) => {
            try {
              await api.setConnectAuto(inst.id, e.target.checked);
              await loadStatus();
            } catch (err) {
              toastError(err);
            }
          },
        }),
        el('i', { class: 'switch__track' }),
        el('span', { class: 'switch__label' }, '以后启动服务器时自动开启', el('div', { class: 'field__help' }, '省得每次手动点。')),
      ),
      c.error ? el('div', { class: 'field__help', style: { marginTop: '8px', color: 'var(--error-deep)' } }, c.error) : null,
    );

    paintDetail();
    paintTunnel();
  }

  /* ── 出问题时才展开的细节 ── */

  function paintDetail() {
    const c = status?.connect || {};
    const stale = status?.stale;
    const nodes = c.lastCheck?.results?.flatMap((r) => r.nodes || []) || [];
    const guide = diagnose?.steps?.length ? diagnose : null;
    const verdict = diagnose && !(c.enabled && c.verified === true) ? diagnose : null;

    const rows = [];
    if (c.enabled && c.address) rows.push(copyRow('公网地址', c.address));
    if (c.enabled && c.internalIp) rows.push(copyRow('映射指向', `${c.internalIp}:${inst.port}`));
    if (c.gateway) rows.push(copyRow('路由器', `${c.routerName || '未知'} (${c.gateway})`));

    // 一切正常又没细节可看，就整块不出现 —— 绝大多数时候页面就该是干净的
    if (!stale && !verdict && !guide && !rows.length && !nodes.length) {
      mount(detailHost);
      return;
    }

    const inner = el('div', { class: 'stack stack--md' });

    if (stale) {
      inner.append(
        el(
          'div',
          { class: 'verdict verdict--warn' },
          el('div', { class: 'verdict__icon' }, icon('warn', 17)),
          el(
            'div',
            { style: { flex: '1', minWidth: '0' } },
            el('div', { class: 'verdict__title' }, '网络换了，端口映射还是旧的'),
            el(
              'div',
              { class: 'verdict__msg' },
              `映射现在指向 ${c.internalIp}，但这台电脑现在的内网地址是 ${status.lan?.address}。点一下用新地址重建就行。`,
            ),
            el(
              'div',
              { class: 'row', style: { marginTop: '10px' } },
              el('button', { class: 'btn btn--sm btn--primary', onclick: (e) => run(e.currentTarget, 'enable') }, icon('refresh', 13), '用新地址重新开启'),
            ),
          ),
        ),
      );
    }

    if (verdict) {
      const tone = { upnp: 'ok', ipv6: 'ok', manual: 'info', 'double-nat': 'violet', tunnel: 'warn', offline: 'warn', unknown: 'info' }[verdict.recommended] || 'info';
      inner.append(
        el(
          'div',
          { class: `verdict verdict--${tone}` },
          el('div', { class: 'verdict__icon' }, icon(tone === 'warn' ? 'warn' : tone === 'ok' ? 'check' : 'info', 17)),
          el(
            'div',
            { style: { flex: '1', minWidth: '0' } },
            el('div', { class: 'verdict__title' }, verdict.title || '网络诊断'),
            el('div', { class: 'verdict__msg' }, verdict.message || ''),
          ),
        ),
      );
    }

    if (guide) {
      inner.append(
        el(
          'div',
          { class: 'guide' },
          ...guide.steps.map((s, i) =>
            el(
              'div',
              { class: 'guide__item' },
              el('i', { class: 'guide__idx' }, String(i + 1)),
              el(
                'div',
                { class: 'guide__body' },
                s.text,
                s.link
                  ? el(
                      'div',
                      { class: 'guide__link' },
                      el('a', { class: 'btn btn--sm', href: s.link, target: '_blank', rel: 'noreferrer' }, icon('external', 12), `打开 ${s.link}`),
                    )
                  : null,
              ),
            ),
          ),
        ),
      );
    }

    if (rows.length) inner.append(el('div', {}, ...rows));

    if (nodes.length) {
      inner.append(
        el(
          'div',
          { class: 'row row--between' },
          el('div', { class: 'small dim' }, '公网检测节点'),
          el('span', { class: 'badge badge--mono' }, `${nodes.filter((n) => n.ok).length} / ${nodes.length} 连通`),
        ),
        el(
          'div',
          { class: 'nodegrid' },
          ...nodes.map((n) =>
            el(
              'div',
              { class: 'node' },
              el('i', { class: `dot ${n.ok ? 'dot--running' : 'dot--error'}` }),
              el('span', { class: 'node__name', title: n.note }, n.name.replace(/\.node\.check-host\.net$/, '')),
              el('span', {}, n.ok ? '通' : '不通'),
            ),
          ),
        ),
      );
    }

    mount(
      detailHost,
      el(
        'details',
        { class: 'card card--flat', style: { padding: '0' } },
        el(
          'summary',
          {
            class: 'card__title',
            style: { cursor: 'pointer', padding: '16px 24px', display: 'flex', alignItems: 'center', gap: '8px', listStyle: 'none' },
          },
          icon(verdict ? 'warn' : 'info', 15),
          verdict ? '为什么连不上 / 怎么处理' : '连接详情',
          el('span', { class: 'spacer' }),
          el(
            'button',
            { class: 'btn btn--sm', disabled: diagnosing, onclick: (e) => { e.preventDefault(); loadDiagnose(true); } },
            icon('refresh', 13),
            diagnosing ? '诊断中…' : '重新诊断',
          ),
        ),
        el('div', { class: 'stack stack--md', style: { padding: '0 24px 20px' } }, inner),
      ),
    );
  }

  async function loadStatus() {
    status = await api.connectStatus(inst.id);
    paintStatus();
  }

  async function loadDiagnose(notifyDone = false) {
    if (diagnosing) return;
    diagnosing = true;
    try {
      diagnose = await api.connectDiagnose();
      if (notifyDone) toast(diagnose.title, { kind: 'info', title: '诊断完成', timeout: 7000 });
    } catch (err) {
      toastError(err, '网络诊断失败');
    } finally {
      diagnosing = false;
      paintStatus();
    }
  }

  async function load() {
    mount(statusHost, el('div', { class: 'card__head' }, el('div', { class: 'skel', style: { height: '18px', width: '120px' } })));
    try {
      await loadStatus();
    } catch (err) {
      mount(statusHost, el('div', { class: 'card__body' }, `读取联机状态失败：${err.message}`));
    }
    loadDiagnose();
  }

  async function run(btn, action) {
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = { enable: '正在开启…', disable: '正在关闭…', reverify: '检测中…' }[action] || '处理中…';
    try {
      if (action === 'enable') {
        const res = await api.connectEnable(inst.id, true);
        if (res.verification?.reachable) {
          toast(res.connect.address, { kind: 'ok', title: '联机已开启，地址已复制', timeout: 9000 });
          copyText(res.connect.address);
        } else {
          toast(res.verification?.message || '映射已建立，但公网还没通', { kind: 'warn', title: '还需要一步', timeout: 10000 });
        }
      } else if (action === 'disable') {
        await api.connectDisable(inst.id);
        toast('已关闭联机', { kind: 'ok' });
      } else if (action === 'reverify') {
        const res = await api.connectReverify(inst.id);
        toast(res.verification.message, { kind: res.verification.reachable ? 'ok' : 'warn', timeout: 8000 });
      }
      await loadStatus();
      if (!diagnose) loadDiagnose();
    } catch (err) {
      toastError(err, '操作失败');
      await loadStatus().catch(() => {});
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  /* ── 隧道：只在端口映射走不通时才拿出场 ── */

  const tunnel = createTunnel(inst);
  let tunnelOpen = false;

  function paintTunnel() {
    const c = status?.connect || {};
    const mapped = c.enabled && c.verified === true;
    // 面板判断走不通，或者用户自己点开过，或者已经连上了隧道，就把隧道拿出来
    const needed = !mapped && ['tunnel', 'double-nat', 'offline'].includes(diagnose?.recommended);
    const active = needed || tunnelOpen || tunnel.state.running;

    if (!active) {
      // 不做二次推销，但也不能让需要它的人找不到入口
      mount(
        tunnelHost,
        el(
          'button',
          { class: 'btn btn--ghost btn--block', onclick: () => { tunnelOpen = true; paintTunnel(); } },
          icon('plug', 14),
          '端口映射走不通？换用隧道试试',
        ),
      );
      return;
    }
    mount(tunnelHost, tunnel.node());
  }

  tunnel.onChange(() => paintTunnel());

  load();
  return { node: host };
}

/* ── 隧道（内网穿透兜底）───────────────────────────────────────── */

/**
 * 隧道面板。
 *
 * 「简单」的具体做法：
 * 1. 只默认展示 4 个选项，而且按「配置难度」排序 —— playit 一个密钥，
 *    自建 frps 三个字段，ChmlFrp 四个字段，专用客户端归到一个入口里。
 *    剩下两个（樱花 / OpenFrp）需要手工预备 exe，收进折叠区。
 * 2. 只显示**当前选中**那个服务商的表单。以前九宫格 + 所有字段一起铺开，
 *    光输入框就八个，用户根本不知道该填哪几个。
 * 3. 原始日志默认不出现，只在失败后作为一个「看原始输出」的折叠区。
 */
function createTunnel(inst) {
  const host = el('div', { class: 'stack stack--md' });

  let providers = [];
  let selected = localStorage.getItem('mc.tunnel.provider') || 'playit';
  let state = { running: false, status: 'stopped', address: null, error: null, logs: [] };
  let busy = false;
  let showLogs = false;
  let changed = null;

  // 只有这两个需要用户自己先弄到一个 exe，放进折叠区
  const HIDDEN = new Set(['sakura', 'openfrp']);

  const field = (key, label, placeholder, help, opts = {}) => {
    const input = el('input', {
      class: 'input',
      value: localStorage.getItem(`mc.tunnel.${key}`) || '',
      placeholder,
      type: opts.number ? 'number' : 'text',
      oninput: (e) => localStorage.setItem(`mc.tunnel.${key}`, e.target.value),
    });
    return {
      key,
      input,
      node: el('div', { class: 'field' }, el('label', { class: 'field__label' }, label), input, help ? el('div', { class: 'field__help' }, help) : null),
    };
  };

  const fields = {
    secret: field('secret', 'Secret Key', '粘贴 playit 生成的密钥', '在 playit.gg 网站上创建隧道后复制。'),
    serverAddr: field('serverAddr', '服务端地址', '例如 node1.example.com', '你的 frps 域名或 IP。'),
    serverPort: field('serverPort', '服务端端口', '7000', 'frps 的 bindPort，默认 7000。', { number: true }),
    token: field('token', '访问密钥', 'frps 里配置的 token', '没有设过就留空。'),
    remotePort: field('remotePort', '公网端口', '朋友要连的端口', 'frps 允许你用的端口，默认 25565。', { number: true }),
    exePath: field('exePath', '客户端程序路径', '例如 D:\\frpc\\frpc.exe', '把 exe 的完整路径粘进来。'),
    args: field('args', '启动参数', '例如 -f wdnmdtoken666666:114514', '服务商告诉你的参数，原样粘贴。'),
    address: field('address', '公网地址', '例如 cn-cq-1.example.com:12345', '服务商面板里显示的那个地址。'),
  };

  const current = () => providers.find((p) => p.id === selected) || providers[0] || null;
  const tap = () => changed?.();

  const selectProvider = (id) => {
    selected = id;
    localStorage.setItem('mc.tunnel.provider', id);
    host.replaceChildren(...render());
  };

  /** 服务商选择：一行一个，选中项展开表单 */
  function picker() {
    const main = providers.filter((p) => !HIDDEN.has(p.id));
    const others = providers.filter((p) => HIDDEN.has(p.id));
    const list = el('div', { class: 'stack stack--xs' });

    const row = (p) =>
      el(
        'button',
        {
          class: 'navrow',
          type: 'button',
          'aria-current': String(p.id === selected),
          disabled: busy || state.running,
          onclick: () => selectProvider(p.id),
        },
        el('span', { class: 'navrow__label' }, p.name),
        el('span', { class: 'badge badge--mono' }, p.needs.length === 1 ? '1 个字段' : `${p.needs.length} 个字段`),
        icon('chevron', 13, 'navrow__icon'),
      );

    for (const p of main) list.append(row(p));

    const hiddenWrap = el('div', { class: 'stack stack--xs', hidden: true });
    for (const p of others) hiddenWrap.append(row(p));

    return [
      list,
      others.length
        ? el(
            'details',
            { style: { marginTop: '4px' } },
            el('summary', { class: 'field__help', style: { cursor: 'pointer' } }, '需要自己准备客户端 exe 的服务商（樱花 frp / OpenFrp）'),
            el('div', { class: 'stack stack--xs', style: { marginTop: '8px' } }, hiddenWrap),
          )
        : null,
    ].filter(Boolean);
  }

  function providerForm() {
    const p = current();
    if (!p) return null;
    const nodes = p.needs.map((n) => fields[n]).filter(Boolean);

    const steps = p.steps?.length
      ? el(
          'ol',
          { style: { margin: '0 0 12px', paddingLeft: '20px' } },
          ...p.steps.map((s) =>
            el(
              'li',
              { class: 'field__help', style: { lineHeight: '20px' } },
              s.text,
              s.link ? el('a', { href: s.link, target: '_blank', rel: 'noreferrer', style: { marginLeft: '6px' } }, s.linkText || '打开') : null,
            ),
          ),
        )
      : null;

    return el(
      'div',
      { class: 'stack stack--md' },
      el(
        'div',
        { class: 'card card--soft' },
        el(
          'div',
          { class: 'row row--between row--wrap', style: { marginBottom: '8px' } },
          el('div', { class: 'title-sm' }, p.name),
          p.site ? el('a', { class: 'btn btn--sm', href: p.site, target: '_blank', rel: 'noreferrer' }, icon('external', 12), '打开官网') : null,
        ),
        steps,
        el('div', { class: 'field__help', style: { marginBottom: '10px' } }, p.blurb),
      ),
      el('div', { class: 'grid grid--two' }, ...nodes.map((n) => n.node)),
      el(
        'div',
        { class: 'row row--wrap' },
        el('button', { class: 'btn btn--primary', disabled: busy, onclick: () => start() }, icon('play', 14), state.running ? '重新连接' : '连接'),
        state.running ? el('button', { class: 'btn', disabled: busy, onclick: () => stop() }, icon('stop', 14), '断开') : null,
        state.running ? el('span', { class: 'badge badge--ok' }, '隧道运行中') : null,
      ),
    );
  }

  function addrBlock() {
    if (!state.address) return null;
    return el(
      'div',
      { class: 'addr' },
      el('div', { class: 'addr__label' }, '朋友连这个地址'),
      el('div', { class: 'addr__value' }, state.address),
      el('div', { class: 'addr__hint' }, state.status === 'running' ? '隧道已建立' : state.status === 'error' ? '隧道没有建起来' : '正在建立…'),
      el(
        'div',
        { class: 'row', style: { marginTop: '12px' } },
        el(
          'button',
          { class: 'btn btn--sm', style: { background: 'var(--term-chip)', color: 'var(--term-chip-fg)' }, onclick: () => copyText(state.address) },
          icon('copy', 12),
          '复制地址',
        ),
      ),
    );
  }

  function diagnosisBlock() {
    if (!state.error) return null;
    const d = state.diagnosis;
    return el(
      'div',
      { class: `verdict verdict--${d ? 'warn' : 'warn'}` },
      el('div', { class: 'verdict__icon' }, icon('warn', 17)),
      el(
        'div',
        { style: { flex: '1', minWidth: '0' } },
        el('div', { class: 'verdict__title' }, d?.title || '隧道没有建起来'),
        el('div', { class: 'verdict__msg' }, d?.message || state.error),
        d?.suggestion ? el('div', { class: 'verdict__msg' }, d.suggestion) : null,
      ),
    );
  }

  function logBlock() {
    if (!state.logs?.length) return null;
    if (!showLogs) {
      return el(
        'button',
        { class: 'btn btn--sm btn--ghost', onclick: () => { showLogs = true; host.replaceChildren(...render()); } },
        '看原始输出',
      );
    }
    const box = el('div', { class: 'console__log', style: { maxHeight: '200px', minHeight: '80px', borderRadius: 'var(--r-sm)' } });
    for (const l of state.logs.slice(-120)) box.appendChild(el('div', {}, l.line));
    queueMicrotask(() => {
      box.scrollTop = box.scrollHeight;
    });
    return box;
  }

  function render() {
    return [
      el(
        'div',
        { class: 'card card--flat' },
        el(
          'div',
          { class: 'card__head' },
          el(
            'div',
            {},
            el('div', { class: 'card__title' }, '端口映射走不通？用隧道'),
            el('div', { class: 'card__desc' }, '隧道借一台有公网 IP 的服务器中转，不需要路由器配合。选一个服务商，填几个字段，点连接。'),
          ),
        ),
        el('div', { class: 'stack stack--sm' }, ...picker()),
      ),
      addrBlock(),
      diagnosisBlock(),
      providerForm(),
      el(
        'details',
        {},
        el('summary', { class: 'field__help', style: { cursor: 'pointer' } }, '隧道和端口映射有什么区别？'),
        el(
          'div',
          { class: 'field__help', style: { marginTop: '8px', lineHeight: '20px' } },
          '端口映射是让你的路由器直接把公网流量转给这台电脑，免费、满速、不经过第三方，但需要你有独立公网 IP。',
          '隧道是多绕一跳：数据先发到中转服务器，再由它转给朋友。延迟会高一点，速度受中转限制，但运营商做了 NAT 时只有这条路能走。',
        ),
      ),
      logBlock(),
    ].filter(Boolean);
  }

  async function refresh() {
    try {
      const s = await api.tunnelStatus(inst.id);
      state = { ...state, ...s };
      host.replaceChildren(...render());
      tap();
    } catch {
      /* 状态拉不到就先不管，用户点连接时会再报错 */
    }
  }

  async function start() {
    const p = current();
    if (!p) return;
    busy = true;
    showLogs = false;
    host.replaceChildren(...render());
    try {
      const payload = { provider: p.id };
      for (const n of p.needs) payload[n] = fields[n].input.value.trim();
      await api.tunnelStart(inst.id, payload);
      toast('隧道已连接', { kind: 'ok', timeout: 5000 });
    } catch (err) {
      state = { ...state, status: 'error', error: err.message };
      toastError(err, '隧道连接失败');
    } finally {
      busy = false;
      await refresh();
    }
  }

  async function stop() {
    busy = true;
    host.replaceChildren(...render());
    try {
      await api.tunnelStop(inst.id);
      toast('隧道已断开', { kind: 'ok' });
    } catch (err) {
      toastError(err);
    } finally {
      busy = false;
      await refresh();
    }
  }

  (async () => {
    try {
      const res = await api.tunnelProviders();
      providers = res.providers || [];
      // 之前存的可能是被折叠起来的服务商，仍要认它，否则选中态会丢
      if (!providers.some((p) => p.id === selected)) selected = providers[0]?.id || 'playit';
    } catch {
      /* 拉不到服务商列表时保持空列表，下面的表单自然不渲染 */
    }
    await refresh();
  })();

  return {
    node: () => host,
    get state() {
      return state;
    },
    onChange(fn) {
      changed = fn;
    },
  };
}

/** 实例页标签 id → 渲染函数 */
const TAB_RENDER = {
  console: tabConsole,
  connect: tabConnect,
  properties: tabProperties,
  files: tabFiles,
  plugins: tabPlugins,
  backups: tabBackups,
  settings: tabSettings,
};
