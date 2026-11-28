import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { serverDir, safeJoin, BACKUP_DIR } from './paths.js';
import { emit, logLine } from './bus.js';
import { download } from './download.js';
import { getInstance, upsertInstance, getSettings, listInstances } from './store.js';
import { findJavas, requiredJava, selectJava, probeJava } from './java.js';
import { ensureJre } from './jre.js';
import { readProperties, writeProperties } from './properties.js';
import { resolveDownload, isCached, cachePathFor } from './sources.js';

const execFileAsync = promisify(execFile);
const MAX_LOG_LINES = 3000;

/** In-memory state for every instance that has been touched this session. */
const runtime = new Map();

function rt(id) {
  if (!runtime.has(id)) {
    runtime.set(id, {
      child: null,
      status: 'stopped',
      logs: [],
      players: new Set(),
      startedAt: null,
      exitCode: null,
      lastError: null,
      logStream: null,
      externalPid: null,
    });
  }
  return runtime.get(id);
}

export function statusOf(id) {
  return rt(id).status;
}

function pushLog(id, line, stream = 'stdout') {
  const state = rt(id);
  state.logs.push({ line, stream, at: Date.now() });
  if (state.logs.length > MAX_LOG_LINES) state.logs.splice(0, state.logs.length - MAX_LOG_LINES);
  logLine(id, line, stream);

  const plain = stripAnsi(line);
  let m;
  if ((m = /Done \(([\d.]+)s\)!/.exec(plain))) {
    state.status = 'running';
    state.readyIn = Number(m[1]);
    emit('instance', { id, status: 'running' });
  } else if ((m = /:\s*([A-Za-z0-9_]{1,16})\s+joined the game/.exec(plain))) {
    state.players.add(m[1]);
    emit('players', { id, players: [...state.players] });
  } else if ((m = /:\s*([A-Za-z0-9_]{1,16})\s+left the game/.exec(plain))) {
    state.players.delete(m[1]);
    emit('players', { id, players: [...state.players] });
  } else if (/You need to agree to the EULA/i.test(plain)) {
    state.status = 'error';
    state.lastError = '需要同意 EULA';
    emit('instance', { id, status: 'error', error: state.lastError });
  } else if (/(FAILED TO BIND TO PORT|Perhaps a server is already running)/i.test(plain)) {
    state.lastError = '端口被占用';
  }
}

function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;]*m/g, '');
}

export function getLogs(id, limit = 500) {
  const state = rt(id);
  return state.logs.slice(-limit);
}

export function publicInstance(rec) {
  const state = rt(rec.id);
  return {
    ...rec,
    status: state.status,
    players: [...state.players],
    startedAt: state.startedAt,
    uptimeMs: state.startedAt ? Date.now() - state.startedAt : 0,
    lastError: state.lastError,
    exitCode: state.exitCode,
    online: state.players.size,
    externalPid: state.externalPid || null,
    managed: Boolean(state.child),
  };
}

export function listPublic() {
  return listInstances().map(publicInstance);
}

/* ───────────── 状态与现实核对（防止「面板说停了其实还在跑」）───────────── */

const portCache = new Map(); // port → { pid, name, at }
const PORT_TTL = 2500;

/** 谁在监听这个端口？返回 { pid, name } 或 null。 */
export async function portOwner(port) {
  const cached = portCache.get(port);
  if (cached && Date.now() - cached.at < PORT_TTL) return cached.pid ? cached : null;

  let entry = { pid: null, name: '', at: Date.now() };
  try {
    const { stdout } = await execFileAsync('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true, maxBuffer: 1 << 24 });
    const line = stdout
      .split(/\r?\n/)
      .find((l) => new RegExp(`^\\s*TCP\\s+\\S*[:.]${port}\\s+\\S+\\s+LISTENING\\s+\\d+`, 'i').test(l));
    const pid = line ? line.trim().split(/\s+/).pop() : null;
    if (pid && pid !== '0') {
      entry.pid = Number(pid);
      try {
        const { stdout: t } = await execFileAsync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true });
        entry.name = (t.split(',')[0] || '').replace(/"/g, '').trim();
      } catch {
        entry.name = 'unknown';
      }
    }
  } catch {
    /* netstat 不可用就当作没占用 */
  }

  portCache.set(port, entry);
  return entry.pid ? entry : null;
}

