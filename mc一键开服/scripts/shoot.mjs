/**
 * 用 Chrome DevTools Protocol 给面板拍截图。
 * Node 24 自带 WebSocket 全局对象，所以不需要任何依赖。
 *
 * 用法：node scripts/shoot.mjs <panelUrl> <outDir> [--full]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const PANEL = process.argv[2] || 'http://127.0.0.1:25580';
const OUT = process.argv[3] || 'data/shots';
const FULL = process.argv.includes('--full');
const PORT = 9333;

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

/** 极简 CDP 客户端 */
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

async function main() {
  const chrome = findChrome();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mcshot-'));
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
      '--force-device-scale-factor=2',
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
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1600,
      height: 1000,
      deviceScaleFactor: 2,
      mobile: false,
    });

    const shotsFile = process.env.SHOTS_FILE || path.join(HERE, 'shots.json');
    const shots = JSON.parse(fs.readFileSync(shotsFile, 'utf8'));
    let lastHash = null;

    for (const shot of shots) {
      const url = PANEL + shot.hash;
      // 同一个 hash 的 Page.navigate 不会触发任何事件，会残留上一个弹窗
      if (shot.hash === lastHash) await cdp.send('Page.reload', { ignoreCache: false });
      else await cdp.send('Page.navigate', { url });
      lastHash = shot.hash;
      await sleep(shot.wait ?? 2600);

      // 等首屏骨架消失，确保渲染完成
      for (let i = 0; i < 20; i++) {
        const { result } = await cdp.send('Runtime.evaluate', {
          expression: `!!document.querySelector('.navrow') && document.querySelectorAll('.skel').length === 0`,
          returnByValue: true,
        });
        if (result.value) break;
        await sleep(400);
      }

      const vw = shot.width ?? 1600;
      const vh = shot.height ?? 1000;
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vw,
        height: vh,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await sleep(400);

      if (shot.script) {
        // 先收掉可能残留的弹层，脚本才能点到页面上真正的按钮
        await cdp.send('Runtime.evaluate', { expression: `document.querySelectorAll('.overlay').forEach(n=>n.remove())` });
        await sleep(200);
        await cdp.send('Runtime.evaluate', { expression: shot.script, awaitPromise: false });
        await sleep(shot.afterScriptWait ?? 1400);
      }

      let clip;
      if (FULL || shot.full) {
        const { result } = await cdp.send('Runtime.evaluate', {
          expression: `JSON.stringify({w: document.documentElement.scrollWidth, h: document.querySelector('.main').scrollHeight})`,
          returnByValue: true,
        });
        const { w, h } = JSON.parse(result.value);
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: Math.min(w, 1600),
          height: Math.min(h + 64, 6000),
          deviceScaleFactor: 2,
          mobile: false,
        });
        await sleep(700);
      }

      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
      const file = path.join(OUT, `${shot.name}.png`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      console.log(`OK  ${shot.name.padEnd(18)} ${Math.round(fs.statSync(file).size / 1024)} KB  ${vw}x${vh}  ${url}`);

      if (FULL || shot.full || shot.height || shot.width) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 2, mobile: false });
      }
    }

    cdp.close();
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
  console.error('截图失败：', err.message);
  process.exit(1);
});
