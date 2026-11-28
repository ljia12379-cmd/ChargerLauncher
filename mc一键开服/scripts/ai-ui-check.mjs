/**
 * AI 助手页面的浏览器实测。
 *
 * 起一个假的 OpenAI 兼容服务，把面板指过去，然后在真实页面里：
 * 发消息 → 看工具轨迹 → 看回答渲染 → 触发危险操作确认 → 批准。
 *
 * 用法：node scripts/ai-ui-check.mjs [panelUrl]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

import * as AI from '../server/ai.js';
import { DATA_DIR } from '../server/paths.js';

const PANEL = process.argv[2] || 'http://127.0.0.1:25580';
const OUT = 'data/shots/ai';
const PORT = 9355;
const AI_FILE = path.join(DATA_DIR, 'ai.json');
const configBackup = fs.existsSync(AI_FILE) ? fs.readFileSync(AI_FILE, 'utf8') : null;

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const findChrome = () => {
  for (const p of CHROME_CANDIDATES) if (fs.existsSync(p)) return p;
  throw new Error('找不到 Chrome / Edge');
};

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

/* ── 假模型 ── */
let script = [];
function fakeModelServer() {
  return http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      const step = script.shift() || { role: 'assistant', content: '好的。' };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: step, finish_reason: step.tool_calls ? 'tool_calls' : 'stop' }],
          usage: { total_tokens: 42 },
        }),
      );
    });
  });
}

const toolCall = (id, name, args) => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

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
  const events = [];
  ws.addEventListener('message', (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (m.method) events.push(m);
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
      setTimeout(() => pending.has(id) && (pending.delete(id), reject(new Error('CDP 超时 ' + method))), 40000);
    });
  return { send, events, close: () => ws.close() };
}

let chrome = null;
let modelServer = null;

