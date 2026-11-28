/**
 * 主题：浅色 / 深色 / 跟随系统。
 *
 * 三态而不是两态 —— 「跟随系统」需要保留用户的意图，否则一旦用户手动切过，
 * 系统在傍晚自动转深色时面板就不会跟着动了。
 *
 * 实现方式：把最终结果写到 <html data-theme="light|dark">，把用户意图写到
 * <html data-theme-mode="light|dark|system">。CSS 只认 data-theme，
 * 所以样式层永远只有两套分支，不需要三态选择器。
 *
 * 首帧闪烁由 index.html 里的内联脚本挡住，这里只负责后续切换与持久化。
 */

const STORAGE_KEY = 'mc.theme';
const MODES = ['light', 'dark', 'system'];

export const THEME_LABEL = { light: '浅色', dark: '深色', system: '跟随系统' };

const media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

const listeners = new Set();

/** 用户意图：light | dark | system */
export function themeMode() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return MODES.includes(saved) ? saved : 'system';
  } catch {
    return 'system';
  }
}

/** 实际生效的主题：light | dark（已把 system 解析掉） */
export function resolvedTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function resolveMode(mode) {
  if (mode === 'system') return media?.matches ? 'dark' : 'light';
  return mode === 'dark' ? 'dark' : 'light';
}

export function applyTheme(mode = themeMode()) {
  const resolved = resolveMode(mode);
  const root = document.documentElement;

  root.dataset.theme = resolved;
  root.dataset.themeMode = mode;
  // 让原生控件（滚动条、下拉箭头、日期选择器）跟着变色
  root.style.colorScheme = resolved;

  for (const fn of listeners) {
    try {
      fn(resolved, mode);
    } catch (err) {
      console.error('theme listener failed', err);
    }
  }
  return resolved;
}

export function setTheme(mode) {
  const next = MODES.includes(mode) ? mode : 'system';
  try {
    // 存 'system' 而不是删键，这样「用户主动选了跟随系统」和「从没选过」不会混淆
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* 隐私模式下写不进去也不影响本次会话 */
  }
  return applyTheme(next);
}

/** 订阅实际主题变化（包含系统偏好变化引起的）。返回退订函数。 */
export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// 系统偏好变化时，只有「跟随系统」模式需要重绘
media?.addEventListener?.('change', () => {
  if (themeMode() === 'system') applyTheme('system');
});

/** 顶栏用的三态分段控件 */
export function themeSwitch() {
  const host = document.createElement('div');
  host.className = 'seg';
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', '外观主题');

  const buttons = MODES.map((mode) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'seg__btn';
    btn.textContent = THEME_LABEL[mode];
    btn.addEventListener('click', () => {
      setTheme(mode);
      sync();
    });
    host.appendChild(btn);
    return btn;
  });

  function sync() {
    const mode = themeMode();
    buttons.forEach((btn, i) => {
      const active = MODES[i] === mode;
      btn.setAttribute('aria-pressed', String(active));
      btn.title = active ? `当前：${THEME_LABEL[MODES[i]]}` : `切换到${THEME_LABEL[MODES[i]]}`;
    });
    host.title = `外观：${THEME_LABEL[mode]}${mode === 'system' ? `（当前为${THEME_LABEL[resolvedTheme()]}）` : ''}`;
  }

  sync();
  // 系统偏好变化后按钮上的「当前为…」提示也要跟着更新
  onThemeChange(sync);
  return host;
}

// 模块加载即对齐一次（内联脚本已经设过，这里兜住脚本被单独引入的情况）
applyTheme();

// 供 Charger Launcher 内嵌 WebView2 实时同步深浅色主题
if (typeof window !== 'undefined') {
  window.__chargerSetTheme = (mode) => setTheme(mode);
}
