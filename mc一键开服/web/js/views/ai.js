/**
 * AI 助手：用户自带 API Key，AI 通过工具直接操作面板。
 *
 * 交互取舍：
 * - 对话历史只放本页内存（刷新就没了）—— 这些内容可能包含服务器地址和日志，
 *   不值得写进 localStorage 长期留着。
 * - 模型每跑一步工具，就把"正在做什么"实时显示出来，用户能看见它到底动了什么，
 *   而不是盯着一个转圈的加载中。
 * - 危险操作（删服、强制停）会弹确认框，用户点「允许」才真正执行。
 */
import { api } from '../api.js';
import { state, notify } from '../state.js';
import { el, icon, mount, toast, toastError, copyText } from '../ui.js';

/* ── 工具名 → 给用户看的说法 ─────────────────────────────────── */

const TOOL_LABEL = {
  get_overview: '查看整体情况',
  get_connect_status: '查看联机状态',
  diagnose_network: '诊断网络',
  enable_connect: '开启联机',
  disable_connect: '关闭联机',
  set_connect_auto: '设置自动联机',
  start_tunnel: '启动隧道',
  stop_tunnel: '停止隧道',
  get_console_logs: '读取控制台日志',
  get_properties: '读取服务器配置',
  update_properties: '修改服务器配置',
  start_server: '启动服务器',
  stop_server: '停止服务器',
  stop_server_force: '强制结束进程',
  restart_server: '重启服务器',
  send_command: '执行指令',
  create_server: '新建服务器',
  delete_server: '删除服务器',
  list_files: '浏览文件',
  read_file: '读取文件',
  write_file: '写入文件',
  backup_server: '创建备份',
  list_backups: '查看备份',
  search_plugins: '搜索插件',
  install_plugin: '安装插件',
  update_instance: '修改实例设置',
};

const DANGER_TOOLS = new Set(['stop_server_force', 'delete_server']);

const label = (name) => TOOL_LABEL[name] || name;

/* ── 极简 Markdown 渲染（模型输出是 Markdown，但不能直接 innerHTML）── */

