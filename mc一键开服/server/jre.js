/**
 * 按需下载 JRE（Eclipse Temurin）。
 *
 * 为什么需要这个：老版本 Minecraft 对 Java 版本有硬性要求 ——
 * Forge / Paper 1.12.2 和 1.16.5 必须跑在 Java 8 上，拿 Java 21 去启动会直接
 * 抛 IllegalAccessError。而大部分人机器上只装了新版 Java，于是「老版本模组服」
 * 就成了一个开不起来的选项。
 *
 * 下载源刻意选了国内高校镜像：Adoptium 官方会 302 到 GitHub Release，
 * 实测国内只有 ~120 KB/s（38MB 要下五分钟），而南京大学镜像能到 7 MB/s。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { DATA_DIR } from './paths.js';
import { download } from './download.js';

const execFileAsync = promisify(execFile);
const UA = 'mc-oneclick-server/1.0';

const JRE_ROOT = path.join(DATA_DIR, 'jre');

/** 国内镜像优先：返回「能列目录、能下载」的基地址。 */
const MIRRORS = [
  { name: '南京大学镜像', base: (m) => `https://mirror.nju.edu.cn/adoptium/${m}/jre/x64/windows/` },
  { name: '清华 TUNA', base: (m) => `https://mirrors.tuna.tsinghua.edu.cn/Adoptium/${m}/jre/x64/windows/` },
  { name: '中科大 USTC', base: (m) => `https://mirrors.ustc.edu.cn/adoptium/${m}/jre/x64/windows/` },
  { name: 'Adoptium 官方', api: (m) => `https://api.adoptium.net/v3/binary/latest/${m}/ga/windows/x64/jre/hotspot/normal/eclipse` },
];

function findJavaExe(root) {
  if (!fs.existsSync(root)) return null;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name.toLowerCase() === 'java.exe') return full;
    }
  }
  return null;
}

/** 列出镜像目录，找出当前那一版 zip 的文件名（版本号会变，不能写死）。 */
async function listMirrorZip(baseUrl, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl, { headers: { 'user-agent': UA }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const zips = [...html.matchAll(/href="([^"]+\.zip)"/g)].map((m) => m[1]).filter((f) => /jre/i.test(f));
    if (!zips.length) throw new Error('目录里没有 JRE 的 zip');
    // 版本号通常递增，取字典序最大的（8u504b01 > 8u492）
    zips.sort();
    return new URL(zips[zips.length - 1], baseUrl).toString();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 确保某个大版本的 JRE 就绪，返回 java.exe 的绝对路径。
 * @param {number} major 8 / 11 / 17 / 21 …
 */
export async function ensureJre(major, { onProgress } = {}) {
  const root = path.join(JRE_ROOT, `jre${major}`);
  const existing = findJavaExe(root);
  if (existing) return existing;

  fs.mkdirSync(root, { recursive: true });
  const zipPath = path.join(root, `temurin-${major}.zip`);

  let lastErr = null;
  for (const mirror of MIRRORS) {
    try {
      let url;
      let label;
      if (mirror.api) {
        url = mirror.api(major);
        label = `Java ${major} JRE（官方源，国内较慢）`;
      } else {
        onProgress?.(`正在 ${mirror.name} 上查找 Java ${major}…`);
        url = await listMirrorZip(mirror.base(major));
        label = `Java ${major} JRE`;
      }

      onProgress?.(`正在从 ${mirror.name} 下载 ${label}…`);
      await download(url, zipPath, { label, channel: 'jre', timeoutMs: 60000 });

      onProgress?.('正在解压…');
      // Windows 10+ 自带 bsdtar，可以直接解 zip
      await execFileAsync('tar', ['-xf', zipPath, '-C', root], { windowsHide: true, maxBuffer: 1 << 26 });
      fs.rmSync(zipPath, { force: true });

      const exe = findJavaExe(root);
      if (!exe) throw new Error('解压后没有找到 java.exe');
      onProgress?.(`Java ${major} 就绪`);
      return exe;
    } catch (err) {
      lastErr = err;
      try {
        fs.rmSync(zipPath, { force: true });
      } catch {
        /* ignore */
      }
      // 这个源不行，清掉半成品换下一个
      onProgress?.(`${mirror.name} 失败（${err.message}），换下一个源…`);
    }
  }

  fs.rmSync(root, { recursive: true, force: true });
  throw new Error(`没法自动获取 Java ${major}：${lastErr?.message || '所有下载源都失败了'}`);
}

/** 已经下载过哪些 JRE。 */
export function installedJres() {
  const out = [];
  try {
    for (const name of fs.readdirSync(JRE_ROOT)) {
      const m = /^jre(\d+)$/.exec(name);
      if (!m) continue;
      const exe = findJavaExe(path.join(JRE_ROOT, name));
      if (exe) out.push({ major: Number(m[1]), path: exe, source: 'panel' });
    }
  } catch {
    /* 目录还不存在 */
  }
  return out.sort((a, b) => a.major - b.major);
}

export function jreRoot() {
  return JRE_ROOT;
}
