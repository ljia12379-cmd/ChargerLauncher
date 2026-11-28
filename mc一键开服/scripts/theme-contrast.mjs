/**
 * 两套主题的对比度与配色自检。
 *
 * 用 WCAG 相对亮度公式实算正文/次要文字/彩色标签在各自底色上的对比度，
 * 这些正是"看着糊"最容易出问题的地方，比肉眼看截图更靠谱。
 *
 * 用法：node scripts/theme-contrast.mjs [panelUrl]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const PANEL = process.argv[2] || 'http://127.0.0.1:25580';
const PORT = 9347;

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
      if (res.ok) return;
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

/* 页面里跑的取样脚本：读取关键元素的"前景色 + 实际背景色"，算 WCAG 对比度 */
const AUDIT = `
(() => {
  const parse = (c) => {
    const m = String(c).match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(',').map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  // 沿祖先链找第一个不透明的背景
  const bgOf = (node) => {
    let cur = node;
    while (cur && cur !== document.documentElement) {
      const c = parse(getComputedStyle(cur).backgroundColor);
      if (c && c.a > 0.85) return c;
      cur = cur.parentElement;
    }
    return parse(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const blend = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });

  const targets = [
    ['正文 body', 'body'],
    ['卡片标题', '.card__title, .docsec__title'],
    ['次要说明 .docsec__desc', '.docsec__desc'],
    ['表格单元格内容', '.doc__table td'],
    ['表格表头', '.doc__table th'],
    ['侧栏导航条目', '.navrow__label'],
    ['等宽小字 .eyebrow', '.eyebrow'],
    ['文档问答标题', '.doc__q'],
    ['文档提示条 info', '.doc__note--info'],
    ['文档提示条 warn', '.doc__note--warn'],
    ['文档提示条 ok', '.doc__note--ok'],
    ['行内代码', '.doc code'],
    ['次级按钮文字', '.btn--outline, .btn--ghost'],
    ['主按钮文字', '.btn--primary'],
    ['搜索框占位/文字', '.docsearch .input'],
    ['状态标签 badge--ok', '.badge--ok'],
    ['状态标签 badge--violet', '.badge--violet'],
    ['状态标签 badge--err', '.badge--err'],
    ['控制台文字', '.console__log, .console'],
    ['控制台栏标题', '.console__title'],
    ['控制台输入框里的按钮', '.console__input button'],
    ['控制台清屏按钮', '.console__bar .tab'],
    ['文档面板深色下的正文', '.doc__body'],
    ['地址牌上的等宽小字', '.addr__label, .addr__hint'],
  ];

  const out = [];
  for (const [label, sel] of targets) {
    const node = document.querySelector(sel);
    if (!node) continue;
    const cs = getComputedStyle(node);
    const fgRaw = parse(cs.color);
    if (!fgRaw) continue;
    const bg = bgOf(node);
    const fg = fgRaw.a < 1 ? blend(fgRaw, bg) : fgRaw;
    out.push({
      label,
      sel,
      fg: cs.color,
      bg: 'rgb(' + [bg.r, bg.g, bg.b].join(', ') + ')',
      ratio: Math.round(ratio(fg, bg) * 100) / 100,
      size: cs.fontSize,
      weight: cs.fontWeight,
    });
  }
  return JSON.stringify(out);
})()
`;

const checks = [];
function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

/** 文字按 WCAG：大字（≥18.66px 粗体 或 ≥24px）3:1，其余 4.5:1 */
function threshold(item) {
  const size = parseFloat(item.size) || 16;
  const weight = Number(item.weight) || 400;
  const large = size >= 24 || (size >= 18.66 && weight >= 700);
  return large ? 3 : 4.5;
}

