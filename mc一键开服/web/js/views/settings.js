import { api } from '../api.js';
import { state, notify } from '../state.js';
import { el, icon, fmtBytes, toast, toastError, statTile } from '../ui.js';
import { aiSettingsCard } from './ai.js';

export function renderSettings(root) {
  const sys = state.system || {};
  const settings = state.settings || {};

  const autoEula = el('input', { type: 'checkbox', checked: settings.autoEula !== false });
  const autoJre = el('input', { type: 'checkbox', checked: settings.autoJre !== false });
  const defaultMem = el('input', { class: 'input', type: 'number', value: String(settings.defaultMemMb || 2048), min: '512', step: '512' });
  const javaSelect = el(
    'select',
    { class: 'select' },
    el('option', { value: '' }, '自动选择（推荐）'),
    ...(sys.javas || []).map((j) => el('option', { value: j.path, selected: settings.javaPath === j.path }, `${j.vendor} ${j.major} — ${j.path}`)),
  );

  root.append(
    el(
      'div',
      { class: 'page' },
      el('h1', { class: 'title-lg' }, '面板设置'),
      el('div', { class: 'section__desc' }, '这些是全局默认值，单个实例可以在自己的「实例设置」里覆盖。'),

      el(
        'div',
        { class: 'grid grid--4', style: { marginTop: '24px' } },
        statTile('操作系统', sys.platform === 'win32' ? 'Windows' : sys.platform === 'darwin' ? 'macOS' : 'Linux', `${sys.arch} · ${sys.cpus} 核`),
        statTile('物理内存', sys.totalMemMb ? fmtBytes(sys.totalMemMb * 1024 * 1024) : '—', sys.freeMemMb ? `当前可用 ${fmtBytes(sys.freeMemMb * 1024 * 1024)}` : ''),
        statTile('Node.js', sys.node || '—', '面板运行时'),
        statTile('检测到的 JVM', String((sys.javas || []).length), (sys.javas || [])[0] ? `最高 Java ${sys.javas[0].major}` : '未检测到 Java'),
      ),

      el(
        'div',
        { style: { marginTop: '24px' } },
        aiSettingsCard(),
      ),

      el(
        'div',
        { class: 'split', style: { marginTop: '24px' } },
        el(
          'div',
          { class: 'stack stack--md' },
          el(
            'div',
            { class: 'card card--flat' },
            el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, '开服默认值')),
            el(
              'div',
              { class: 'stack stack--md' },
              el(
                'label',
                { class: 'switch', style: { alignItems: 'flex-start' } },
                autoEula,
                el('i', { class: 'switch__track', style: { marginTop: '4px' } }),
                el(
                  'span',
                  { class: 'switch__label' },
                  '自动写入 eula.txt',
                  el('div', { class: 'field__help' }, '启动前若发现没有同意 EULA，面板会自动写入 eula=true。关闭后需要你自己在文件页里创建。'),
                ),
              ),
              el(
                'label',
                { class: 'switch', style: { alignItems: 'flex-start' } },
                autoJre,
                el('i', { class: 'switch__track', style: { marginTop: '4px' } }),
                el(
                  'span',
                  { class: 'switch__label' },
                  '需要时自动下载 Java',
                  el(
                    'div',
                    { class: 'field__help' },
                    '老版本 Minecraft（1.12.2、1.16.5 等）必须跑在 Java 8 上。开启后，遇到本机缺少对应 Java 时会自动从国内镜像下载一个（约 38 MB，十秒左右）放到 data/jre/，不用你手动装。',
                  ),
                ),
              ),
              el('div', { class: 'field' }, el('label', { class: 'field__label' }, '默认最大内存 (MB)'), defaultMem, el('div', { class: 'field__help' }, '新建服务器时向导里的初始值。')),
              el('div', { class: 'field' }, el('label', { class: 'field__label' }, '默认 Java 运行时'), javaSelect, el('div', { class: 'field__help' }, '留空时按版本需求自动挑选合适的 JVM（不是简单地挑最高版本）。')),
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
                    const next = await api.saveSettings({
                      autoEula: autoEula.checked,
                      autoJre: autoJre.checked,
                      defaultMemMb: Number(defaultMem.value) || 2048,
                      javaPath: javaSelect.value,
                    });
                    state.settings = next;
                    toast('面板设置已保存', { kind: 'ok' });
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
            el(
              'button',
              {
                class: 'btn',
                onclick: async (e) => {
                  const btn = e.currentTarget;
                  btn.disabled = true;
                  btn.textContent = '检测中…';
                  try {
                    state.system = await api.system();
                    notify('instances');
                    toast(`检测到 ${(state.system.javas || []).length} 个 JVM`, { kind: 'ok', title: '重新检测完成' });
                  } catch (err) {
                    toastError(err);
                  } finally {
                    btn.disabled = false;
                    btn.textContent = '重新检测 Java';
                  }
                },
              },
              icon('refresh', 14),
              '重新检测 Java',
            ),
          ),
        ),
        el(
          'div',
          { class: 'stack stack--md' },
          el(
            'div',
            { class: 'card card--flat' },
            el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, '已安装的 Java')),
            (sys.javas || []).length
              ? el(
                  'div',
                  { class: 'stack stack--xs' },
                  ...sys.javas.map((j) =>
                    el(
                      'div',
                      { class: 'row', style: { padding: '8px 0', borderBottom: '1px solid var(--hairline)' } },
                      el('span', { class: 'badge badge--mono' }, `JAVA ${j.major}`),
                      el('div', { class: 'stack', style: { flex: '1', minWidth: '0' } },
                        el('span', { class: 'small' }, j.vendor),
                        el('span', { class: 'caption muted truncate' }, j.path),
                      ),
                      j.managed ? el('span', { class: 'badge badge--violet' }, '面板下载') : null,
                    ),
                  ),
                )
              : el('div', { class: 'small dim' }, '没有检测到 JVM。面板会在需要时自动下载（需在「开服默认值」里开启），也可以手动安装 Eclipse Temurin。'),
          ),
          el(
            'div',
            { class: 'card card--flat' },
            el('div', { class: 'card__head' }, el('div', { class: 'card__title' }, '关于')),
            el(
              'table',
              { class: 'table' },
              el(
                'tbody',
                {},
                el('tr', {}, el('td', { class: 'muted nowrap' }, '面板版本'), el('td', { class: 'mono' }, 'v1.0.0')),
                el('tr', {}, el('td', { class: 'muted nowrap' }, '数据目录'), el('td', { class: 'mono caption' }, 'data/')),
                el('tr', {}, el('td', { class: 'muted nowrap' }, '服务端核心'), el('td', { class: 'caption' }, 'PaperMC / Mojang / PurpurMC / FabricMC / Forge')),
                el('tr', {}, el('td', { class: 'muted nowrap' }, '插件索引'), el('td', { class: 'caption' }, 'Modrinth API')),
                el('tr', {}, el('td', { class: 'muted nowrap' }, 'Java 下载源'), el('td', { class: 'caption' }, '南京大学 / 清华 TUNA 镜像 → Adoptium')),
              ),
            ),
            el('div', { class: 'field__help', style: { marginTop: '12px' } }, '面板完全在本机运行，不上传任何数据；只有下载核心与搜索插件时会访问对应官方接口。'),
          ),
        ),
      ),
    ),
  );
}
