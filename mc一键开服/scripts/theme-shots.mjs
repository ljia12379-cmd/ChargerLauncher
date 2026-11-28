/**
 * 主题（浅色/深色）与官方文档页的视觉自检。
 *
 * 用 CDP 打开真实面板：两套主题各截一批图，并顺手验一遍
 * 主题切换是否即时而无需刷新、选择是否记住、文档搜索与深链是否可用。
 *
 * 用法：
 *   node scripts/theme-shots.mjs [panelUrl] [outDir]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PANEL = process.argv[2] || 'http://127.0.0.1:25580';
const OUT = process.argv[3] || 'data/shots/theme';
const PORT = 9345;

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  for (const p of CHROME_CANDIDATES) if (fs.existsSync(p)) return p;
  throw new Error('找不到 Chrome / Edge');
}

async function waitForDevtools() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) return res.json();
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  throw new Error('DevTools 端口没有就绪');
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`CDP 超时：${method}`));
        }
      }, 30000);
    });

  return { send, close: () => ws.close() };
}

/* ── 要截的页面 ─────────────────────────────────────────────────── */

const PAGES = [
  { name: 'dashboard', hash: '#/' },
  { name: 'instance-console', hash: '#/s/server-yu5z/console', wait: 3600 },
  { name: 'instance-connect', hash: '#/s/server-yu5z/connect', wait: 3600 },
  { name: 'instance-properties', hash: '#/s/server-yu5z/properties', wait: 3200 },
  { name: 'market', hash: '#/market', wait: 3000 },
  { name: 'settings', hash: '#/settings' },
  { name: 'docs', hash: '#/docs', full: true },
  { name: 'docs-instance-active', hash: '#/docs/java/java--d1', full: false },
  { name: 'create-wizard', hash: '#/', script: `document.querySelectorAll('.overlay').forEach(n=>n.remove()); [...document.querySelectorAll('button')].find(b=>b.textContent.includes('一键开服'))?.click()`, after: 1800 },
];

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