/** 缓存失效，下一次调用重新查。 */
export function invalidatePortCache(port) {
  if (port === undefined) portCache.clear();
  else portCache.delete(port);
}

/** 进程是否还活着。 */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * 把内存状态和操作系统实际情况对齐。
 * 面板崩溃 / 被强杀后，java 进程会变成孤儿 —— 这时端口在监听，
 * 但内存里的状态是 stopped，用户会看到「明明在跑却显示已停止」。
 */
export async function refreshExternalStatuses() {
  const recs = listInstances();
  for (const rec of recs) {
    const state = rt(rec.id);
    if (state.child) continue; // 自己管的进程，状态本来就准

    const owner = await portOwner(rec.port);
    const isMinecraft = owner && /^java(w)?\.exe$/i.test(owner.name);

    if (isMinecraft && state.status !== 'external') {
      state.status = 'external';
      state.externalPid = owner.pid;
      state.lastError = null;
      emit('instance', { id: rec.id, status: 'external', externalPid: owner.pid });
    } else if (!owner && state.status === 'external') {
      // 孤儿进程退出了，或者用户自己关掉了
      state.status = 'stopped';
      state.externalPid = null;
      emit('instance', { id: rec.id, status: 'stopped' });
    } else if (owner && state.status === 'external' && owner.pid !== state.externalPid) {
      state.externalPid = owner.pid;
      emit('instance', { id: rec.id, status: 'external', externalPid: owner.pid });
    }
  }
}

/** 结束一个不由本面板启动的进程（孤儿服务器）。 */
export function killExternal(id) {
  const state = rt(id);
  if (!state.externalPid) throw new Error('没有检测到外部进程');
  killTree(state.externalPid);
  state.status = 'stopped';
  state.externalPid = null;
  emit('instance', { id, status: 'stopped' });
  return true;
}

/* ─────────────────────────── creation ─────────────────────────── */

const EULA_TEXT = `#By changing the setting below to TRUE you are indicating your agreement to our EULA (https://aka.ms/MinecraftEULA).
eula=true
`;

export const DEFAULT_PROPERTIES = {
  'server-port': '25565',
  'server-ip': '',
  motd: 'A Minecraft Server',
  'max-players': '20',
  'online-mode': 'true',
  'white-list': 'false',
  'enforce-whitelist': 'false',
  gamemode: 'survival',
  difficulty: 'easy',
  hardcore: 'false',
  pvp: 'true',
  'allow-flight': 'false',
  'allow-nether': 'true',
  'spawn-monsters': 'true',
  'spawn-animals': 'true',
  'spawn-npcs': 'true',
  'generate-structures': 'true',
  'level-name': 'world',
  'level-seed': '',
  'level-type': 'minecraft:normal',
  'view-distance': '10',
  'simulation-distance': '10',
  'spawn-protection': '16',
  'enable-command-block': 'false',
  'network-compression-threshold': '256',
  'max-tick-time': '60000',
  'enable-rcon': 'false',
  'rcon.port': '25575',
  'rcon.password': '',
  'enable-query': 'false',
  'query.port': '25565',
  'enable-status': 'true',
  'hide-online-players': 'false',
  'op-permission-level': '4',
  'player-idle-timeout': '0',
  'function-permission-level': '2',
  'sync-chunk-writes': 'true',
  'entity-broadcast-range-percentage': '100',
};

