import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { emit } from './bus.js';

const UA = 'mc-oneclick-server/1.0 (+local launcher)';

/**
 * Stream a URL to disk, reporting progress on the event bus.
 * Writes to `<dest>.part` first so a failed download never leaves a broken jar.
 */
export async function download(url, dest, { label = path.basename(dest), sha256, md5, channel = 'download', timeoutMs = 120000 } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';

  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(), timeoutMs);
  };

  let res;
  try {
    res = await fetch(url, { headers: { 'user-agent': UA }, signal: ctrl.signal });
  } catch (err) {
    clearTimeout(timer);
    throw new Error(err.name === 'AbortError' ? `连接超时（${timeoutMs / 1000}s）` : `连接失败：${err.message}`);
  }
  if (!res.ok || !res.body) {
    clearTimeout(timer);
    throw new Error(`下载失败 ${res.status} ${res.statusText}`);
  }

  const total = Number(res.headers.get('content-length') || 0);
  let got = 0;
  let lastTick = 0;

  const hash256 = sha256 ? crypto.createHash('sha256') : null;
  const hashMd5 = md5 ? crypto.createHash('md5') : null;

  const out = fs.createWriteStream(part);
  try {
    for await (const chunk of res.body) {
      resetTimer(); // 只要还有数据在流动就不算超时
      got += chunk.length;
      if (hash256) hash256.update(chunk);
      if (hashMd5) hashMd5.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      const now = Date.now();
      if (now - lastTick > 120) {
        lastTick = now;
        emit('progress', { channel, label, got, total, percent: total ? Math.round((got / total) * 100) : 0 });
      }
    }
  } catch (err) {
    await new Promise((r) => out.end(r));
    fs.rmSync(part, { force: true });
    throw new Error(err.name === 'AbortError' ? '下载停滞超时' : `下载中断：${err.message}`);
  } finally {
    clearTimeout(timer);
    await new Promise((r) => out.end(r));
  }

  if (sha256) {
    const actual = hash256.digest('hex');
    if (actual.toLowerCase() !== String(sha256).toLowerCase()) {
      fs.rmSync(part, { force: true });
      throw new Error(`SHA-256 校验失败（期望 ${sha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…）`);
    }
  }
  if (md5) {
    const actual = hashMd5.digest('hex');
    if (actual.toLowerCase() !== String(md5).toLowerCase()) {
      fs.rmSync(part, { force: true });
      throw new Error(`MD5 校验失败`);
    }
  }

  fs.renameSync(part, dest);
  emit('progress', { channel, label, got, total: total || got, percent: 100, done: true });
  return dest;
}

export function fileSize(p) {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}
