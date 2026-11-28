/**
 * 预下载隧道客户端到 data/tunnel/，让用户点「启动隧道」时不用等。
 *
 * 背景：GitHub Release 在国内经常被限速到几十 KB/s 甚至直接卡死，
 * 所以这里按「实测能跑通的镜像优先」的顺序逐个试，并打印实时速度。
 *
 * 用法：node scripts/prefetch-tunnel.mjs [frp|playit]
 */
import fs from 'node:fs';
import path from 'node:path';
import { download } from '../server/download.js';

const DIR = path.join(process.cwd(), 'data', 'tunnel');
fs.mkdirSync(DIR, { recursive: true });

const FRP_URL = 'https://github.com/fatedier/frp/releases/download/v0.71.0/frp_0.71.0_windows_amd64.zip';
const PLAYIT_URL = 'https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/playit-windows-x86_64.exe';

// 顺序按国内可达性排：直连放最后，实测它会卡在 0 字节
const MIRRORS = [
  (u) => `https://gh-proxy.com/${u}`,
  (u) => `https://ghfast.top/${u}`,
  (u) => `https://ghproxy.net/${u}`,
  (u) => `https://github.moeyy.xyz/${u}`,
  (u) => `https://hub.gitmirror.com/${u}`,
  (u) => u,
];

const which = process.argv[2] || 'frp';
const url = which === 'playit' ? PLAYIT_URL : FRP_URL;
const dest = path.join(DIR, path.basename(url));

if (fs.existsSync(dest) && fs.statSync(dest).size > 100 * 1024) {
  console.log('已存在，跳过：', path.basename(dest), (fs.statSync(dest).size / 1048576).toFixed(1) + ' MB');
  process.exit(0);
}

let lastErr = null;
for (const mk of MIRRORS) {
  const u = mk(url);
  let host = u;
  try {
    host = new URL(u).host;
  } catch {
    /* 用原串 */
  }
  process.stdout.write(`尝试 ${host} … `);
  const t0 = Date.now();
  try {
    await download(u, dest, {
      label: path.basename(url),
      channel: 'prefetch',
      timeoutMs: 45000, // 45 秒内没有数据流动就放弃这个镜像
    });
    const secs = Math.max(1, (Date.now() - t0) / 1000);
    const mb = fs.statSync(dest).size / 1048576;
    console.log(`OK  ${mb.toFixed(1)} MB / ${secs.toFixed(0)}s = ${((mb * 1024) / secs).toFixed(0)} KB/s`);
    process.exit(0);
  } catch (err) {
    console.log(`失败：${err.message}`);
    lastErr = err;
    try {
      fs.rmSync(dest + '.part', { force: true });
    } catch {
      /* ignore */
    }
  }
}
console.error('全部镜像都失败：', lastErr?.message);
process.exit(1);