function slugId(name) {
  const base = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${base || 'server'}-${suffix}`;
}

export async function createInstance(input) {
  const {
    name,
    type = 'paper',
    version,
    build,
    port = 25565,
    memoryMb,
    acceptEula = true,
    minMemoryMb,
    javaPath,
  } = input;

  if (!name || !String(name).trim()) throw new Error('请填写服务器名称');
  if (!version) throw new Error('请选择游戏版本');

  const id = slugId(name);
  const dir = serverDir(id);
  fs.mkdirSync(dir, { recursive: true });

  emit('task', { phase: 'resolve', message: `正在解析 ${type} ${version} 下载地址…`, id });

  let resolved;
  try {
    resolved = await resolveDownload({ type, version, build });
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  const jarName = resolved.installer ? resolved.fileName : 'server.jar';
  const target = path.join(dir, jarName);

  if (isCached(resolved.fileName)) {
    emit('task', { phase: 'cache', message: `命中本地缓存 ${resolved.fileName}，直接复制`, id });
    fs.copyFileSync(cachePathFor(resolved.fileName), target);
  } else {
    emit('task', { phase: 'download', message: `正在下载 ${resolved.note}…`, id });
    await download(resolved.url, cachePathFor(resolved.fileName), {
      label: resolved.fileName,
      sha256: resolved.sha256,
      md5: resolved.md5,
      channel: id,
    });
    fs.copyFileSync(cachePathFor(resolved.fileName), target);
  }

  const size = fs.statSync(target).size;
  if (size < 1024) throw new Error('下载的核心文件异常小，可能下载失败');

  if (acceptEula) fs.writeFileSync(path.join(dir, 'eula.txt'), EULA_TEXT, 'latin1');

  const mem = Number(memoryMb) || Math.max(1024, Math.min(4096, Math.floor(os.totalmem() / 1024 / 1024 / 4)));
  const minMem = Number(minMemoryMb) || Math.min(1024, mem);

  const props = { ...DEFAULT_PROPERTIES, 'server-port': String(port), motd: `${name} · MC 一键开服` };
  if (type === 'velocity' || type === 'waterfall') {
    delete props['server-port'];
    delete props['level-name'];
    props['server-port'] = String(port);
    props.bind = '0.0.0.0:' + port;
    props.motd = `${name} · 代理`;
  }
  writeProperties(path.join(dir, 'server.properties'), props);

  // 目录：Mod 加载器用 mods/，插件平台用 plugins/，代理用 plugins/
  const isModLoader = type === 'fabric' || type === 'forge' || type === 'neoforge';
  for (const sub of ['plugins', 'mods', 'config']) {
    if (isModLoader && sub === 'plugins') continue;
    if (!isModLoader && sub === 'mods') continue;
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }

  // ── Forge / NeoForge：跑一次安装器 ──
  // 它们不是「一个能直接跑的 jar」，安装器会把原版服务端、Forge 库和启动参数
  // 都铺到实例目录里，之后用 @libraries/.../win_args.txt 启动。
  let launch = null;
  if (resolved.installer) {
    launch = await installModLoader({
      id,
      dir,
      installerJar: jarName,
      type,
      version,
      loader: resolved.loader,
      javaPath,
    });
  }

  const record = {
    id,
    name: String(name).trim(),
    type,
    version,
    build: resolved.loader || (build ? String(build) : null),
    loaderVersion: resolved.loader || null,
    jar: jarName,
    jarNote: resolved.note,
    launch,
    installer: Boolean(resolved.installer),
    port: Number(port),
    memoryMb: mem,
    minMemoryMb: minMem,
    jvmFlags: resolved.jvmFlags || [],
    javaPath: '',
    createdAt: Date.now(),
    playtimeMs: 0,
  };

  upsertInstance(record);
  emit('instances', {});
  return publicInstance(record);
}

/* ─────────────── Forge / NeoForge 安装 ─────────────── */

/** 安装完之后入口在哪？新版是 args 文件，1.16 及更早是 universal jar。 */
export function detectModLoaderLaunch(dir, type, version, loader) {
  if (!loader) return null;

  const candidates =
    type === 'forge'
      ? [
          { rel: `libraries/net/minecraftforge/forge/${version}-${loader}/win_args.txt`, kind: 'args' },
          { rel: `libraries/net/minecraftforge/forge/${version}-${loader}/unix_args.txt`, kind: 'args' },
        ]
      : [
          { rel: `libraries/net/neoforged/neoforge/${loader}/win_args.txt`, kind: 'args' },
          { rel: `libraries/net/neoforged/neoforge/${loader}/unix_args.txt`, kind: 'args' },
        ];

  for (const c of candidates) {
    if (fs.existsSync(path.join(dir, c.rel))) return { mode: 'args', argsFile: c.rel };
  }

  // 老版本（1.16.5 及以前）会留下一个可以直接 -jar 的 universal jar
  try {
    const univ = fs
      .readdirSync(dir)
      .filter((f) => /\.jar$/i.test(f) && !/installer/i.test(f) && /^(forge|neoforge)-/i.test(f));
    if (univ.length) return { mode: 'jar', jar: univ[0] };
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * 跑安装器。装完产物全在实例目录里，不需要联网之外的东西。
 * 安装器输出很长（几百行下载日志），统一接进面板控制台和进度。
 */
async function installModLoader({ id, dir, installerJar, type, version, loader, javaPath }) {
  const label = type === 'forge' ? 'Forge' : 'NeoForge';

  // 安装器同样有 Java 版本要求，而且老版本 Forge 是硬性绑在 Java 8 上的
  // （用 Java 21 跑 1.16.5 的安装器会直接抛 IllegalAccessError）。
  // 这里复用启动时的同一套逻辑，需要就自动下一个。
  const { java, mismatch } = await resolveJava(
    { type, version, javaPath },
    {
      onProgress: (msg) => {
        pushLog(id, `[面板] ${msg}`, 'system');
        emit('task', { phase: 'jre', message: msg, id });
      },
    },
  );
  if (!java) throw new Error(`安装 ${label} 需要 Java ${requiredJava(version, type).label}。${mismatch}`);

  emit('task', { phase: 'install', message: `正在安装 ${label} ${loader}（会下载原版服务端和依赖库，通常 1–3 分钟）…`, id });
  pushLog(id, `[面板] 运行 ${label} 安装器：${path.basename(installerJar)} --installServer`, 'system');
  pushLog(id, `[面板] 使用 Java：${java.path}（Java ${java.major ?? '?'}）`, 'system');

  const started = Date.now();
  const result = await new Promise((resolve) => {
    const child = spawn(java.path, ['-jar', installerJar, '--installServer'], {
      cwd: dir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let lastProgress = 0;
    const handle = (buf) => {
      const text = buf.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const l = stripAnsi(line).trim();
        if (!l) continue;
        // 安装器输出很啰嗦，只把有信息量的行送进控制台
        if (/^(Downloading|Extracting|Patching|Considering|Processing|Building|Installing)\b/i.test(l)) {
          const now = Date.now();
          if (now - lastProgress > 900) {
            lastProgress = now;
            emit('task', { phase: 'install', message: l.slice(0, 120), id });
            pushLog(id, `[安装] ${l.slice(0, 200)}`, 'system');
          }
        } else if (/error|exception|failed/i.test(l)) {
          pushLog(id, `[安装] ${l.slice(0, 250)}`, 'stderr');
        }
      }
    };

    child.stdout.on('data', handle);
    child.stderr.on('data', handle);
    child.on('error', (err) => resolve({ code: -1, error: err.message }));
    child.on('exit', (code) => resolve({ code }));
  });

  const secs = ((Date.now() - started) / 1000).toFixed(0);

  if (result.code !== 0) {
    pushLog(id, `[面板] ${label} 安装器退出码 ${result.code}`, 'stderr');
    throw new Error(
      `${label} 安装器没有成功（退出码 ${result.code}，耗时 ${secs}s）。` +
        '常见原因：下载依赖时网络中断、磁盘空间不足、或 Java 版本不匹配。可以删掉这个实例重试。',
    );
  }

  const launch = detectModLoaderLaunch(dir, type, version, loader);
  if (!launch) {
    throw new Error(`${label} 安装器跑完了，但没找到启动入口（既没有 win_args.txt 也没有 universal jar）。`);
  }

  // 安装器和它的日志留着没用，清掉省空间
  try {
    fs.rmSync(path.join(dir, `${installerJar}.log`), { force: true });
    fs.rmSync(path.join(dir, 'installer.log'), { force: true });
    fs.rmSync(path.join(dir, installerJar), { force: true });
  } catch {
    /* 删不掉也不影响运行 */
  }

  pushLog(id, `[面板] ${label} 安装完成，用时 ${secs}s，启动方式：${launch.mode === 'args' ? '参数文件' : 'universal jar'}`, 'system');
  emit('task', { phase: 'install-done', message: `${label} 安装完成（${secs}s）`, id });

  return launch;
}

/* ─────────────────────────── lifecycle ─────────────────────────── */

function buildJvmArgs(rec, props) {
  const flags = [];
  flags.push(`-Xms${rec.minMemoryMb || 1024}M`, `-Xmx${rec.memoryMb || 2048}M`);
  flags.push('-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8');
  flags.push('-Djava.awt.headless=true');
  if (Array.isArray(rec.jvmFlags) && rec.jvmFlags.length) flags.push(...rec.jvmFlags);
  else flags.push('-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200');
  if (/paper|purpur/i.test(rec.type)) flags.push('-DPaper.IgnoreJavaVersion=true');
  return flags;
}

/**
 * 挑一个满足要求的 Java；没有就按需自动下一个。
 *
 * 安装器（Forge/NeoForge）和启动走的是同一套要求，所以两边都调这个，
 * 否则会出现「启动时补了 Java 8、建服时却因为没 Java 8 直接失败」这种分裂。
 */
async function resolveJava({ type, version, javaPath }, { onProgress } = {}) {
  const settings = getSettings();
  const wanted = requiredJava(version, type);
  const javas = await findJavas();

  const explicit = javaPath || settings.javaPath;
  if (explicit) {
    const hit = javas.find((j) => path.resolve(j.path) === path.resolve(explicit));
    if (hit) return { java: hit, wanted };
    return { java: { path: explicit, major: null, vendor: '自定义', version: '?' }, wanted };
  }

  const ok = selectJava(javas, wanted);
  if (ok) return { java: ok, wanted };

  // 没有合适的 Java。最常见的是「只有 Java 21，却要跑需要 Java 8 的老版本」——
  // 与其甩一句「请自行安装」，不如直接从国内镜像补一个（38MB，实测十秒左右）。
  if (settings.autoJre !== false) {
    const target = wanted.max ?? wanted.min;
    try {
      const exe = await ensureJre(target, { onProgress });
      const probed = (await probeJava(exe)) || { path: exe, major: target, vendor: 'Eclipse Temurin' };
      probed.managed = true;
      return { java: probed, wanted, downloaded: true };
    } catch (err) {
      return {
        java: null,
        wanted,
        mismatch: `本机${javas.length ? `只有 Java ${javas.map((j) => j.major).join('、')}` : '没有检测到 Java'}，自动下载 Java ${target} 也失败了（${err.message}）。`,
      };
    }
  }

  const have = javas.map((j) => j.major).join('、');
  return {
    java: null,
    wanted,
    mismatch: javas.length
      ? `本机装的 Java 是 ${have}，但这个版本要求 Java ${wanted.label}。`
      : '本机没有检测到任何 Java。',
  };
}

export async function startInstance(id) {
  const rec = getInstance(id);
  if (!rec) throw new Error('实例不存在');
  const state = rt(id);
  if (state.child) throw new Error('服务器已在运行');

  // 状态核对：面板上次是崩溃退出的，java 可能变成孤儿还在跑
  await refreshExternalStatuses();
  if (state.status === 'external') {
    const err = new Error(
      `${rec.name} 已经有一个服务器进程在运行（PID ${state.externalPid}），但它不是本次面板启动的。` +
        '请先在面板里「结束进程」，或者直接连上它继续玩。',
    );
    err.status = 409;
    throw err;
  }

  const dir = serverDir(id);

  // Forge / NeoForge 装完之后安装器本体就被删掉了，核心文件不是单个 jar ——
  // 所以这里只对「单体 jar」这种类型做检查，Mod 加载器改成检查启动入口。
  if (!rec.launch?.mode) {
    const jar = path.join(dir, rec.jar);
    if (!fs.existsSync(jar)) throw new Error(`缺少核心文件 ${rec.jar}，请重新下载`);
  }

  // 端口先探一遍：别的程序占着端口会让服务器在控制台里报 FAILED TO BIND TO PORT，
  // 不如在这里直接说清楚是谁占用。
  invalidatePortCache(rec.port);
  const busy = await portOwner(rec.port);
  if (busy) {
    const err = new Error(
      `端口 ${rec.port} 已被占用（${busy.name} PID ${busy.pid}）。请关掉那个程序，或到「实例设置」换一个端口。`,
    );
    err.status = 409;
    throw err;
  }

  const { java, wanted, mismatch, downloaded } = await resolveJava(
    { type: rec.type, version: rec.version, javaPath: rec.javaPath },
    {
      onProgress: (msg) => {
        pushLog(id, `[面板] ${msg}`, 'system');
        emit('task', { phase: 'jre', message: msg, id });
      },
    },
  );
  if (downloaded) {
    pushLog(id, `[面板] 已自动装好 ${java.vendor} Java ${java.major}，位置：${java.path}`, 'system');
  }
  if (!java) {
    const err = new Error(
      `${mismatch} ${wanted.note}。` +
        (wanted.max !== null
          ? `请安装 Java ${wanted.label}（推荐 Eclipse Temurin ${wanted.label}），然后在「实例设置」里选中它。`
          : '请安装对应版本的 JDK（推荐 Eclipse Temurin），面板会自动挑最合适的那个。'),
    );
    err.status = 409;
    err.javaRequired = { min: wanted.min, max: wanted.max, label: wanted.label };
    throw err;
  }

  if (getSettings().autoEula !== false) {
    const eula = path.join(dir, 'eula.txt');
    if (!fs.existsSync(eula) || !/eula\s*=\s*true/i.test(fs.readFileSync(eula, 'latin1'))) {
      fs.writeFileSync(eula, EULA_TEXT, 'latin1');
    }
  }

  const props = readProperties(path.join(dir, 'server.properties'));
  const jvmArgs = buildJvmArgs(rec, props);

  // Forge / NeoForge 装完之后不是一个能 -jar 的单体 jar：
  // 要么用安装器生成的参数文件（@libraries/.../win_args.txt），
  // 要么用老版本留下的 universal jar。参数文件里的路径是相对路径，
  // 所以 cwd 必须是实例目录（下面 spawn 已经这么做了）。
  let args;
  if (rec.launch?.mode === 'args') {
    const argsFile = path.join(dir, rec.launch.argsFile);
    if (!fs.existsSync(argsFile)) {
      throw new Error(`缺少启动参数文件 ${rec.launch.argsFile}，实例可能被移动过或安装不完整。请重新创建实例。`);
    }
    args = [...jvmArgs, `@${rec.launch.argsFile.replace(/\\/g, '/')}`, 'nogui'];
  } else if (rec.launch?.mode === 'jar') {
    if (!fs.existsSync(path.join(dir, rec.launch.jar))) {
      throw new Error(`缺少 ${rec.launch.jar}，实例可能被移动过或安装不完整。`);
    }
    args = [...jvmArgs, '-jar', rec.launch.jar, 'nogui'];
  } else {
    args = [...jvmArgs, '-jar', rec.jar, 'nogui'];
  }

  emit('task', { phase: 'start', message: `使用 ${java.vendor} ${java.version || java.major} 启动…`, id });
  pushLog(id, `[面板] 启动命令：${java.path} ${args.join(' ')}`, 'system');

  const child = spawn(java.path, args, {
    cwd: dir,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, LANG: 'en_US.UTF-8' },
  });

  state.child = child;
  state.status = 'starting';
  state.startedAt = Date.now();
  state.exitCode = null;
  state.lastError = null;
  state.players.clear();
  emit('instance', { id, status: 'starting' });

  const pump = (stream, name) => {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buf += chunk;
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() ?? '';
      for (const line of parts) if (line.length) pushLog(id, line, name);
    });
    stream.on('end', () => {
      if (buf.trim()) pushLog(id, buf, name);
    });
  };
  pump(child.stdout, 'stdout');
  pump(child.stderr, 'stderr');

  child.on('error', (err) => {
    state.status = 'error';
    state.lastError = err.message;
    pushLog(id, `[面板] 启动失败：${err.message}`, 'stderr');
    emit('instance', { id, status: 'error', error: err.message });
  });

  child.on('exit', (code, signal) => {
    state.child = null;
    state.exitCode = code;
    if (state.status !== 'error') state.status = 'stopped';
    if (state.startedAt) {
      const elapsed = Date.now() - state.startedAt;
      const prev = getInstance(id);
      if (prev) upsertInstance({ ...prev, playtimeMs: (prev.playtimeMs || 0) + elapsed });
    }
    state.startedAt = null;
    pushLog(id, `[面板] 进程已退出（code=${code}${signal ? `, signal=${signal}` : ''}）`, 'system');
    emit('instance', { id, status: state.status, exitCode: code });
  });

  return { pid: child.pid, java: java.path, args };
}

export function sendCommand(id, command) {
  const state = rt(id);
  if (!state.child?.stdin?.writable) throw new Error('服务器未在运行');
  state.child.stdin.write(String(command).replace(/[\r\n]+/g, '') + '\n');
  pushLog(id, `> ${command}`, 'input');
  return true;
}

export async function stopInstance(id, { force = false, timeoutMs = 45000 } = {}) {
  const state = rt(id);
  if (!state.child) throw new Error('服务器未在运行');
  const child = state.child;

  if (force) {
    pushLog(id, '[面板] 强制结束进程', 'system');
    killTree(child.pid);
    return true;
  }

  state.status = 'stopping';
  emit('instance', { id, status: 'stopping' });
  try {
    child.stdin.write('stop\n');
  } catch {
    killTree(child.pid);
    return true;
  }

  const exited = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });

  if (!exited) {
    pushLog(id, `[面板] 等待 ${timeoutMs / 1000}s 未退出，强制结束`, 'system');
    killTree(child.pid);
  }
  return true;
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch {
      /* ignore */
    }
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

export function deleteInstance(id, { removeFiles = false } = {}) {
  const state = rt(id);
  if (state.child) throw new Error('请先停止服务器再删除');
  const dir = serverDir(id);
  if (removeFiles && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  runtime.delete(id);
  return true;
}

/* ─────────────────────────── files & backups ─────────────────────────── */

const TEXT_EXT = new Set(['.txt', '.properties', '.json', '.yml', '.yaml', '.toml', '.conf', '.cfg', '.log', '.md', '.sh', '.bat']);

export function listDir(id, rel = '.') {
  const dir = safeJoin(serverDir(id), rel);
  if (!fs.existsSync(dir)) return { path: rel, entries: [] };
  const entries = fs.readdirSync(dir, { withFileTypes: true }).map((e) => {
    const full = path.join(dir, e.name);
    let size = 0;
    let mtime = 0;
    try {
      const st = fs.statSync(full);
      size = st.isDirectory() ? 0 : st.size;
      mtime = st.mtimeMs;
    } catch {
      /* ignore */
    }
    return {
      name: e.name,
      dir: e.isDirectory(),
      size,
      mtime,
      editable: !e.isDirectory() && TEXT_EXT.has(path.extname(e.name).toLowerCase()),
    };
  });
  entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'zh'));
  return { path: rel, entries };
}

export function readTextFile(id, rel, maxBytes = 512 * 1024) {
  const full = safeJoin(serverDir(id), rel);
  const st = fs.statSync(full);
  if (st.isDirectory()) throw new Error('这是一个文件夹');
  if (st.size > maxBytes) throw new Error('文件过大，不支持在线编辑');
  return { path: rel, content: fs.readFileSync(full, 'utf8') };
}

export function writeTextFile(id, rel, content) {
  const full = safeJoin(serverDir(id), rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, String(content), 'utf8');
  return true;
}

export async function makeBackup(id, note = '') {
  const rec = getInstance(id);
  if (!rec) throw new Error('实例不存在');
  const dir = serverDir(id);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = path.join(BACKUP_DIR, `${rec.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}-${stamp}.zip`);

  const skip = new Set(['logs', 'cache', '.git']);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbak-'));
  const stage = path.join(tmp, 'stage');
  copyDirFiltered(dir, stage, skip);

  await execFileAsync('tar', ['-a', '-c', '-f', out, '-C', stage, '.'], { windowsHide: true, maxBuffer: 1 << 26 });
  fs.rmSync(tmp, { recursive: true, force: true });

  const size = fs.statSync(out).size;
  const meta = { file: path.basename(out), size, at: Date.now(), note };
  const prev = getInstance(id);
  const backups = [meta, ...(prev.backups || [])].slice(0, 20);
  upsertInstance({ ...prev, backups });
  return meta;
}

function copyDirFiltered(src, dest, skip) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip.has(e.name)) continue;
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDirFiltered(s, d, skip);
    else {
      try {
        fs.copyFileSync(s, d);
      } catch {
        /* locked file (e.g. session.lock) */
      }
    }
  }
}

export function listBackups(id) {
  const rec = getInstance(id);
  return (rec?.backups || []).map((b) => ({ ...b, exists: fs.existsSync(path.join(BACKUP_DIR, b.file)) }));
}

export function deleteBackup(id, file) {
  const rec = getInstance(id);
  if (!rec) throw new Error('实例不存在');
  const full = path.join(BACKUP_DIR, path.basename(file));
  if (fs.existsSync(full)) fs.rmSync(full, { force: true });
  upsertInstance({ ...rec, backups: (rec.backups || []).filter((b) => b.file !== path.basename(file)) });
  return true;
}

export function backupPath(file) {
  return path.join(BACKUP_DIR, path.basename(file));
}

/* ─────────────────────────── port helper ─────────────────────────── */

export async function portInUse(port) {
  return Boolean(await portOwner(port));
}

/** 后台巡检：每 4 秒把内存状态和实际监听端口对齐一次。 */
export function startStatusWatcher(intervalMs = 4000) {
  const timer = setInterval(() => {
    refreshExternalStatuses().catch(() => {});
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
