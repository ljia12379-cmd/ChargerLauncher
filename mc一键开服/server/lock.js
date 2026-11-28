/**
 * 单实例锁。
 *
 * 用户双击两次「启动.bat」是很常见的事。没有锁的时候会起来两个面板进程，
 * 各持一份内存状态、共用同一个 data/ 目录 —— 于是 A 面板启动了服务器，
 * B 面板却显示「已停止」，而且两边都能操作同一个实例，非常混乱。
 *
 * 这里的策略：第二个实例不启动服务，直接把浏览器指向已经在跑的那个。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, VERSION } from './paths.js';

const LOCK_FILE = path.join(DATA_DIR, 'panel.lock');

function readLock() {
  try {
    const raw = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
    if (!raw || typeof raw.pid !== 'number' || !raw.port) return null;
    return raw;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM = 进程存在但不属于我们，也算活着
    return err.code === 'EPERM';
  }
}

async function healthOk(port, timeoutMs = 1200) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: ctrl.signal });
    if (!res.ok) return false;
    const j = await res.json();
    return j && j.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 检查是否已经有面板在跑。
 *
 * 两道保险：
 *  1. panel.lock —— 正常退出会清理，异常退出会留下过期文件（用 PID + 健康检查双重确认）
 *  2. 端口扫描 —— 覆盖「锁文件不存在」的情况，比如旧版本面板正在运行、
 *     或者用户手动删了 data 目录。否则用户双击第二次仍会开出第二个面板。
 */
export async function findRunningPanel({ scanFrom = 25580, scanTo = 25595, scanTimeoutMs = 800 } = {}) {
  const lock = readLock();
  if (lock && pidAlive(lock.pid) && (await healthOk(lock.port))) return { ...lock, source: 'lock' };

  // 没有有效锁 —— 并行探一遍默认端口段，看有没有活着的面板
  const ports = [];
  for (let p = scanFrom; p <= scanTo; p++) ports.push(p);

  const hits = await Promise.all(
    ports.map(async (port) => {
      const info = await healthProbe(port, scanTimeoutMs);
      return info ? { ...info, port, source: 'scan' } : null;
    }),
  );

  const alive = hits.filter(Boolean).sort((a, b) => a.port - b.port);
  if (!alive.length) return null;
  // 挑一个不是我们自己占用的
  return alive.find((h) => h.pid !== process.pid) || null;
}

/** 探一个端口上是不是我们的面板，是的话连 PID 一起拿回来。 */
async function healthProbe(port, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: ctrl.signal });
    if (!res.ok) return null;
    const j = await res.json();
    if (!j || j.ok !== true) return null;
    return {
      pid: 0,
      url: `http://127.0.0.1:${port}`,
      version: j.version,
      startedAt: null,
      port,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function writeLock(port) {
  const payload = {
    pid: process.pid,
    port,
    url: `http://127.0.0.1:${port}`,
    version: VERSION,
    startedAt: new Date().toISOString(),
  };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(LOCK_FILE, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

/** 只有锁确实是我们自己写的才删，避免误删别人的。 */
export function releaseLock() {
  const lock = readLock();
  if (lock && lock.pid !== process.pid) return;
  try {
    fs.rmSync(LOCK_FILE, { force: true });
  } catch {
    /* ignore */
  }
}

export function lockFilePath() {
  return LOCK_FILE;
}
