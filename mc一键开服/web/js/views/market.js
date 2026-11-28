import { api } from '../api.js';
import { state, notify } from '../state.js';
import { el, icon, fmtNumber, toast, toastError, typeLabel, emptyState, modal } from '../ui.js';

/** 独立的插件/Mod 市场页：先搜索，再挑一个实例安装。 */
export function renderMarket(root) {
  let type = 'paper';
  let version = '';
  let sort = 'relevance';
  let lastQuery = '';

  const resultsHost = el('div', { class: 'grid grid--two' });
  const versionsSel = el('select', { class: 'select', onchange: (e) => { version = e.target.value; if (lastQuery) run(0); } });
  const typeSel = el(
    'select',
    {
      class: 'select',
      onchange: (e) => {
        type = e.target.value;
        version = '';
        loadVersions();
        if (lastQuery) run(0);
      },
    },
    ...['paper', 'purpur', 'fabric', 'velocity', 'waterfall'].map((t) => el('option', { value: t, selected: t === type }, typeLabel(t))),
  );
  const sortSel = el(
    'select',
    { class: 'select', onchange: (e) => { sort = e.target.value; if (lastQuery) run(0); } },
    el('option', { value: 'relevance' }, '相关度'),
    el('option', { value: 'downloads' }, '下载量'),
    el('option', { value: 'follows' }, '关注数'),
    el('option', { value: 'newest' }, '最新发布'),
    el('option', { value: 'updated' }, '最近更新'),
  );
  const query = el('input', { class: 'input', placeholder: '搜索 Modrinth 上的插件与 Mod…' });
  query.addEventListener('keydown', (e) => e.key === 'Enter' && run(0));

  const countLabel = el('span', { class: 'caption muted' }, '输入关键词开始搜索');

  async function loadVersions() {
    versionsSel.replaceChildren(el('option', { value: '' }, '全部版本'));
    try {
      const { versions } = await api.versions(type);
      versionsSel.append(...versions.slice(0, 60).map((v) => el('option', { value: v }, v)));
    } catch {
      /* 忽略 */
    }
  }

  async function run(offset = 0) {
    const q = query.value.trim();
    if (!q) return;
    lastQuery = q;
    resultsHost.replaceChildren(
      el('div', { class: 'skel', style: { height: '96px' } }),
      el('div', { class: 'skel', style: { height: '96px' } }),
      el('div', { class: 'skel', style: { height: '96px' } }),
      el('div', { class: 'skel', style: { height: '96px' } }),
    );
    countLabel.textContent = '搜索中…';
    try {
      const res = await api.search({ q, type, version, sort, limit: 20, offset });
      countLabel.textContent = `共 ${fmtNumber(res.total_hits)} 个结果`;
      if (!res.hits.length) {
        mountResults([
          emptyState({
            title: '没有匹配的结果',
            desc: '试试更短的关键词，或者把「版本」筛选切换成全部。',
            iconName: 'search',
          }),
        ]);
        return;
      }
      mountResults(res.hits.map(card));    } catch (err) {
      countLabel.textContent = '搜索失败';
      mountResults([el('div', { class: 'caption', style: { color: 'var(--error)' } }, err.message)]);
    }
  }

  function mountResults(nodes) {
    resultsHost.replaceChildren(...nodes);
    if (nodes.length === 1 && nodes[0].classList.contains('empty')) resultsHost.style.gridTemplateColumns = '1fr';
    else resultsHost.style.gridTemplateColumns = '';
  }

  function card(hit) {
    const install = el('button', { class: 'btn btn--sm btn--primary' }, icon('download', 12), '安装到…');
    install.addEventListener('click', () => pickInstance(hit));

    // Modrinth 的 project_type 是主类型，插件项目也常标成 mod，
    // 所以这里按当前选中的平台来告诉用户它会以什么身份装进去。
    const kind = type === 'fabric' ? 'Mod' : '插件';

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
          el('span', { class: 'badge badge--mono' }, `${fmtNumber(hit.downloads)} 下载`),
          el('span', { class: kind === 'Mod' ? 'badge badge--violet' : 'badge badge--info' }, kind),
          hit.serverSide === 'unsupported' ? el('span', { class: 'badge badge--warn' }, '仅客户端') : null,
          ...(hit.categories || []).filter((c) => !['mod', 'plugin'].includes(c)).slice(0, 3).map((c) => el('span', { class: 'badge' }, c)),
        ),
      ),
      el('div', { style: { display: 'flex', alignItems: 'center' } }, install),
    );
  }

  function pickInstance(hit) {
    const candidates = state.instances.filter((i) => ['paper', 'purpur', 'fabric', 'velocity', 'waterfall'].includes(i.type));
    if (!candidates.length) {
      toast('先去「一键开服」创建一台 Paper 或 Fabric 服务器，再回来安装。', { kind: 'warn', title: '没有可安装的实例' });
      return;
    }
    const m = modal({
      title: `安装「${hit.title}」`,
      desc: '选择一个目标服务器，面板会自动匹配适配版本的文件。',
      body: el(
        'div',
        { class: 'stack stack--xs' },
        ...candidates.map((i) =>
          el(
            'button',
            {
              class: 'navrow',
              onclick: async () => {
                m.close();
                try {
                  const res = await api.installPlugin(i.id, { projectId: hit.id });
                  toast(`${res.file} → ${i.name}/${res.folder}/`, { kind: 'ok', title: '安装成功' });
                } catch (err) {
                  toastError(err, '安装失败');
                }
              },
            },
            icon('server', 15, 'navrow__icon'),
            el('span', { class: 'navrow__label' }, i.name),
            el('span', { class: 'navrow__meta' }, `${typeLabel(i.type)} ${i.version}`),
          ),
        ),
      ),
    });
  }

  loadVersions();

  root.append(
    el(
      'section',
      { class: 'hero', style: { paddingBottom: 'var(--sp-2xl)' } },
      el('div', { class: 'hero__mesh', style: { opacity: '0.34' } }),
      el('div', { class: 'hero__veil' }),
      el(
        'div',
        { class: 'hero__inner' },
        el('span', { class: 'eyebrow' }, 'MODRINTH · 实时索引'),
        el('h1', { class: 'hero__title', style: { fontSize: 'var(--fs-display-lg)', letterSpacing: '-1.28px' } }, '找插件，不用离开面板。'),
        el('p', { class: 'hero__lead' }, '搜索会按你选择的平台与游戏版本自动过滤，安装时直接落到 plugins/ 或 mods/ 文件夹。'),
      ),
    ),
    el(
      'div',
      { class: 'page' },
      el(
        'div',
        { class: 'card card--flat' },
        el(
          'div',
          { class: 'grid grid--4', style: { alignItems: 'end' } },
          el('div', { class: 'field', style: { gridColumn: 'span 2' } }, el('label', { class: 'field__label' }, '关键词'), el('div', { class: 'input-group' }, query, el('button', { class: 'btn btn--primary', onclick: () => run(0) }, icon('search', 14), '搜索'))),
          el('div', { class: 'field' }, el('label', { class: 'field__label' }, '平台'), typeSel),
          el('div', { class: 'field' }, el('label', { class: 'field__label' }, '游戏版本'), versionsSel),
        ),
        el('div', { class: 'row', style: { marginTop: '16px' } }, el('div', { class: 'field', style: { maxWidth: '200px' } }, el('label', { class: 'field__label' }, '排序'), sortSel), el('div', { class: 'spacer' }), countLabel),
      ),
      el('div', { style: { marginTop: '16px' } }, resultsHost),
    ),
  );
}
