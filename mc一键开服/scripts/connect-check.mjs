/**
 * 联机页改版后的运行时检查。
 *
 * 重点不是"长得对不对"（那由 layout-check 管），而是：
 * 1. 打开联机页**没有 JS 报错** —— 改版删掉了一大段旧实现，最容易在这里翻车；
 * 2. 首屏该出现的出现、该收起的收起 —— 隧道卡片默认不推销、日志默认不出现、
 *    表单只显示选中服务商的字段。
 *
 * 用法：node scripts/connect-check.mjs [panelUrl] [instanceId]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const PANEL = process.argv[2] || 'http://127.0.0.1:25580';
const INST = process.argv[3] || 'server-yu5z';
const PORT = 9351;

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
      setTimeout(() => pending.has(id) && (pending.delete(id), reject(new Error('CDP 超时 ' + method))), 30000);
    });
  return { send, events, close: () => ws.close() };
}

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

async function main() {
  const chrome = findChrome();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mcconn-'));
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
      '--window-size=1600,1100',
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
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false });

    const evaluate = async (expression) => {
      const { result } = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      return result?.value;
    };

    await cdp.send('Page.navigate', { url: `${PANEL}/#/s/${INST}/connect` });

    // 等首屏骨架消失
    for (let i = 0; i < 30; i++) {
      if (await evaluate(`!!document.querySelector('.navrow') && !document.querySelector('.skel')`)) break;
      await sleep(300);
    }
    await sleep(3500); // 等诊断 + 隧道状态两次请求回来

    // ── 1. 没有 JS 报错 ──
    const errors = cdp.events
      .filter((e) => e.method === 'Runtime.exceptionThrown')
      .map((e) => e.params?.exceptionDetails?.exception?.description || e.params?.exceptionDetails?.text);
    const consoleErrs = cdp.events
      .filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error')
      .map((e) => (e.params.args || []).map((a) => a.value || a.description).join(' '));
    const logErrs = cdp.events
      .filter((e) => e.method === 'Log.entryAdded' && e.params?.entry?.level === 'error')
      .map((e) => e.params.entry.text);

    record('联机页无未捕获异常', errors.length === 0, errors.slice(0, 2).join(' | '));
    record('联机页无 console.error', consoleErrs.length === 0, consoleErrs.slice(0, 2).join(' | '));
    // 网络请求失败（比如诊断接口在离线环境）不算页面 bug，只提示
    if (logErrs.length) console.log(`       （浏览器日志有 ${logErrs.length} 条 error，多为网络请求失败，已忽略）`);

    // ── 2. 首屏结构：主操作只留一个，细节收进折叠区 ──
    const snap = JSON.parse(
      await evaluate(`
        JSON.stringify({
          title: document.querySelector('.card__title')?.textContent || '',
          primaryButtons: [...document.querySelectorAll('.page .btn--primary')].map(b => b.textContent.trim()),
          hasAddr: !!document.querySelector('.addr'),
          detailsCount: document.querySelectorAll('.page details').length,
          // 隧道卡片是否默认出现（未选服务商时不该看到一堆表单）
          tunnelCardVisible: !!document.querySelector('.page .card__title') && [...document.querySelectorAll('.card__title')].some(t => t.textContent.includes('隧道')),
          visibleInputs: [...document.querySelectorAll('.page input.input')].filter(i => i.offsetParent !== null).length,
          lanCopyRow: !!document.querySelector('.copyrow__code'),
          logsVisible: !!document.querySelector('.console__log'),
          tabCount: document.querySelectorAll('.tabs .tab').length,
        })
      `),
    );

    record('主卡片标题是「让朋友连进来」', snap.title.includes('让朋友连进来'), snap.title);
    record('标签栏 7 个标签都在', snap.tabCount === 7, `${snap.tabCount} 个`);
    record(
      '首屏主操作唯一（未开启联机时只有「一键开启联机」）',
      snap.primaryButtons.length <= 1,
      snap.primaryButtons.join(' / ') || '无',
    );
    record('默认不显示隧道表单（未判定需要隧道时不铺开）', snap.visibleInputs === 0, `可见输入框 ${snap.visibleInputs} 个`);
    record('首屏不显示原始日志', snap.logsVisible === false);

    // ── 3. 展开「连接详情」后，细节仍然可达 ──
    // 「连接详情」只在确实有问题时才出现。注意：诊断结果是 double-nat / tunnel
    // 这类「走不通」的情况，出现折叠区是**正确**的；要防的是「出现了一个空的折叠块」。
    const detailsInfo = JSON.parse(
      await evaluate(`
        (() => {
          const page = document.querySelector('.page');
          const all = [...page.querySelectorAll('details')];
          // 只看「连接详情」这个可折叠块（还有别的 details 是服务商折叠和说明）
          const detail = all.find(d => /为什么连不上|连接详情/.test(d.querySelector('summary')?.textContent || ''));
          if (!detail) return JSON.stringify({ present: false });
          const summary = detail.querySelector('summary')?.textContent || '';
          const stack = detail.querySelector('.stack');
          const text = (detail.querySelector('.stack')?.textContent || '').trim();
          return JSON.stringify({ present: true, summary: summary.slice(0, 30), innerText: text.length });
        })()
      `),
    );
    const emptyShell = detailsInfo.present && detailsInfo.innerText < 10;
    record('「连接详情」出现时一定有内容（不是空壳）', !emptyShell, detailsInfo.present ? `内容 ${detailsInfo.innerText} 字` : '未出现（当前无问题）');
    await sleep(300);

    // ── 4. 隧道：必须有入口，且字段按服务商收敛 ──
    // 后端 providerList() 故意不下发 needs（那是前端的事），所以只校验
    // 「服务商数量/种类」和「前端表单最多显示几个字段」这两件能证明简化的事。
    const entry = await evaluate(`
      (() => {
        const btns = [...document.querySelectorAll('.page button')];
        const t = btns.find(b => b.textContent.includes('隧道'));
        if (!t) return JSON.stringify({ found: false });
        t.click();
        return JSON.stringify({ found: true, label: t.textContent.trim() });
      })()
    `);
    const entryInfo = JSON.parse(entry);
    record('首屏有进入隧道的入口', entryInfo.found === true, entryInfo.label || '');
    await sleep(1500);

    const tunnelUi = JSON.parse(
      await evaluate(`
        (() => {
          // 侧栏的导航行也用 .navrow，必须限定在隧道那张卡里数
          const card = [...document.querySelectorAll('.card')].find(c => c.textContent.includes('隧道借一台有公网 IP'));
          const scope = card || document;
          const rows = [...scope.querySelectorAll('.navrow')];
          const openDetails = [...scope.querySelectorAll('details')].find(d => d.open);
          return JSON.stringify({
            providerRows: rows.length,
            visibleRows: rows.filter(r => r.offsetParent !== null).length,
            foldedRows: openDetails ? [...openDetails.querySelectorAll('.navrow')].filter(r => r.offsetParent === null).length : 0,
            visibleInputs: [...document.querySelectorAll('.page input.input')].filter(i => i.offsetParent !== null).length,
            primaryLabel: [...document.querySelectorAll('.page .btn--primary')].map(b => b.textContent.trim()),
            hiddenProvidersFolded: !!scope.querySelector('details summary'),
          });
        })()
      `),
    );
    record(
      '隧道只展示 4 个主服务商（其余折叠）',
      tunnelUi.visibleRows === 4,
      `可见 ${tunnelUi.visibleRows} / 共 ${tunnelUi.providerRows}，折叠 ${tunnelUi.foldedRows}`,
    );
    record(
      '选中服务商只显示它自己的字段（playit 只有 1 个）',
      tunnelUi.visibleInputs === 1,
      `${tunnelUi.visibleInputs} 个可见输入框`,
    );
    record('有「连接」动作', tunnelUi.primaryLabel.some((t) => t.includes('连接')), tunnelUi.primaryLabel.join(' / '));
    record('需要自备 exe 的服务商被折叠', tunnelUi.hiddenProvidersFolded === true);

    const providerInfo = await evaluate(`
      fetch('/api/tunnel/providers').then(r => r.json()).then(d => JSON.stringify(d.providers.map(p => ({ id: p.id, name: p.name, needs: p.needs })))).catch(e => JSON.stringify({ error: e.message }))
    `);
    const providers = JSON.parse(providerInfo);
    if (Array.isArray(providers)) {
      record('服务商总数 6 个（4 主 + 2 折叠）', providers.length === 6, providers.map((p) => p.name).join(', '));
      record(
        'playit 只有 1 个字段（最简单的默认项）',
        providers.find((p) => p.id === 'playit')?.needs.length === 1,
        `playit needs=${providers.find((p) => p.id === 'playit')?.needs.join(',')}`,
      );
      const worst = Math.max(...providers.map((p) => p.needs.length));
      record('最多的服务商也只有 4 个字段', worst <= 4, `最多 ${worst} 个`);
    } else {
      record('隧道服务商列表可读取', false, String(providerInfo).slice(0, 120));
    }

    // 换一个字段数不同的服务商，确认表单真的跟着收敛（而不是写死 1 个）
    const switched = await evaluate(`
      (() => {
        const card = [...document.querySelectorAll('.card')].find(c => c.textContent.includes('隧道借一台有公网 IP'));
        const row = [...(card?.querySelectorAll('.navrow') || [])].find(r => r.textContent.includes('自建 frps'));
        if (!row) return JSON.stringify({ found: false });
        row.click();
        return JSON.stringify({ found: true });
      })()
    `);
    if (JSON.parse(switched).found) {
      await sleep(500);
      const after = JSON.parse(
        await evaluate(`
          (() => {
            const card = [...document.querySelectorAll('.card')].find(c => c.textContent.includes('隧道借一台有公网 IP'));
            const rows = [...(card?.querySelectorAll('.navrow') || [])];
            return JSON.stringify({
              visibleRows: rows.filter(r => r.offsetParent !== null).length,
              visibleInputs: [...document.querySelectorAll('.page input.input')].filter(i => i.offsetParent !== null).length,
            });
          })()
        `),
      );
      record('切换到「自建 frps」后表单变成 4 个字段', after.visibleInputs === 4, `${after.visibleInputs} 个可见输入框`);
      record('切换服务商不会让折叠的选项冒出来', after.visibleRows === 4, `${after.visibleRows} 个可见服务商`);
    }

    // ── 5. 其他标签页没被改坏 ──
    for (const [tab, expect] of [
      ['console', '.console'],
      ['properties', '.prop'],
      ['files', '.filerow, .crumbs'],
      ['backups', '.card'],
    ]) {
      await cdp.send('Page.navigate', { url: `${PANEL}/#/s/${INST}/${tab}` });
      for (let i = 0; i < 25; i++) {
        if (await evaluate(`!!document.querySelector('.navrow') && !document.querySelector('.skel')`)) break;
        await sleep(250);
      }
      await sleep(900);
      const ok = await evaluate(`!!document.querySelector('${expect}')`);
      record(`标签「${tab}」仍能正常渲染`, ok === true, ok ? '' : `找不到 ${expect}`);
    }

    const errsAfter = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown');
    record('切换所有标签页后仍无未捕获异常', errsAfter.length === errors.length, `${errsAfter.length} 条`);

    const failed = checks.filter((c) => !c.ok);
    console.log(`\n通过 ${checks.length - failed.length}/${checks.length}`);
    if (failed.length) {
      console.log('失败项：');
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
  console.error('联机页检查失败：', e.message);
  process.exit(1);
});