async function main() {
  const chrome = findChrome();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mccontrast-'));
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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1400, deviceScaleFactor: 1, mobile: false });

    const evaluate = async (expression) => {
      const { result } = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      return result?.value;
    };

    const waitReady = async () => {
      for (let i = 0; i < 25; i++) {
        if (await evaluate(`!!document.querySelector('.navrow') && !document.querySelector('.skel')`)) return;
        await sleep(300);
      }
    };

    const report = {};

    /* 对比度检查要覆盖两种页面：文档页元素最全，控制台/地址牌只在实例页出现 */
    const AUDIT_PAGES = [
      { hash: '#/docs', label: '文档页', open: `[...document.querySelectorAll('.doc__head')].slice(0, 12).forEach(h => h.click())` },
      { hash: '#/s/server-yu5z/console', label: '实例 · 控制台', open: null, wait: 2600 },
      { hash: '#/s/server-yu5z/connect', label: '实例 · 联机', open: null, wait: 2600 },
    ];

    for (const theme of ['light', 'dark']) {
      // 先打开文档页设主题（顶栏的分段控件在那儿一定在）
      await cdp.send('Page.navigate', { url: PANEL + '#/docs' });
      await waitReady();
      await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b=>b.textContent.includes('${theme === 'light' ? '浅色' : '深色'}'))?.click()`);
      await sleep(400);

      const applied = await evaluate(`document.documentElement.dataset.theme`);
      record(`${theme}：主题已应用`, applied === theme, `data-theme=${applied}`);

      const rows = [];
      const seen = new Set();
      console.log(`\n  ── ${theme === 'light' ? '浅色' : '深色'}主题对比度 ──`);

      for (const page of AUDIT_PAGES) {
        await cdp.send('Page.navigate', { url: PANEL + page.hash });
        await waitReady();
        await sleep(page.wait ?? 600);
        if (page.open) {
          await evaluate(page.open);
          await sleep(600);
        }

        for (const r of JSON.parse(await evaluate(AUDIT))) {
          if (seen.has(r.label)) continue;
          seen.add(r.label);
          rows.push(r);

          const need = threshold(r);
          const ok = r.ratio >= need;
          console.log(
            `     ${ok ? '✓' : '✗'} ${String(r.ratio).padStart(6)}:1  (需 ${need})  ${r.label.padEnd(22)} [${page.label}]  前景 ${r.fg} / 背景 ${r.bg}`,
          );
          if (!ok) record(`${theme} 对比度：${r.label}`, false, `${r.ratio}:1 < ${need}:1`);
        }
      }
      report[theme] = rows;

      // 深色主题的关键断言：画布真的是暗的，文字真的是亮的
      if (theme === 'dark') {
        await cdp.send('Page.navigate', { url: PANEL + '#/docs' });
        await waitReady();
        await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b=>b.textContent.includes('深色'))?.click()`);
        await sleep(400);
        const s = JSON.parse(
          await evaluate(`
            JSON.stringify({
              body: getComputedStyle(document.body).backgroundColor,
              card: getComputedStyle(document.querySelector('.doc')).backgroundColor,
              ink: getComputedStyle(document.body).color,
            })
          `),
        );
        const nums = (c) => String(c).match(/\d+/g)?.slice(0, 3).map(Number) || [];
        record('深色：页面底色是暗色', nums(s.body).every((n) => n < 40), s.body);
        record('深色：卡片底色是暗色（不是白卡）', nums(s.card).every((n) => n < 60), s.card);
        record('深色：正文文字是亮色', nums(s.ink).every((n) => n > 180), s.ink);
      }
      console.log('');
    }

    // 浅色主题的关键断言：保持原来的近白画布（上一轮末尾停在 dark，这里切回浅色再读）
    await cdp.send('Page.navigate', { url: PANEL + '#/docs' });
    await waitReady();
    await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b=>b.textContent.includes('浅色'))?.click()`);
    await sleep(400);
    const ls = JSON.parse(
      await evaluate(`
        JSON.stringify({
          body: getComputedStyle(document.body).backgroundColor,
          ink: getComputedStyle(document.body).color,
          canvas: getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim(),
        })
      `),
    );
    record('浅色：页面底色仍是近白', ls.canvas.toLowerCase() === '#ffffff', `--canvas=${ls.canvas}`);
    record('浅色：正文仍是墨黑', ls.ink === 'rgb(23, 23, 23)', `color=${ls.ink} / 底色 ${ls.body}`);

    const failed = checks.filter((c) => !c.ok);
    console.log(`\n通过 ${checks.length - failed.length}/${checks.length} 项检查`);
    if (failed.length) {
      console.log('\n未通过：');
      for (const f of failed) console.log(`  ✗ ${f.name}  ${f.detail || ''}`);
      process.exitCode = 1;
    }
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
  console.error('对比度自检失败：', e.message);
  process.exit(1);
});
