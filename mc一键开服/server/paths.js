import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const VERSION = '1.0.0';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const WEB_DIR = path.join(ROOT, 'web');
export const DATA_DIR = path.join(ROOT, 'data');
export const SERVERS_DIR = path.join(DATA_DIR, 'servers');
export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const REGISTRY_FILE = path.join(DATA_DIR, 'registry.json');

for (const dir of [DATA_DIR, SERVERS_DIR, CACHE_DIR, BACKUP_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

/** Absolute, traversal-safe path of a server instance folder. */
export function serverDir(id) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(String(id || ''))) {
    throw new Error('非法的实例 ID');
  }
  return path.join(SERVERS_DIR, id);
}

/** Resolve `rel` inside `base`, refusing to escape it. */
export function safeJoin(base, rel = '.') {
  const target = path.resolve(base, String(rel).replace(/^[/\\]+/, ''));
  const rootWithSep = path.resolve(base) + path.sep;
  if (target !== path.resolve(base) && !target.startsWith(rootWithSep)) {
    throw new Error('路径越界');
  }
  return target;
}

export const totalMemMb = Math.floor(os.totalmem() / 1024 / 1024);
