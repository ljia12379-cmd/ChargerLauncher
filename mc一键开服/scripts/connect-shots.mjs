/**
 * 给「联机」页拍现状截图（默认态 + 展开隧道态），用于人工过目。
 *
 * 用法：node scripts/connect-shots.mjs [panelUrl] [instanceId] [outDir]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const PANEL = process.argv[2] || 'http://127.0.0.1:25580';
const INST = process.argv[3] || 'server-yu5z';
const OUT = process.argv[4] || 'data/shots/connect';
const PORT = 9353;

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

async function main() {
  const chrome = findChrome();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mcconnshot-'));
  fs.mkdirSync(OUT, { recursive: true });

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
      '--window-size=1500,1100',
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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1100, deviceScaleFactor: 2, mobile: false });

    const evaluate = async (expression) => {
      const { result } = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      return result?.value;
    };

    const waitReady = async (extra = 0) => {
      for (let i = 0; i < 30; i++) {
        if (await evaluate(`!!document.querySelector('.navrow') && !document.querySelector('.skel')`)) break;
        await sleep(300);
      }
      await sleep(extra);
    };

    const shot = async (name) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      const file = path.join(OUT, `${name}.png`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      console.log(`  ${name.padEnd(30)} ${String(Math.round(fs.statSync(file).size / 1024)).padStart(5)} KB`);
    };

    const setTheme = async (label) => {
      await evaluate(`[...document.querySelectorAll('.seg__btn')].find(b=>b.textContent.includes('${label}'))?.click()`);
      await sleep(400);
    };

    for (const [themeLabel, prefix] of [['浅色', 'light'], ['深色', 'dark']]) {
      await cdp.send('Page.navigate', { url: `${PANEL}/#/docs` });
      await waitReady();
      await setTheme(themeLabel);

      // 1. 联机页默认态
      await cdp.send('Page.navigate', { url: `${PANEL}/#/s/${INST}/connect` });
      await waitReady(3800);
      await shot(`${prefix}-connect-default`);

      // 2. 展开隧道（点那一行入口），看服务商选择 + 收敛后的表单
      await evaluate(`
        (() => {
          const b = [...document.querySelectorAll('.page button')].find(x => x.textContent.includes('隧道'));
          b?.click();
          return true;
        })()
      `);
      await sleep(1600);
      await shot(`${prefix}-connect-tunnel`);

      // 3. 切到字段最多的服务商，确认表单仍然收敛
      await evaluate(`
        (() => {
          const card = [...document.querySelectorAll('.card')].find(c => c.textContent.includes('隧道借一台有公网 IP'));
          const row = [...(card?.querySelectorAll('.navrow') || [])].find(r => r.textContent.includes('自建 frps'));
          row?.click();
          return true;
        })()
      `);
      await sleep(700);
      await shot(`${prefix}-connect-tunnel-frps`);

      // 4. 展开折叠的「需要自备 exe」服务商
      await evaluate(`
        (() => {
          const card = [...document.querySelectorAll('.card')].find(c => c.textContent.includes('隧道借一台有公网 IP'));
          const d = [...(card?.querySelectorAll('details') || [])][0];
          if (d) d.open = true;
          return true;
        })()
      `);
      await sleep(600);
      await shot(`${prefix}-connect-tunnel-others`);
    }

    console.log('\n截图目录：' + path.resolve(OUT));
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
  console.error('截图失败：', e.message);
  process.exit(1);
});