function renderMarkdown(host, text) {
  const lines = String(text || '').split('\n');
  let list = null; // 当前正在收集的列表节点
  let listType = null;

  const flushList = () => {
    list = null;
    listType = null;
  };

  const inline = (s) => {
    const out = [];
    // 按 `代码` / **粗体** 切分
    const parts = s.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
    for (const p of parts) {
      if (!p) continue;
      if (p.startsWith('`') && p.endsWith('`') && p.length > 2) out.push(el('code', {}, p.slice(1, -1)));
      else if (p.startsWith('**') && p.endsWith('**') && p.length > 4) out.push(el('b', {}, p.slice(2, -2)));
      else out.push(document.createTextNode(p));
    }
    return out;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');

    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const heading = line.match(/^\s*#{1,4}\s+(.*)$/);

    if (bullet || ordered) {
      const type = bullet ? 'ul' : 'ol';
      if (!list || listType !== type) {
        list = el(type);
        listType = type;
        host.appendChild(list);
      }
      list.appendChild(el('li', {}, ...inline((bullet || ordered)[1])));
      continue;
    }
    flushList();

    if (heading) {
      host.appendChild(el('div', { class: 'chat__h' }, ...inline(heading[1])));
      continue;
    }
    if (!line.trim()) continue;

    host.appendChild(el('p', {}, ...inline(line)));
  }
  flushList();
}

/* ── 配置卡片 ───────────────────────────────────────────────── */

function configCard(cfg, onSaved) {
  const preset = cfg.presets.find((p) => p.id === cfg.provider) || cfg.presets[0];
  let currentProvider = cfg.provider;

  const providerSelect = el(
    'select',
    {
      class: 'select',
      onchange: (e) => {
        currentProvider = e.target.value;
        paintForm();
      },
    },
    ...cfg.presets.map((p) => el('option', { value: p.id, selected: p.id === currentProvider }, p.name)),
  );

  const keyInput = el('input', {
    class: 'input input--mono',
    type: 'password',
    placeholder: cfg.hasKey ? `已保存：${cfg.keyHint}（留空表示不修改）` : '粘贴你的 API Key',
    autocomplete: 'off',
  });
  const modelInput = el('input', { class: 'input input--mono', value: cfg.model, placeholder: '模型名' });
  const baseInput = el('input', { class: 'input input--mono', value: cfg.baseUrl, placeholder: 'https://…/v1' });
  const confirmToggle = el('input', { type: 'checkbox', checked: cfg.confirmDangerous });

  const formHost = el('div', { class: 'stack stack--md' });
  const statusHost = el('div');

  function paintForm() {
    const p = cfg.presets.find((x) => x.id === currentProvider) || cfg.presets[0];
    baseInput.value = p.baseUrl || (currentProvider === cfg.provider ? cfg.baseUrl : '');
    modelInput.value = p.model || (currentProvider === cfg.provider ? cfg.model : '');
    keyInput.value = '';

    mount(
      formHost,
      el('div', { class: 'grid grid--two' }, el('div', { class: 'field' }, el('label', { class: 'field__label' }, '服务商'), providerSelect)),
      el(
        'div',
        { class: 'grid grid--two' },
        el(
          'div',
          { class: 'field' },
          el('label', { class: 'field__label' }, '服务地址'),
          baseInput,
          el('div', { class: 'field__help' }, '任意 OpenAI 兼容接口都行，通常以 /v1 结尾。'),
        ),
        el('div', { class: 'field' }, el('label', { class: 'field__label' }, '模型名'), modelInput),
      ),
      el(
        'div',
        { class: 'field' },
        el(
          'label',
          { class: 'field__label' },
          currentProvider === 'ollama' ? 'API Key（本地 Ollama 不需要，可留空）' : 'API Key',
        ),
        keyInput,
        el(
          'div',
          { class: 'field__help' },
          'Key 只保存在这台电脑的 data/ai.json 里，不会上传到任何地方。',
          // 内联链接只有 15px 高，手指点不着；给足内边距撑到可点尺寸
          p.keyUrl ? el('a', { href: p.keyUrl, target: '_blank', rel: 'noreferrer', style: { display: 'inline-block', padding: '4px 0' } }, ' 去这里申请 ↗') : null,
        ),
      ),
      el(
        'label',
        { class: 'switch' },
        confirmToggle,
        el('i', { class: 'switch__track' }),
        el(
          'span',
          { class: 'switch__label' },
          '危险操作前先问我',
          el('div', { class: 'field__help' }, '删服务器、强制结束进程这类不可逆的操作，会先弹确认框。建议保持开启。'),
        ),
      ),
      el(
        'div',
        { class: 'row row--wrap' },
        el('button', { class: 'btn btn--primary', onclick: save }, icon('save', 14), '保存'),
        el('button', { class: 'btn', onclick: test }, icon('plug', 14), '测试连接'),
        cfg.hasKey ? el('button', { class: 'btn btn--danger', onclick: clearKey }, '清除 Key') : null,
      ),
      statusHost,
    );
  }

  function collect() {
    const patch = {
      provider: currentProvider,
      baseUrl: baseInput.value.trim(),
      model: modelInput.value.trim(),
      confirmDangerous: confirmToggle.checked,
    };
    const k = keyInput.value.trim();
    if (k) patch.apiKey = k;
    return patch;
  }

  async function save() {
    try {
      const next = await api.saveAiConfig(collect());
      toast('AI 设置已保存', { kind: 'ok' });
      onSaved(next);
    } catch (err) {
      toastError(err, '保存失败');
    }
  }

  async function clearKey() {
    try {
      const next = await api.saveAiConfig({ clearKey: true });
      toast('已清除 API Key', { kind: 'ok' });
      onSaved(next);
    } catch (err) {
      toastError(err, '清除失败');
    }
  }

  async function test() {
    mount(statusHost, el('div', { class: 'field__help' }, '正在测试…'));
    try {
      // 先保存再测，否则测的是旧配置
      await api.saveAiConfig(collect());
      const res = await api.aiTest();
      mount(statusHost, el('div', { class: 'doc__note doc__note--ok' }, icon('check', 14), el('div', {}, `连接正常（${res.ms} ms）· ${res.model}`)));
      toast('连接正常', { kind: 'ok' });
    } catch (err) {
      mount(statusHost, el('div', { class: 'doc__note doc__note--err' }, icon('warn', 14), el('div', {}, err.message)));
    }
  }

  paintForm();

  const card = el('div', { class: 'card card--flat' }, formHost);
  return el(
    'div',
    {},
    el(
      'div',
      { class: 'card__head', style: { marginBottom: '8px' } },
      el(
        'div',
        {},
        el('div', { class: 'card__title' }, 'AI 助手'),
        el('div', { class: 'card__desc' }, '用自己的 API Key 接入大模型，让 AI 帮你开服、配联机、排查问题。'),
      ),
      cfg.hasKey ? el('span', { class: 'badge badge--ok' }, '已配置') : el('span', { class: 'badge' }, '未配置'),
    ),
    card,
  );
}

/* ── 聊天面板 ───────────────────────────────────────────────── */

export function renderAi(root) {
  const wrap = el('div', { class: 'chat' });
  const log = el('div', { class: 'chat__log' });
  const input = el('textarea', {
    class: 'textarea chat__input',
    rows: '2',
    placeholder: '例如：帮我把「生存服」开到公网上、检查一下为什么卡、给服务器加个领地插件…',
  });
  const sendBtn = el('button', { class: 'btn btn--primary', onclick: () => send() }, icon('play', 14), '发送');
  const setupHost = el('div');

  let cfg = null;
  let history = []; // [{role:'user'|'assistant', content}]
  let busy = false;
  let pendingState = null; // 危险操作待确认

  const canSend = () => cfg && (cfg.hasKey || String(cfg.baseUrl).includes('127.0.0.1'));

  function renderWelcome() {
    mount(
      log,
      el(
        'div',
        { class: 'chat__welcome' },
        el('div', { class: 'chat__welcome-art' }, icon('java', 22)),
        el('div', { class: 'chat__welcome-title' }, '有什么要我帮你弄的？'),
        el(
          'div',
          { class: 'chat__welcome-desc' },
          '我可以直接操作面板：开服、改配置、开联机、配隧道、装插件、看日志排查。动手之前会先看清楚现状。',
        ),
        el(
          'div',
          { class: 'chat__chips' },
          ...['帮我把服务器开到公网', '为什么服务器一直起不来？', '服务器很卡，帮我查一下', '给服务器加个领地插件', '把服务器重启一下'].map((t) =>
            el(
              'button',
              {
                class: 'chat__chip',
                type: 'button',
                onclick: () => {
                  input.value = t;
                  input.focus();
                },
              },
              t,
            ),
          ),
        ),
      ),
    );
  }

  function bubble(role, content) {
    const body = el('div', { class: `chat__bubble chat__bubble--${role}` });
    if (role === 'assistant') renderMarkdown(body, content);
    else body.textContent = content;

    const node = el('div', { class: `chat__row chat__row--${role}` }, body);

    if (role === 'assistant' && content) {
      node.appendChild(
        el(
          'div',
          { class: 'chat__actions' },
          el('button', { class: 'chat__act', type: 'button', onclick: () => copyText(content) }, icon('copy', 11), '复制'),
        ),
      );
    }
    return node;
  }

  /** 一行「AI 正在调用某个工具」 */
  function stepNode(step, status = 'done') {
    const detail = el('div', { class: 'chat__step-detail' });
    const arrow = el('span', { class: 'chat__step-toggle', role: 'button', 'aria-label': '展开详情' }, icon('chevron', 11));

    const preview = () => {
      const r = step.result;
      if (r && typeof r === 'object' && r.error) return `失败：${r.error}`;
      if (r && typeof r === 'object') {
        if (Array.isArray(r.entries)) return `${r.entries.length} 个条目`;
        if (Array.isArray(r.hits)) return `${r.hits.length} 条结果`;
        if (Array.isArray(r.lines)) return `${r.lines.length} 行日志`;
        if (r.connect?.address) return `地址 ${r.connect.address}`;
        if (r.instance?.name) return r.instance.name;
        if (r.backup?.file) return r.backup.file;
        if (r.updated) return `已更新 ${Object.keys(r.updated).length} 项`;
        if (r.instances) return `${r.instances.length} 台服务器`;
      }
      return '';
    };

    const failed = step.result && typeof step.result === 'object' && step.result.error;

    const node = el(
      'div',
      { class: `chat__step${failed ? ' chat__step--err' : ''}` },
      el('span', { class: 'chat__step-dot' }),
      el(
        'div',
        { style: { flex: '1', minWidth: '0' } },
        el(
          'div',
          { class: 'chat__step-head' },
          arrow,
          el('span', { class: 'chat__step-name' }, label(step.tool)),
          el('span', { class: 'chat__step-preview' }, preview()),
        ),
        detail,
      ),
    );

    let open = false;
    const toggle = () => {
      if (!step.args && !step.result) return;
      open = !open;
      arrow.style.transform = open ? 'rotate(90deg)' : '';
      mount(
        detail,
        open
          ? el(
              'pre',
              { class: 'chat__step-pre' },
              `参数：${JSON.stringify(step.args || {}, null, 2)}\n\n结果：${JSON.stringify(step.result ?? {}, null, 2).slice(0, 4000)}`,
            )
          : null,
      );
    };
    arrow.addEventListener('click', toggle);
    node.querySelector('.chat__step-head').addEventListener('click', toggle);

    return node;
  }

  function stepList(steps) {
    const box = el('div', { class: 'chat__steps' });
    if (!steps?.length) return box;
    box.appendChild(el('div', { class: 'chat__steps-label' }, `调用了 ${steps.length} 个操作`));
    for (const s of steps) box.appendChild(stepNode(s));
    return box;
  }

  /** 等待中的占位气泡 */
  function busyBubble(text = '思考中…') {
    return el(
      'div',
      { class: 'chat__row chat__row--assistant' },
      el(
        'div',
        { class: 'chat__bubble chat__bubble--assistant chat__bubble--thinking' },
        el('span', { class: 'chat__spinner' }),
        el('span', { class: 'chat__thinking-text' }, text),
      ),
    );
  }

  function approvalNode(call) {
    const box = el(
      'div',
      { class: 'chat__approval' },
      el('div', { class: 'chat__approval-head' }, icon('warn', 15), el('b', {}, '需要你确认')),
      el(
        'div',
        { class: 'chat__approval-msg' },
        el('div', {}, call.label),
        el(
          'pre',
          { class: 'chat__step-pre' },
          JSON.stringify(call.args || {}, null, 2).slice(0, 1200),
        ),
      ),
      el(
        'div',
        { class: 'row' },
        el('button', { class: 'btn btn--sm btn--danger', onclick: () => approve(call) }, '允许执行'),
        el('button', { class: 'btn btn--sm', onclick: () => reject(call) }, '取消'),
      ),
    );
    return box;
  }

  function scrollDown() {
    requestAnimationFrame(() => {
      log.scrollTop = log.scrollHeight;
    });
  }

  async function send() {
    const text = input.value.trim();
    if (!text || busy || !canSend()) return;

    input.value = '';
    busy = true;
    sendBtn.disabled = true;

    if (!history.length) mount(log);
    history.push({ role: 'user', content: text });
    log.appendChild(bubble('user', text));
    const thinking = busyBubble();
    log.appendChild(thinking);
    scrollDown();

    try {
      const res = await api.aiChat({ messages: history });
      thinking.remove();

      if (res.steps?.length) log.appendChild(stepList(res.steps));

      if (res.reply) {
        history.push({ role: 'assistant', content: res.reply });
        log.appendChild(bubble('assistant', res.reply));
      }

      if (res.needsApproval) {
        pendingState = res.resume || null;
        log.appendChild(approvalNode(res.needsApproval));
        // 让侧栏/页面感知到有服务器状态变化（工具可能已经启停了服务）
        notify('instances');
      }

      scrollDown();
    } catch (err) {
      thinking.remove();
      log.appendChild(
        el(
          'div',
          { class: 'chat__row chat__row--assistant' },
          el('div', { class: 'chat__bubble chat__bubble--assistant chat__bubble--err' }, `出错了：${err.message}`),
        ),
      );
      scrollDown();
    } finally {
      busy = false;
      sendBtn.disabled = false;
      input.focus();
    }
  }

  async function approve(call) {
    if (busy) return;
    busy = true;
    sendBtn.disabled = true;
    // 卡片要把按钮换成"已执行"的痕迹再收起来，否则用户不知道点没点上
    const card = document.querySelector('.chat__approval');
    card?.querySelector('.row')?.replaceChildren(el('span', { class: 'small dim' }, '已允许，正在执行…'));

    const thinking = busyBubble('执行中…');
    log.appendChild(thinking);
    try {
      const res = await api.aiChat({ messages: history, approve: call.id, pending: pendingState });
      thinking.remove();
      pendingState = null;
      card?.remove();

      if (res.steps?.length) log.appendChild(stepList(res.steps));
      if (res.reply) {
        history.push({ role: 'assistant', content: res.reply });
        log.appendChild(bubble('assistant', res.reply));
      }
      if (res.needsApproval) {
        pendingState = res.resume || null;
        log.appendChild(approvalNode(res.needsApproval));
      }
      notify('instances');
      scrollDown();
    } catch (err) {
      thinking.remove();
      // 执行失败要把卡片留着，让用户能重试或改主意
      card?.querySelector('.chat__approval-msg')?.appendChild(
        el('div', { style: { marginTop: '8px' } }, `执行失败：${err.message}`),
      );
      log.appendChild(
        el('div', { class: 'chat__row chat__row--assistant' }, el('div', { class: 'chat__bubble chat__bubble--err' }, `执行失败：${err.message}`)),
      );
      scrollDown();
    } finally {
      busy = false;
      sendBtn.disabled = false;
    }
  }

  function reject() {
    pendingState = null;
    document.querySelector('.chat__approval')?.remove();
    history.push({ role: 'assistant', content: '（用户拒绝了这个操作）' });
    log.appendChild(bubble('user', '不用了，跳过这个操作'));
    scrollDown();
  }

  input.addEventListener('keydown', (e) => {
    // Enter 发送，Shift+Enter 换行
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });

  root.append(
    el(
      'div',
      { class: 'page page--chat' },
      el('h1', { class: 'title-lg' }, 'AI 助手'),
      el(
        'div',
        { class: 'section__desc' },
        '接入你自己的大模型 API，让 AI 直接帮你操作面板。密钥只存在本机。',
      ),
      setupHost,
      wrap,
    ),
  );

  mount(
    wrap,
    log,
    el(
      'div',
      { class: 'chat__composer' },
      input,
      el(
        'div',
        { class: 'chat__composer-side' },
        sendBtn,
        el('div', { class: 'chat__hint' }, 'Enter 发送 · Shift+Enter 换行'),
      ),
    ),
  );

  renderWelcome();

  // 加载配置：没配置就把配置卡片直接摆在聊天框上面，而不是让用户去别处找
  api
    .aiConfig()
    .then((c) => {
      cfg = c;
      if (!cfg.hasKey && !String(cfg.baseUrl).includes('127.0.0.1')) {
        mount(
          setupHost,
          el('div', { class: 'chat__setup' },
            el('div', { class: 'doc__note doc__note--info' }, icon('info', 14), el('div', {}, '还差一步：填入你自己的 API Key 就能用了。AI 会通过工具直接操作这个面板。')),
            configCard(cfg, (next) => {
              cfg = next;
              notify('ai-config');
            }),
          ),
        );
        input.disabled = true;
        sendBtn.disabled = true;
      } else {
        mount(setupHost);
        input.focus();
      }
    })
    .catch((err) => {
      mount(setupHost, el('div', { class: 'doc__note doc__note--err' }, icon('warn', 14), el('div', {}, `读取 AI 配置失败：${err.message}`)));
    });

  return () => {};
}

/** 设置页用的 AI 配置小节（内容已在 configCard 内部包好卡片） */
export function aiSettingsCard() {
  const host = el('div', {});
  const paint = (cfg) => mount(host, configCard(cfg, paint));

  api
    .aiConfig()
    .then(paint)
    .catch((err) =>
      mount(host, el('div', { class: 'doc__note doc__note--err' }, icon('warn', 14), el('div', {}, `AI 配置读取失败：${err.message}`))),
    );
  return host;
}
