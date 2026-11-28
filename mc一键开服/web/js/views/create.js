import { api } from '../api.js';
import { state, notify } from '../state.js';
import { bus } from '../events.js';
import { el, icon, modal, toast, toastError, typeLabel, mount } from '../ui.js';

/** 「新建服务器」向导：类型 → 版本 → 资源 → 开服 */
export function openCreateWizard(onDone) {
  let step = 0;

  const draft = {
    name: '',
    type: 'paper',
    version: '',
    build: '',
    port: 25565,
    memoryMb: Math.min(4096, Math.max(1024, Math.floor((state.system?.totalMemMb || 8192) / 4))),
    minMemoryMb: 1024,
    acceptEula: true,
    force: false,
  };

  const stepsHost = el('div', { class: 'steps' });
  const content = el('div', { class: 'stack stack--md' });
  const footer = el('div', { class: 'row', style: { width: '100%' } });
  const progressBox = el('div', { class: 'stack stack--xs', style: { display: 'none' } });
  const progressBar = el('i', { class: 'progress__bar', style: { width: '0%' } });
  const progressText = el('div', { class: 'caption muted' }, '');

  const STEPS = ['服务端类型', '游戏版本', '资源与网络', '确认开服'];

  function renderSteps() {
    stepsHost.replaceChildren(
      ...STEPS.map((title, i) =>
        el(
          'div',
          { class: `step ${i === step ? 'step--active' : i < step ? 'step--done' : ''}` },
          el('i', { class: 'step__idx' }, i < step ? '✓' : String(i + 1)),
          title,
        ),
      ),
    );
  }

  /* ── Step 1 · 类型 ── */
  function renderTypeStep() {
    const list = state.types.length
      ? state.types
      : [{ id: 'paper', name: 'Paper', blurb: '' }, { id: 'vanilla', name: 'Vanilla', blurb: '' }];

    return el(
      'div',
      { class: 'stack stack--md' },
      el(
        'div',
        { class: 'typepick' },
        ...list.map((t) =>
          el(
            'button',
            {
              class: 'typepick__item',
              'aria-pressed': String(draft.type === t.id),
              onclick: () => {
                draft.type = t.id;
                draft.version = '';
                draft.build = '';
                render();
              },
            },
            el(
              'div',
              { class: 'typepick__name' },
              t.name,
              kindBadge(t.kind),
            ),
            el('div', { class: 'typepick__desc' }, t.blurb),
          ),
        ),
      ),
      el(
        'div',
        { class: 'card card--soft' },
        el('div', { class: 'caption dim' }, '插件 / Mod 支持'),
        el(
          'div',
          { class: 'small', style: { marginTop: '4px' } },
          draft.type === 'fabric'
            ? 'Fabric 使用 Mod（放进 mods/ 文件夹），模组加载快、跟进新版本及时。'
            : draft.type === 'forge'
              ? 'Forge 使用 Mod（放进 mods/ 文件夹），模组生态最大。建服时会先跑一次官方安装器，比其他核心慢 1–3 分钟；装完之后每次启动都很快。'
              : draft.type === 'neoforge'
                ? 'NeoForge 使用 Mod（放进 mods/ 文件夹），1.20.2 之后的新标准。注意：它的官方仓库在国内经常连不上，可能装不了。'
                : draft.type === 'vanilla'
                  ? 'Vanilla 是官方原版核心，既不能装插件也不能装 Mod。'
                  : draft.type === 'velocity' || draft.type === 'waterfall'
                    ? '这是群组代理，用于把多个子服务器串成一个网络，本身不加载世界。'
                    : '支持 Bukkit / Spigot 生态插件，可在面板的「插件」页里一键安装。',
        ),
      ),
    );
  }

  function kindBadge(kind) {
    if (kind === 'plugin') return el('span', { class: 'badge badge--info' }, '插件');
    if (kind === 'mod') return el('span', { class: 'badge badge--violet' }, 'Mod');
    if (kind === 'proxy') return el('span', { class: 'badge badge--warn' }, '代理');
    return el('span', { class: 'badge' }, '原版');
  }

  /* ── Step 2 · 版本 ── */
  function renderVersionStep() {
    const wrap = el('div', { class: 'stack stack--md' });
    const versionHost = el('div', { class: 'stack stack--xs' });
    const buildHost = el('div', { class: 'stack stack--xs' });

    wrap.append(
      el(
        'div',
        { class: 'field' },
        el('label', { class: 'field__label' }, '游戏版本'),
        versionHost,
        el('div', { class: 'field__help' }, '列表来自官方源，只显示正式版。'),
      ),
      el(
        'div',
        { class: 'field' },
        el('label', { class: 'field__label' }, draft.type === 'fabric' ? '加载器版本' : '构建版本'),
        buildHost,
      ),
    );

    const vSelect = el('select', {
      class: 'select',
      onchange: (e) => {
        draft.version = e.target.value;
        draft.build = '';
        loadBuilds();
      },
    });
    vSelect.appendChild(el('option', { value: '' }, '加载中…'));
    versionHost.appendChild(vSelect);

    const bSelect = el('select', {
      class: 'select',
      onchange: (e) => {
        draft.build = e.target.value;
      },
    });
    buildHost.appendChild(bSelect);

    api
      .versions(draft.type)
      .then(({ versions, fallback, error }) => {
        vSelect.replaceChildren(
          ...(versions.length ? versions : ['1.21.4']).map((v) => el('option', { value: v, selected: v === draft.version }, v)),
        );
        if (!draft.version) draft.version = versions[0] || '1.21.4';
        vSelect.value = draft.version;
        syncFooter();
        if (fallback) {
          buildHost.appendChild(el('div', { class: 'field__help', style: { color: 'var(--warning-deep)' } }, `在线版本列表获取失败，已用内置列表：${error || ''}`));
        }
        loadBuilds();
      })
      .catch((err) => {
        vSelect.replaceChildren(el('option', { value: '1.21.4' }, '1.21.4'));
        draft.version = '1.21.4';
        syncFooter();
        bSelect.replaceChildren(el('option', { value: '' }, '最新构建'));
        toastError(err, '版本列表获取失败');
      });

    function loadBuilds() {
      bSelect.replaceChildren(el('option', { value: '' }, '加载中…'));
      bSelect.disabled = true;
      api
        .builds(draft.type, draft.version)
        .then(({ builds, java }) => {
          bSelect.disabled = false;
          if (!builds.length) {
            bSelect.replaceChildren(el('option', { value: '' }, draft.type === 'vanilla' ? '官方服务端（无构建号）' : '无可用构建'));
            return;
          }

          // Forge / NeoForge 的列表里，官方标了 recommended 的那个才是稳妥选择，
          // 默认应该选它而不是版本号最大的那个（那常常是刚出的 latest）。
          const isLoader = draft.type === 'forge' || draft.type === 'neoforge';
          const preferred = builds.find((b) => b.channel === 'recommended') || builds[0];
          draft.build = String(preferred.id);

          const label = (b, i) => {
            if (isLoader) {
              const tag = b.channel === 'recommended' ? '推荐' : b.channel === 'latest' ? '最新' : '';
              return `${b.id}${tag ? `（${tag}）` : ''}`;
            }
            return `#${b.id}${i === 0 ? '（最新）' : ''}${b.channel !== 'default' ? `  ${b.channel}` : ''}`;
          };

          const ordered = isLoader
            ? [preferred, ...builds.filter((b) => b !== preferred)].slice(0, 40)
            : builds.slice(0, 40);

          bSelect.replaceChildren(...ordered.map((b, i) => el('option', { value: String(b.id), selected: i === 0 }, label(b, i))));

          // java 现在是 { min, max, label, note } —— 老版本有上限（1.16.5 用 Java 17 会崩）
          const j = state.system?.javas || [];
          const req = java || { min: 21, max: null, label: '21+', note: '' };
          const ok = j.some((x) => x.major >= req.min && (req.max === null || x.major <= req.max));
          buildHost.appendChild(
            el(
              'div',
              { class: 'field__help', style: ok ? {} : { color: 'var(--warning-deep)' } },
              ok
                ? `需要 Java ${req.label}，本机已满足 ✓`
                : `需要 Java ${req.label}，但本机${j.length ? `只有 Java ${j.map((x) => x.major).join('、')}` : '没检测到 Java'} —— 请先装一个`,
              !ok && req.note ? el('div', {}, req.note) : null,
            ),
          );
          if (isLoader) {
            buildHost.appendChild(
              el(
                'div',
                { class: 'field__help' },
                'Forge / NeoForge 不是单个 jar：建服时面板会先跑一次官方安装器（要下载原版服务端和依赖库，通常 1–3 分钟），装完之后才能启动。',
              ),
            );
          }
        })
        .catch((err) => {
          bSelect.disabled = false;
          bSelect.replaceChildren(el('option', { value: '' }, '最新构建'));
          toastError(err, '构建列表获取失败');
        });
    }

    return wrap;
  }

  /* ── Step 3 · 资源与网络 ── */
  function renderResourceStep() {
    const nameInput = el('input', {
      class: 'input',
      placeholder: '例如：生存服 / 朋友联机',
      value: draft.name,
      maxlength: '40',
      oninput: (e) => {
        draft.name = e.target.value;
        syncFooter();
      },
    });

    const portInput = el('input', {
      class: 'input',
      type: 'number',
      min: '1',
      max: '65535',
      value: String(draft.port),
      oninput: (e) => {
        draft.port = Number(e.target.value) || 25565;
      },
    });

    const maxMem = Math.max(1024, (state.system?.totalMemMb || 8192) - 2048);
    const memInput = el('input', {
      class: 'input',
      type: 'number',
      min: '512',
      step: '512',
      max: String(maxMem),
      value: String(draft.memoryMb),
      oninput: (e) => {
        draft.memoryMb = Number(e.target.value) || 2048;
        memRange.value = String(Math.min(draft.memoryMb, maxMem));
        memHint.textContent = memSummary();
      },
    });

    const memRange = el('input', {
      type: 'range',
      min: '512',
      max: String(maxMem),
      step: '512',
      value: String(Math.min(draft.memoryMb, maxMem)),
      style: { width: '100%', accentColor: 'var(--primary)' },
      oninput: (e) => {
        draft.memoryMb = Number(e.target.value);
        memInput.value = String(draft.memoryMb);
        memHint.textContent = memSummary();
      },
    });

    const memHint = el('div', { class: 'field__help' }, memSummary());

    function memSummary() {
      const total = state.system?.totalMemMb || 0;
      const pct = total ? Math.round((draft.memoryMb / total) * 100) : 0;
      return `本机共 ${(total / 1024).toFixed(1)} GB 内存，当前分配占 ${pct}%。建议给服务器留出 2 GB 以上给系统。`;
    }

    const eulaBox = el('input', {
      type: 'checkbox',
      checked: draft.acceptEula,
      onchange: (e) => {
        draft.acceptEula = e.target.checked;
      },
    });

    return el(
      'div',
      { class: 'stack stack--lg' },
      el('div', { class: 'field' }, el('label', { class: 'field__label' }, '服务器名称'), nameInput, el('div', { class: 'field__help' }, '会同时作为 MOTD 与数据文件夹的名字。')),

      el(
        'div',
        { class: 'grid grid--two' },
        el('div', { class: 'field' }, el('label', { class: 'field__label' }, '服务端口'), portInput, el('div', { class: 'field__help' }, '默认 25565。朋友联机需要在防火墙/路由器放行该端口。')),
        el(
          'div',
          { class: 'field' },
          el('label', { class: 'field__label' }, '最大内存 (MB)'),
          el('div', { class: 'input-group' }, memInput, el('div', { class: 'badge badge--mono' }, `${(draft.memoryMb / 1024).toFixed(1)} GB`)),
        ),
      ),

      el('div', { class: 'field' }, memRange, memHint),

      el(
        'label',
        { class: 'card card--soft', style: { display: 'flex', gap: '12px', alignItems: 'flex-start', cursor: 'pointer' } },
        eulaBox,
        el(
          'div',
          {},
          el('div', { class: 'title-sm' }, '我已阅读并同意 Minecraft 最终用户许可协议 (EULA)'),
          el(
            'div',
            { class: 'field__help', style: { marginTop: '4px' } },
            'Mojang 要求开服必须先同意 EULA。勾选后面板会自动写入 eula.txt。',
            el('br'),
            el('a', { href: 'https://aka.ms/MinecraftEULA', target: '_blank', rel: 'noreferrer' }, '查看 EULA 原文'),
          ),
        ),
      ),
    );
  }

  /* ── Step 4 · 确认 ── */
  function renderConfirmStep() {
    const versionText = draft.build ? `${draft.version} · ${draft.type === 'fabric' ? 'loader' : 'build'} ${draft.build}` : draft.version;
    const rows = [
      ['服务端', typeLabel(draft.type)],
      ['版本', versionText],
      ['名称', draft.name || '（未填写）'],
      ['端口', String(draft.port)],
      ['最大内存', `${draft.memoryMb} MB`],
      ['同意 EULA', draft.acceptEula ? '是' : '否（服务器将无法启动）'],
    ];
    return el(
      'div',
      { class: 'stack stack--md' },
      el(
        'div',
        { class: 'card card--flat' },
        el(
          'table',
          { class: 'table' },
          el(
            'tbody',
            {},
            ...rows.map(([k, v]) =>
              el('tr', {}, el('td', { style: { width: '120px', color: 'var(--mute)' } }, k), el('td', { class: 'mono' }, v)),
            ),
          ),
        ),
      ),
      el(
        'div',
        { class: 'card card--soft' },
        el('div', { class: 'small dim' }, '点击「开始创建」后，面板会下载核心、写好 eula.txt 与 server.properties，然后自动启动。首次下载约 40–60 MB。'),
      ),
      progressBox,
    );
  }

  /* ── 渲染 ── */
  function canProceed() {
    if (step === 0) return true;
    if (step === 1) return Boolean(draft.version);
    if (step === 2) return Boolean(String(draft.name || '').trim());
    return true;
  }

  /** 版本列表是异步加载的，加载完成后要回来解锁「下一步」 */
  function syncFooter() {
    const btn = footer.querySelector('.btn--primary');
    if (btn && step < STEPS.length - 1) btn.disabled = !canProceed();
  }

  function render() {
    renderSteps();
    const renderers = [renderTypeStep, renderVersionStep, renderResourceStep, renderConfirmStep];
    content.replaceChildren(renderers[step]());

    // 注意：用 mount 而不是 replaceChildren —— replaceChildren 会把 null 变成字符串 "null"
    mount(
      footer,
      el('div', { class: 'caption muted' }, `第 ${step + 1} / ${STEPS.length} 步`),
      el('div', { class: 'spacer' }),
      step > 0 ? el('button', { class: 'btn', onclick: () => { step--; render(); } }, '上一步') : null,
      step < STEPS.length - 1
        ? el('button', { class: 'btn btn--primary', disabled: !canProceed(), onclick: () => { step++; render(); } }, '下一步')
        : el('button', { class: 'btn btn--primary', onclick: submit }, '开始创建'),
    );
  }

  async function submit() {
    const btn = footer.querySelector('.btn--primary');
    btn.disabled = true;
    btn.textContent = '创建中…';
    progressBox.style.display = '';
    progressBox.replaceChildren(el('div', { class: 'small dim' }, '正在准备…'), el('div', { class: 'progress' }, progressBar), progressText);

    const tick = (e) => {
      if (e.type === 'progress' || e.type === 'task') {
        if (e.percent !== undefined) progressBar.style.width = `${e.percent}%`;
        progressText.textContent = e.message || (e.percent !== undefined ? `${e.label} — ${e.percent}%` : '');
      }
    };
    bus.on(tick);

    try {
      const { instance } = await api.createInstance({ ...draft });
      progressBar.style.width = '100%';
      progressText.textContent = '创建完成';
      toast(`${instance.name} 已创建`, { kind: 'ok' });
      m.close();
      await onDone?.(instance);
    } catch (err) {
      if (err.message.includes('端口')) {
        toastError(err, '端口被占用');
      } else {
        toastError(err, '创建失败');
      }
      btn.disabled = false;
      btn.textContent = '重试';
      progressBox.style.display = 'none';
    } finally {
      bus.off(tick);
    }
  }

  const m = modal({
    title: '新建 Minecraft 服务器',
    desc: '四个步骤，一键完成下载、配置与启动。',
    wide: true,
    body: el('div', { class: 'split', style: { gridTemplateColumns: '200px minmax(0,1fr)', gap: '24px' } }, stepsHost, content),
    footer,
  });

  render();
  return m;
}
