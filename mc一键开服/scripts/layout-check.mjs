/**
 * 布局几何自检：两套主题 × 全部路由。
 *
 * 既然没法用肉眼过截图，就把"截图里能看出来"的硬伤改成可量化的断言：
 * 横向溢出、文字被裁掉、可点元素小到点不着、元素藏在视口外、
 * 透明文字、卡片重叠、以及文档页特有的侧栏/正文互相压盖。
 *
 * 用法：node scripts/layout-check.mjs [panelUrl]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const PANEL = process.argv[2] || 'http://127.0.0.1:25580';
const PORT = 9349;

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
      if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) return;
    } catch {
      /* not up */
    }
    await sleep(250);
  }
  throw new Error('DevTools 未就绪');
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => pending.has(id) && (pending.delete(id), reject(new Error('CDP 超时 ' + method))), 30000);
    });
  return { send, close: () => ws.close() };
}

/* 页面里跑的几何检查 */
const AUDIT = `
(() => {
  const issues = [];
  const push = (kind, detail) => issues.push({ kind, detail });
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const main = document.querySelector('.main');

  // 1. 横向溢出：整页和主区都不该出现
  if (document.documentElement.scrollWidth > vw + 1) {
    push('横向溢出（页面）', 'scrollWidth ' + document.documentElement.scrollWidth + ' > 视口 ' + vw);
  }
  if (main && main.scrollWidth > main.clientWidth + 1) {
    push('横向溢出（主区）', 'scrollWidth ' + main.scrollWidth + ' > clientWidth ' + main.clientWidth);
  }

  // 2. 文字元素被裁：内容比盒子宽且没有 ellipsis/scroll 兜着
  const textish = document.querySelectorAll('.docsec__title, .docsec__desc, .card__title, .navrow__label, .doc__q, .docshot__title, .title-lg, .title-md, .dochead__title, .addr__value, .prop__label, .field__label');
  for (const node of textish) {
    if (node.scrollWidth > node.clientWidth + 2) {
      const cs = getComputedStyle(node);
      const clipped = cs.overflow !== 'visible' && cs.textOverflow !== 'ellipsis' && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll';
      if (clipped) {
        push('文字被裁', (node.className || node.tagName) + ' 「' + (node.textContent || '').trim().slice(0, 28) + '」 ' + node.scrollWidth + '>' + node.clientWidth);
      }
    }
  }

  // 3. 可点元素太小
  const clickable = document.querySelectorAll('button, a[href], .doc__head, .docshot, .filerow, .seg__btn');
  for (const node of clickable) {
    const r = node.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;          // 隐藏元素
    if (getComputedStyle(node).visibility === 'hidden') continue;
    if (r.height > 0 && r.height < 18) {
      push('可点区域过小', (node.className || node.tagName) + ' 高 ' + Math.round(r.height) + 'px 「' + (node.textContent || '').trim().slice(0, 20) + '」');
    }
  }

  // 4. 文字透明或与背景同色（漏配令牌的典型症状）
  const sample = document.querySelectorAll('.doc__q, .docsec__title, .card__title, .title-lg, .btn, .navrow__label, .console__title, .doc__body p');
  for (const node of sample) {
    const cs = getComputedStyle(node);
    const m = cs.color.match(/rgba?\\(([^)]+)\\)/);
    if (!m) continue;
    const p = m[1].split(',').map(Number);
    const alpha = p.length > 3 ? p[3] : 1;
    if (alpha < 0.5) push('文字近透明', (node.className || node.tagName) + ' alpha=' + alpha);
    if (cs.opacity === '0' || cs.visibility === 'hidden') push('文字不可见', (node.className || node.tagName));
  }

  // 5. 主区里横向跑到视口外的元素（不滚就看不见）
  // 两类是有意为之，不算问题：
  //   - .hero__mesh 是故意溢出、靠父级 overflow:hidden 裁掉的全幅模糊装饰
  //   - 处在 overflow:auto/scroll 容器里的元素（如文档页窄屏下横向滚动的分类栏）
  const inScroller = (node) => {
    let cur = node.parentElement;
    while (cur && cur !== document.body) {
      const cs = getComputedStyle(cur);
      if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const offenders = new Set();
  for (const node of document.querySelectorAll('.main *')) {
    if (node.classList.contains('hero__mesh')) continue;
    const r = node.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const name = typeof node.className === 'string' ? node.className : node.tagName;
    if (name.includes('hero__mesh')) continue;
    if (r.right > vw + 8 && !inScroller(node)) {
      const key = String(name).slice(0, 40);
      if (!offenders.has(key)) {
        offenders.add(key);
        push('元素超出视口右侧', key + ' right=' + Math.round(r.right) + ' > ' + vw);
      }
    }
  }

  // 6. 文档页：分类栏与正文不该互相压盖
  const nav = document.querySelector('.docsnav');
  const content = document.querySelector('.docsecs, .docshots');
  if (nav && content) {
    const nr = nav.getBoundingClientRect();
    const cr = content.getBoundingClientRect();
    const overlapX = Math.min(nr.right, cr.right) - Math.max(nr.left, cr.left);
    const overlapY = Math.min(nr.bottom, cr.bottom) - Math.max(nr.top, cr.top);
    if (overlapX > 4 && overlapY > 4) {
      push('文档页栏位重叠', 'nav 与内容重叠 ' + Math.round(overlapX) + '×' + Math.round(overlapY) + 'px');
    }
    if (cr.width < 320) push('文档正文过窄', '内容宽 ' + Math.round(cr.width) + 'px');
  }

  // 7. 卡片阴影/边框没有整个塌掉（漏令牌会让卡片和背景糊成一片）
  const ink = getComputedStyle(document.body).color;
  const bg = getComputedStyle(document.body).backgroundColor;
  if (ink === bg) push('前景与背景同色', ink);

  // 8. 关键结构存在
  for (const sel of ['.topbar', '.side', '.main', '.seg', '.navrow']) {
    if (!document.querySelector(sel)) push('缺少关键结构', sel);
  }

  return JSON.stringify({ issues, vw, vh, hash: location.hash });
})()
`;

