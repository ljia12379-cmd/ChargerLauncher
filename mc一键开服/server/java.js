import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const WIN_CANDIDATE_GLOBS = [
  'C:\\Program Files\\Java',
  'C:\\Program Files\\Eclipse Adoptium',
  'C:\\Program Files\\Microsoft\\jdk',
  'C:\\Program Files\\Zulu',
  'C:\\Program Files\\BellSoft',
  'C:\\Program Files\\Amazon Corretto',
  'C:\\Program Files\\GraalVM',
  'C:\\Program Files (x86)\\Java',
  'C:\\Program Files\\Common Files\\Oracle\\Java',
];

/** Run `<java> -version` and parse the major version, or null when unusable. */
export async function probeJava(exe) {
  try {
    const { stderr, stdout } = await run(exe, ['-version'], { timeout: 15000, windowsHide: true });
    const text = `${stderr || ''}${stdout || ''}`;
    const m = /version "(\d+)(?:\.(\d+))?/.exec(text);
    if (!m) return null;
    const raw = m[1];
    const major = raw === '1' ? Number(m[2]) : Number(raw);
    const vendor = /(Temurin|Adoptium)/i.test(text)
      ? 'Eclipse Temurin'
      : /Microsoft/i.test(text)
        ? 'Microsoft'
        : /Zulu/i.test(text)
          ? 'Azul Zulu'
          : /Corretto/i.test(text)
            ? 'Amazon Corretto'
            : /GraalVM/i.test(text)
              ? 'GraalVM'
              : /Oracle/i.test(text)
                ? 'Oracle'
                : /OpenJDK/i.test(text)
                  ? 'OpenJDK'
                  : 'Java';
    const bits = /64-Bit|amd64|x86_64/i.test(text) ? 64 : 32;
    return { path: exe, major, vendor, bits, version: (m[0] || '').replace('version ', '').replace(/"/g, '') };
  } catch {
    return null;
  }
}

function scanDirs(root, out, depth = 0) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(root, e.name);
    const exe = path.join(full, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (fs.existsSync(exe)) out.push(exe);
    if (e.isDirectory() && depth < 3) scanDirs(full, out, depth + 1);
  }
}

/** Discover every JVM installed on this machine, newest major first. */
export async function findJavas() {
  const seen = new Set();
  const candidates = [];

  const push = (p) => {
    if (!p) return;
    const norm = path.resolve(p);
    if (seen.has(norm)) return;
    seen.add(norm);
    if (fs.existsSync(norm)) candidates.push(norm);
  };

  if (process.env.JAVA_HOME) {
    push(path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'));
  }
  push(path.join(process.cwd(), 'data', 'jre', 'bin', process.platform === 'win32' ? 'java.exe' : 'java'));

  const which = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await run(which, ['java'], { timeout: 8000, windowsHide: true });
    for (const line of stdout.split(/\r?\n/)) if (line.trim()) push(line.trim());
  } catch {
    /* java not on PATH */
  }

  if (process.platform === 'win32') {
    for (const dir of WIN_CANDIDATE_GLOBS) scanDirs(dir, candidates);
  } else {
    scanDirs('/usr/lib/jvm', candidates);
    scanDirs('/Library/Java/JavaVirtualMachines', candidates);
  }

  const probed = (await Promise.all(candidates.map(probeJava))).filter(Boolean);

  // 面板自己下载的 JRE 也一并算进来（老版本 Minecraft 需要 Java 8，很多人机器上没有）
  try {
    const { installedJres } = await import('./jre.js');
    for (const j of installedJres()) {
      if (probed.some((p) => path.resolve(p.path) === path.resolve(j.path))) continue;
      const p = await probeJava(j.path);
      if (p) {
        p.managed = true;
        probed.push(p);
      }
    }
  } catch {
    /* 没下过就没有 */
  }

  probed.sort((a, b) => b.major - a.major);
  return probed;
}

/**
 * 某个版本 + 某种服务端需要的 Java 版本。
 *
 * 返回的是一个**区间**而不是单个数字，因为有两个方向的坑：
 *  - 新版核心要求「至少」某个版本（Java 21 跑 Paper 1.21 没问题）
 *  - 老版 Forge 要求「恰好」Java 8：拿 Java 21 去跑 1.16.5 的 Forge 会直接
 *    抛 IllegalAccessError（cpw.mods.modlauncher 访问不了 sun.security 内部类），
 *    所以这里必须给出上限，不能只用「>= 就行」。
 *
 * @returns {{ min:number, max:number|null, label:string, note:string }}
 */
export function requiredJava(mcVersion, type = 'paper') {
  const v = String(mcVersion || '');

  // Minecraft 从 2025 年起改用年份版本号（25.x / 26.x），这些一律要 Java 21
  if (/^2[5-9]\.|^[3-9]\d\./.test(v)) {
    return { min: 21, max: null, label: '21+', note: '新版需要 Java 21 或更高' };
  }

  const num = Number((v.match(/^1\.(\d+)/) || [])[1]);
  const minor = Number.isFinite(num) ? num : 21;

  if (type === 'forge') {
    // Forge 的 Java 要求跟原版并不同步：1.16.5 及以前的 Forge 固定在 Java 8 上
    if (minor >= 21) return { min: 21, max: null, label: '21+', note: 'Forge 1.21 起需要 Java 21' };
    if (minor >= 18) return { min: 17, max: null, label: '17+', note: 'Forge 1.18–1.20 需要 Java 17' };
    if (minor === 17) return { min: 16, max: null, label: '16+', note: 'Forge 1.17 需要 Java 16（用 17 也行）' };
    return { min: 8, max: 8, label: '8', note: 'Forge 1.16.5 及更早必须用 Java 8，新版 Java 会直接报错' };
  }

  if (type === 'neoforge') {
    if (minor >= 21) return { min: 21, max: null, label: '21+', note: 'NeoForge 1.21 起需要 Java 21' };
    return { min: 17, max: null, label: '17+', note: 'NeoForge 需要 Java 17' };
  }

  if (minor >= 21) return { min: 21, max: null, label: '21+', note: '需要 Java 21' };
  if (minor >= 18) return { min: 17, max: null, label: '17+', note: '需要 Java 17' };
  if (minor === 17) return { min: 16, max: null, label: '16+', note: '需要 Java 16（用 17 也行）' };
  // 1.16.5 是分水岭：原版还能跑 Java 8，Paper 要 11；再往上 Java 17 会跑不起来
  if (minor === 16) return { min: 8, max: 11, label: '8 或 11', note: '1.16.5 只能用 Java 8 或 11' };
  return { min: 8, max: 8, label: '8', note: '这个版本必须用 Java 8' };
}

/** 从已安装的 JVM 里挑一个满足要求的；优先用区间上限内的最高版本。 */
export function selectJava(javas, req) {
  const list = [...(javas || [])].sort((a, b) => b.major - a.major);
  return list.find((j) => j.major >= req.min && (req.max === null || j.major <= req.max)) || null;
}