async function main() {
  modelServer = fakeModelServer();
  await new Promise((r) => modelServer.listen(0, '127.0.0.1', r));
  const modelBase = `http://127.0.0.1:${modelServer.address().port}/v1`;

  // 面板里存成已配置（真实 key 由 finally 还原）
  AI.saveConfig({ provider: 'custom', baseUrl: modelBase, model: 'fake-model', apiKey: 'sk-ui-test-abcdefghijkl', confirmDangerous: true });

  fs.mkdirSync(OUT, { recursive: true });
  chrome = spawn(
    findChrome(),
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'mcai-'))}`,
      '--window-size=1500,1050',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );

  await waitForDevtools();
  const target = await (
    await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })
  ).json();
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1050, deviceScaleFactor: 2, mobile: false });

  const evaluate = async (expression) => {
    const { result } = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return result?.value;
  };
  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`  shot ${name.padEnd(26)} ${String(Math.round(fs.statSync(file).size / 1024)).padStart(5)} KB`);
  };
  const waitReady = async (extra = 0) => {
    for (let i = 0; i < 30; i++) {
      if (await evaluate(`!!document.querySelector('.navrow') && !document.querySelector('.skel')`)) break;
      await sleep(300);
    }
    await sleep(extra);
  };

  /* ── 1. 侧栏有入口 ── */
  await cdp.send('Page.navigate', { url: `${PANEL}/#/ai` });
  await waitReady(1500);

  const navHas = await evaluate(`[...document.querySelectorAll('.navrow__label')].some(n => n.textContent.includes('AI 助手'))`);
  record('侧栏有 AI 助手入口', navHas === true);
  record('AI 页路由可直达', (await evaluate(`location.hash`)) === '#/ai');

  const welcome = await evaluate(`!!document.querySelector('.chat__welcome')`);
  record('已配置时直接显示欢迎态', welcome === true);
  await shot('welcome');

  /* ── 2. 发消息 → 工具轨迹 + 回答 ── */
  script = [
    toolCall('t1', 'get_overview', {}),
    { role: 'assistant', content: '你这台电脑上有 **2 台**服务器：\n\n- 生存服 · 主世界（运行中）\n- 朋友联机（已停止）\n\n需要我帮你哪一台？' },
  ];

  await evaluate(`
    (() => {
      const ta = document.querySelector('.chat__input');
      ta.value = '我现在有几台服务器？';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      [...document.querySelectorAll('.chat__composer button')].find(b => b.textContent.includes('发送')).click();
      return true;
    })()
  `);
  await sleep(2500);

  const afterMsg = JSON.parse(
    await evaluate(`
      JSON.stringify({
        rows: document.querySelectorAll('.chat__row').length,
        userBubble: document.querySelector('.chat__bubble--user')?.textContent || '',
        steps: document.querySelectorAll('.chat__step').length,
        stepName: document.querySelector('.chat__step-name')?.textContent || '',
        stepPreview: document.querySelector('.chat__step-preview')?.textContent || '',
        bullets: document.querySelectorAll('.chat__bubble--assistant li').length,
        bold: document.querySelectorAll('.chat__bubble--assistant b').length,
        copyBtn: !!document.querySelector('.chat__act'),
      })
    `),
  );
  record('用户消息渲染成气泡', afterMsg.userBubble.includes('几台服务器'), afterMsg.userBubble);
  record('展示了工具调用轨迹', afterMsg.steps >= 1, `${afterMsg.steps} 步 · ${afterMsg.stepName}`);
  record('工具轨迹带了结果摘要', afterMsg.stepPreview.includes('台服务器') || afterMsg.stepPreview.length > 0, afterMsg.stepPreview);
  record('Markdown 列表渲染成 <li>', afterMsg.bullets >= 2, `${afterMsg.bullets} 条`);
  record('Markdown 加粗渲染成 <b>', afterMsg.bold >= 1, `${afterMsg.bold} 处`);
  record('回答带复制按钮', afterMsg.copyBtn === true);

  await shot('reply-with-tools');

  /* ── 3. 展开工具详情 ── */
  await evaluate(`document.querySelector('.chat__step-head')?.click()`);
  await sleep(400);
  const pre = await evaluate(`document.querySelector('.chat__step-pre')?.textContent || ''`);
  record('点开能看到调用参数与结果', pre.includes('参数') && pre.includes('结果'), pre.slice(0, 60).replace(/\n/g, ' '));

  /* ── 4. 危险操作确认卡 ── */
  script = [toolCall('t2', 'delete_server', { instanceId: 'server-yu2z', reason: '测试' })];
  await evaluate(`
    (() => {
      const ta = document.querySelector('.chat__input');
      ta.value = '把测试服删了';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      [...document.querySelectorAll('.chat__composer button')].find(b => b.textContent.includes('发送')).click();
      return true;
    })()
  `);
  await sleep(2200);

  const approval = JSON.parse(
    await evaluate(`
      JSON.stringify({
        shown: !!document.querySelector('.chat__approval'),
        head: document.querySelector('.chat__approval-head')?.textContent.trim() || '',
        msg: document.querySelector('.chat__approval-msg')?.textContent.trim() || '',
        buttons: [...document.querySelectorAll('.chat__approval button')].map(b => b.textContent.trim()),
        deleted: false,
      })
    `),
  );
  record('危险操作弹出确认卡', approval.shown === true);
  record('确认卡说明了要做什么', approval.msg.includes('删除'), approval.msg.slice(0, 50));
  record('确认卡有「允许执行」和「取消」', approval.buttons.includes('允许执行') && approval.buttons.includes('取消'), approval.buttons.join(' / '));
  await shot('approval');

  /* ── 5. 点允许 → 继续执行 ── */
  script = [{ role: 'assistant', content: '好的，已经处理完了。' }];
  await evaluate(`[...document.querySelectorAll('.chat__approval button')].find(b => b.textContent.includes('允许执行'))?.click()`);
  await sleep(2500);

  const afterApprove = JSON.parse(
    await evaluate(`
      JSON.stringify({
        approvalGone: !document.querySelector('.chat__approval'),
        steps: document.querySelectorAll('.chat__step').length,
        lastReply: [...document.querySelectorAll('.chat__bubble--assistant')].pop()?.textContent || '',
      })
    `),
  );
  record('批准后确认卡消失', afterApprove.approvalGone === true);
  record('批准后继续拿到回答', afterApprove.lastReply.includes('处理完了'), afterApprove.lastReply.slice(0, 40));
  await shot('after-approve');

  /* ── 6. 再触发一次确认卡，测「取消」── */
  await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b => b.textContent.includes('浅色'))?.click()`);
  await sleep(400);
  script = [toolCall('t3', 'stop_server_force', { instanceId: 'server-yu2z', reason: '测试取消' })];
  await evaluate(`
    (() => {
      const ta = document.querySelector('.chat__input');
      ta.value = '强制结束它';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      [...document.querySelectorAll('.chat__composer button')].find(b => b.textContent.includes('发送')).click();
      return true;
    })()
  `);
  await sleep(2200);
  const hasCard = await evaluate(`!!document.querySelector('.chat__approval')`);
  await evaluate(`[...document.querySelectorAll('.chat__approval button')].find(b => b.textContent.includes('取消'))?.click()`);
  await sleep(600);
  const cancelled = JSON.parse(
    await evaluate(`
      JSON.stringify({
        cardGone: !document.querySelector('.chat__approval'),
        saidSkip: [...document.querySelectorAll('.chat__bubble--user')].pop()?.textContent || '',
      })
    `),
  );
  record('取消后确认卡消失', hasCard === true && cancelled.cardGone === true, `出现过=${hasCard}`);
  record('取消后有明确反馈', cancelled.saidSkip.includes('跳过'), cancelled.saidSkip);

  /* ── 7. 深色主题下的可读性 ── */
  await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b => b.textContent.includes('深色'))?.click()`);
  await sleep(500);
  await shot('dark-chat');

  const darkColors = JSON.parse(
    await evaluate(`
      (() => {
        const user = document.querySelector('.chat__bubble--user');
        const ai = document.querySelector('.chat__bubble--assistant');
        const steps = document.querySelector('.chat__step-name');
        return JSON.stringify({
          theme: document.documentElement.dataset.theme,
          userBg: user ? getComputedStyle(user).backgroundColor : null,
          userFg: user ? getComputedStyle(user).color : null,
          aiBg: ai ? getComputedStyle(ai).backgroundColor : null,
          aiFg: ai ? getComputedStyle(ai).color : null,
          stepFg: steps ? getComputedStyle(steps).color : null,
        });
      })()
    `),
  );
  record('深色下主题生效', darkColors.theme === 'dark', darkColors.theme);

  const nums = (c) => (String(c).match(/\d+/g) || []).slice(0, 3).map(Number);
  const isDark = (c) => nums(c).length === 3 && nums(c).every((n) => n < 70);
  // 正文用 --body（#a6a6a6，深色卡片上约 8:1），不是纯白，所以门槛按"明显偏亮"来判
  const isLight = (c) => nums(c).length >= 3 && nums(c).every((n) => n > 140);
  record('深色下 AI 气泡是暗面', isDark(darkColors.aiBg), darkColors.aiBg);
  record('深色下 AI 气泡文字足够亮', isLight(darkColors.aiFg), darkColors.aiFg);
  record('深色下用户气泡仍可辨（反色）', isLight(darkColors.userBg), darkColors.userBg);

  /* ── 7. 未捕获异常检查 ── */
  const exceptions = cdp.events
    .filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params?.exceptionDetails?.exception?.description || e.params?.exceptionDetails?.text);
  record('AI 页没有未捕获异常', exceptions.length === 0, exceptions.slice(0, 2).join(' | '));

  const consoleErrs = cdp.events
    .filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error')
    .map((e) => (e.params.args || []).map((a) => a.value || a.description).join(' '))
    .filter((t) => !t.includes('Failed to fetch'));
  record('AI 页没有 console.error', consoleErrs.length === 0, consoleErrs.slice(0, 2).join(' | '));

  cdp.close();
}

try {
  await main();
} finally {
  chrome?.kill();
  modelServer?.close();
  await sleep(300);
  if (configBackup !== null) fs.writeFileSync(AI_FILE, configBackup, 'utf8');
  else if (fs.existsSync(AI_FILE)) fs.rmSync(AI_FILE);

  const failed = checks.filter((c) => !c.ok);
  console.log(`\n通过 ${checks.length - failed.length}/${checks.length}`);
  if (failed.length) {
    console.log('失败项：');
    for (const f of failed) console.log(`  ✗ ${f.name}  ${f.detail || ''}`);
    process.exitCode = 1;
  }
}