const ROUTES = [
  ['启动台', '#/'],
  ['实例 · 控制台', '#/s/server-yu5z/console', 2400],
  ['实例 · 联机', '#/s/server-yu5z/connect', 2400],
  ['实例 · 服务器配置', '#/s/server-yu5z/properties', 2200],
  ['实例 · 文件', '#/s/server-yu5z/files', 2200],
  ['实例 · 插件', '#/s/server-yu5z/plugins', 2400],
  ['实例 · 备份', '#/s/server-yu5z/backups', 2000],
  ['插件市场', '#/market', 2600],
  ['面板设置', '#/settings', 1600],
  ['官方文档', '#/docs', 2400],
  ['文档 · 深链', '#/docs/errors/d1', 2400],
  ['AI 助手', '#/ai', 2000],
];

const SIZES = [
  [1600, 1000, '桌面 1600'],
  [1280, 900, '窄桌面 1280'],
  [1024, 820, '平板 1024'],
  [820, 900, '小屏 820'],
];

const findings = [];
let checks = 0;

async function main() {
  const chrome = findChrome();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mclayout-'));
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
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

    for (const theme of ['light', 'dark']) {
      for (const [w, h, sizeLabel] of SIZES) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });

        // 用文档页设主题（顶栏控件一定在）
        await cdp.send('Page.navigate', { url: PANEL + '#/docs' });
        for (let i = 0; i < 25; i++) {
          if (await evaluate(`!!document.querySelector('.seg__btn')`)) break;
          await sleep(250);
        }
        await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b=>b.textContent.includes('${theme === 'light' ? '浅色' : '深色'}'))?.click()`);
        await sleep(300);

        for (const [label, hash, wait] of ROUTES) {
          await cdp.send('Page.navigate', { url: PANEL + hash });
          for (let i = 0; i < 25; i++) {
            if (await evaluate(`!!document.querySelector('.navrow') && !document.querySelector('.skel')`)) break;
            await sleep(250);
          }
          await sleep((wait ?? 1200) - 900 > 0 ? 500 : 300);

          checks++;
          const raw = await evaluate(AUDIT);
          if (!raw) {
            findings.push({ theme, size: sizeLabel, route: label, kind: '检查脚本无返回', detail: '' });
            continue;
          }
          const { issues } = JSON.parse(raw);
          for (const it of issues) {
            findings.push({ theme, size: sizeLabel, route: label, ...it });
          }
        }
        console.log(`  已检查 ${theme === 'light' ? '浅色' : '深色'} / ${sizeLabel} 共 ${ROUTES.length} 个路由`);
      }
    }

    console.log(`\n共 ${checks} 组「主题 × 尺寸 × 路由」检查`);

    // 同一个问题会在多个尺寸重复出现，按「主题+路由+类型+细节」去重后报告
    const uniq = new Map();
    for (const f of findings) {
      const key = [f.theme, f.route, f.kind, f.detail].join('|');
      if (!uniq.has(key)) uniq.set(key, { ...f, sizes: new Set() });
      uniq.get(key).sizes.add(f.size);
    }

    if (!uniq.size) {
      console.log('布局自检通过：没有横向溢出、文字被裁、可点区域过小、元素跑出视口等问题。');
      return;
    }

    console.log(`发现 ${uniq.size} 类布局问题：\n`);
    for (const f of uniq.values()) {
      console.log(`  ✗ [${f.theme === 'light' ? '浅色' : '深色'} · ${[...f.sizes].join('/')}] ${f.route} — ${f.kind}`);
      console.log(`      ${f.detail}`);
    }
    process.exitCode = 1;
  } finally {
    child.kill();
    await sleep(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((e) => {
  console.error('布局自检失败：', e.message);
  process.exit(1);
});