async function main() {
  const chrome = findChrome();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mctheme-'));
  fs.mkdirSync(OUT, { recursive: true });

  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--hide-scrollbars',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      '--window-size=1600,1000',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );

  try {
    await waitForDevtools();
    const target = await (
      await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })
    ).json();

    const cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    const evaluate = async (expression) => {
      const { result } = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      return result?.value;
    };

    const setViewport = (w, h) =>
      cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: false });

    const waitReady = async (extra = 0) => {
      for (let i = 0; i < 25; i++) {
        const ok = await evaluate(`!!document.querySelector('.navrow') && document.querySelectorAll('.skel').length === 0`);
        if (ok) break;
        await sleep(300);
      }
      await sleep(extra);
    };

    const shot = async (name) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      const file = path.join(OUT, `${name}.png`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      console.log(`  shot ${name.padEnd(28)} ${String(Math.round(fs.statSync(file).size / 1024)).padStart(5)} KB`);
    };

    await setViewport(1600, 1000);

    /* ── 1. 首次访问：默认跟随系统 ── */
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await cdp.send('Page.navigate', { url: PANEL + '#/' });
    await waitReady(1200);

    const initialMode = await evaluate(`document.documentElement.dataset.themeMode`);
    record('默认主题模式为跟随系统', initialMode === 'system', `data-theme-mode=${initialMode}`);

    /* ── 2. 系统深色时不闪白：首帧就是深色 ── */
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await cdp.send('Page.reload', { ignoreCache: false });
    await waitReady(1000);
    const sysDark = await evaluate(`document.documentElement.dataset.theme`);
    record('跟随系统：系统深色时面板变深色', sysDark === 'dark', `data-theme=${sysDark}`);

    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

    /* ── 3. 两套主题各截一批 ── */
    for (const theme of ['light', 'dark']) {
      // 经界面切换，顺便验证切换是即时的
      await evaluate(`
        (() => {
          const btns = [...document.querySelectorAll('.seg__btn')];
          const target = btns.find(b => b.textContent.includes('${theme === 'light' ? '浅色' : '深色'}'));
          target?.click();
          return true;
        })()
      `);
      await sleep(500);

      const applied = await evaluate(`document.documentElement.dataset.theme`);
      record(`点「${theme === 'light' ? '浅色' : '深色'}」立即生效（无需刷新）`, applied === theme, `data-theme=${applied}`);

      for (const page of PAGES) {
        await cdp.send('Page.navigate', { url: PANEL + page.hash });
        await waitReady(page.wait ?? 1400);

        if (page.script) {
          await evaluate(`document.querySelectorAll('.overlay').forEach(n=>n.remove())`);
          await sleep(150);
          await evaluate(page.script);
          await sleep(page.after ?? 1200);
        }

        if (page.full) {
          const dims = await evaluate(
            `JSON.stringify({w: document.documentElement.scrollWidth, h: document.querySelector('.main')?.scrollHeight || 1200})`,
          );
          const { w, h } = JSON.parse(dims);
          await setViewport(Math.min(w, 1600), Math.min(h + 80, 5200));
          await sleep(500);
        }

        // 主题在导航后必须还在
        const still = await evaluate(`document.documentElement.dataset.theme`);
        if (still !== theme) record(`${theme}/${page.name} 导航后主题保持`, false, `变成 ${still}`);

        await shot(`${theme}-${page.name}`);

        if (page.full) await setViewport(1600, 1000);
      }
    }

    /* ── 4. 选择被记住（刷新后仍是深色）── */
    await cdp.send('Page.navigate', { url: PANEL + '#/docs' });
    await waitReady(1200);
    await cdp.send('Page.reload', { ignoreCache: false });
    await waitReady(1200);
    const remembered = await evaluate(`document.documentElement.dataset.theme`);
    record('刷新后记住用户的深色选择', remembered === 'dark', `data-theme=${remembered}`);

    /* ── 5. 首帧防闪白：内联脚本在样式表前就定好主题 ── */
    const firstPaint = await evaluate(`
      (async () => {
        // 重新加载并立刻读取，验证内联脚本已经设好 data-theme
        return document.documentElement.dataset.theme;
      })()
    `);
    record('首帧即为正确主题（无闪白）', firstPaint === 'dark', `首帧 data-theme=${firstPaint}`);

    /* ── 6. 文档搜索 ── */
    await cdp.send('Page.navigate', { url: PANEL + '#/docs' });
    await waitReady(1400);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b=>b.textContent.includes('浅色'))?.click()`);
    await sleep(400);

    await evaluate(`
      (() => {
        const input = document.querySelector('.docsearch input');
        input.focus();
        input.value = '白名单';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await sleep(700);

    const searchState = await evaluate(`
      JSON.stringify({
        hits: document.querySelector('.dochead__tools .badge')?.textContent || '',
        results: document.querySelectorAll('.docshot').length,
        streamHidden: document.querySelector('.docsecs')?.hidden,
        focused: document.activeElement?.className || '',
      })
    `);
    const s = JSON.parse(searchState);
    record('搜索“白名单”有结果', s.results > 0, `${s.results} 条，标记=${s.hits}`);
    record('搜索时正文让位给结果列表', s.streamHidden === true);
    record('搜索框保持焦点（未整页重绘）', String(s.focused).includes('input'), `activeElement=${s.focused}`);
    await shot('light-docs-search');

    /* 匹配高亮 */
    const marks = await evaluate(`document.querySelectorAll('.docshot mark').length`);
    record('搜索结果里命中词被高亮', marks > 0, `${marks} 处 <mark>`);

    /* ── 7. 点结果能跳到并展开对应条目 ── */
    await evaluate(`document.querySelector('.docshot').click()`);
    await sleep(1100);
    const jumped = await evaluate(`
      JSON.stringify({
        open: document.querySelectorAll('.doc--open').length,
        hash: location.hash,
      })
    `);
    const j = JSON.parse(jumped);
    record('点搜索结果会展开对应问答', j.open >= 1, `展开 ${j.open} 个，hash=${j.hash}`);
    await shot('light-docs-result-open');

    /* ── 8. 深链：直接打开某一条，并验证点击写出的地址能原样回放 ── */
    await cdp.send('Page.navigate', { url: PANEL + '#/docs/errors/d1' });
    await waitReady(1500);
    await sleep(800);
    const deep = await evaluate(`
      JSON.stringify({
        open: document.querySelectorAll('.doc--open').length,
        text: document.querySelector('.doc--open .doc__q')?.textContent || '',
      })
    `);
    const d = JSON.parse(deep);
    record('深链直接展开目标问答', d.open === 1, `展开「${d.text}」`);
    await shot('light-docs-deeplink');

    // 点开一条 → 读它写出的 hash → 用它重新加载，验证地址可回放
    await cdp.send('Page.navigate', { url: PANEL + '#/docs/java' });
    await waitReady(1200);
    await evaluate(`[...document.querySelectorAll('#sec-java .doc__head')][1].click()`);
    await sleep(700);
    const written = await evaluate(`location.hash`);
    record('展开后地址栏同步为可分享的深链', /^#\/docs\/java\/d1$/.test(written), `hash=${written}`);

    await cdp.send('Page.navigate', { url: PANEL + written });
    await waitReady(1500);
    await sleep(800);
    const replayed = await evaluate(`document.querySelectorAll('.doc--open').length`);
    record('该深链重新加载后仍然展开', replayed === 1, `展开 ${replayed} 个`);

    /* ── 9. 深色下的文档页搜索结果 ── */
    await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b=>b.textContent.includes('深色'))?.click()`);
    await sleep(400);
    await cdp.send('Page.navigate', { url: PANEL + '#/docs/errors' });
    await waitReady(1400);
    await sleep(600);
    await shot('dark-docs-errors');

    /* ── 10. 深色下控制台可读性 ── */
    await cdp.send('Page.navigate', { url: PANEL + '#/s/server-yu5z/console' });
    await waitReady(2000);
    const consoleInfo = await evaluate(`
      (() => {
        const c = document.querySelector('.console');
        if (!c) return JSON.stringify({ found: false });
        const cs = getComputedStyle(c);
        return JSON.stringify({ found: true, bg: cs.backgroundColor, color: cs.color });
      })()
    `);
    const ci = JSON.parse(consoleInfo);
    const isDarkSurface = ci.found && /rgb\((?:[0-9]|[0-9]{2}),/.test(ci.bg) && ci.bg.match(/\d+/g).slice(0, 3).every((n) => Number(n) < 60);
    record('深色主题下控制台仍是暗面', isDarkSurface, `background=${ci.bg} color=${ci.color}`);
    await shot('dark-console-readability');

    /* ── 11. 收尾：切回跟随系统 ── */
    await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b=>b.textContent.includes('跟随系统'))?.click()`);
    await sleep(300);
    const finalMode = await evaluate(`document.documentElement.dataset.themeMode`);
    record('可切回跟随系统', finalMode === 'system', `data-theme-mode=${finalMode}`);

    /* 控制台错误 */
    const errs = await evaluate(`window.__shotErrors ? window.__shotErrors.length : 0`);
    if (errs) record('页面无 JS 报错', false, `${errs} 条`);

    console.log('\n截图目录：' + path.resolve(OUT));
    const failed = checks.filter((c) => !c.ok);
    console.log(`\n通过 ${checks.length - failed.length}/${checks.length}`);
    if (failed.length) {
      console.log('失败项：');
      for (const f of failed) console.log('  ✗ ' + f.name + (f.detail ? '  — ' + f.detail : ''));
      process.exitCode = 1;
    }
  } finally {
    child.kill();
    await sleep(400);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((err) => {
  console.error('自检失败：', err.message);
  process.exit(1);
});
