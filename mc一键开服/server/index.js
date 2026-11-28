import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { WEB_DIR, ROOT, VERSION, DATA_DIR } from './paths.js';
import { handleApi } from './api.js';
import { listInstances } from './store.js';
import { stopInstance, statusOf, refreshExternalStatuses, startStatusWatcher } from './instance.js';
import { findRunningPanel, writeLock, releaseLock } from './lock.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json; charset=utf-8',
};

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';

  const target = path.join(WEB_DIR, rel);
  const rootWithSep = path.resolve(WEB_DIR) + path.sep;
  if (!path.resolve(target).startsWith(rootWithSep)) {
    res.writeHead(403).end('403');
    return;
  }

  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      // SPA fallback so deep links keep working
      const fallback = path.join(WEB_DIR, 'index.html');
      if (fs.existsSync(fallback)) {
        const html = fs.readFileSync(fallback);
        res.writeHead(200, { 'content-type': MIME['.html'], 'content-length': html.length, 'cache-control': 'no-cache' });
        res.end(html);
      } else {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404 前端资源缺失');
      }
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': stat.size,
      'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
    });
    fs.createReadStream(target).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);

  res.setHeader('x-content-type-options', 'nosniff');

  if (url.pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, url);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message || String(err) }));
      }
    }
    return;
  }

  serveStatic(req, res, url);
});

function pickPort(start) {
  return new Promise((resolve) => {
    const tryPort = (p) => {
      const probe = http.createServer();
      probe.once('error', () => tryPort(p + 1));
      probe.once('listening', () => probe.close(() => resolve(p)));
      probe.listen(p, '127.0.0.1');
    };
    tryPort(start);
  });
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    /* user can open it manually */
  }
}

const BANNER = (url) => `
  ███╗   ███╗ ██████╗   一键开服
  ████╗ ████║██╔════╝   MC One-Click Server Panel  v${VERSION}
  ██╔████╔██║██║
  ██║╚██╔╝██║██║        ▸ 面板地址   ${url}
  ██║ ╚═╝ ██║╚██████╗   ▸ 数据目录   ${DATA_DIR}
  ╚═╝     ╚═╝ ╚═════╝   ▸ 停止面板   Ctrl + C

`;

async function main() {
  // ── 单实例：已经在跑就直接把浏览器指过去，不再起第二个 ──
  const existing = await findRunningPanel();
  if (existing && process.env.FORCE_NEW !== '1') {
    const where = existing.startedAt ? `（启动于 ${new Date(existing.startedAt).toLocaleString('zh-CN')}）` : '';
    process.stdout.write(`
  面板已经在运行了
  ▸ 地址   ${existing.url}
  ${existing.pid ? `▸ 进程   PID ${existing.pid} ${where}` : ''}

  已经帮你把浏览器切到那个窗口，这个进程就直接退出。
  想强制再开一个（比如调试多面板场景）： set FORCE_NEW=1 && node server\\index.js

`);
    if (process.env.NO_OPEN !== '1') openBrowser(existing.url);
    setTimeout(() => process.exit(0), process.env.NO_OPEN === '1' ? 0 : 800);
    return;
  }

  const preferred = Number(process.env.PORT || process.argv[2] || 25580);
  const port = await pickPort(preferred);
  const url = `http://127.0.0.1:${port}`;

  server.listen(port, '127.0.0.1', () => {
    writeLock(port);
    process.stdout.write(BANNER(url));
    if (process.env.NO_OPEN !== '1') setTimeout(() => openBrowser(url), 600);
    // 面板重启后，把「上次崩溃留下的孤儿服务器」状态对齐
    refreshExternalStatuses().catch(() => {});
    startStatusWatcher();
  });

  server.on('error', (err) => {
    console.error('面板启动失败：', err.message);
    process.exit(1);
  });
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n正在关闭面板…');

  const running = listInstances().filter((i) => ['running', 'starting', 'stopping'].includes(statusOf(i.id)));
  if (running.length) {
    console.log(`正在优雅关闭 ${running.length} 个运行中的服务器…`);
    await Promise.allSettled(running.map((i) => stopInstance(i.id, { timeoutMs: 20000 }).catch(() => {})));
  }
  releaseLock();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', releaseLock);

main();
