import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bus } from './bus.js';
import {
  SERVER_TYPES, listVersions, listBuilds, listLoaderBuilds, resolveDownload, FALLBACK_VERSIONS,
} from './sources.js';
import { findJavas, requiredJava } from './java.js';
import { totalMemMb, BACKUP_DIR, serverDir, VERSION } from './paths.js';
import { getSettings, saveSettings, getInstance, upsertInstance, removeInstance } from './store.js';
import { PROPERTY_SCHEMA, readProperties, writeProperties } from './properties.js';
import * as I from './instance.js';
import * as M from './modrinth.js';
import * as C from './connectivity.js';
import * as T from './tunnel.js';
import * as AI from './ai.js';

/* ───────────────────────── helpers ───────────────────────── */

function json(res, data, status = 200) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function fail(message, status = 500) {
  return Object.assign(new Error(message), { status });
}

async function body(req, limit = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw fail('请求体过大', 413);
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw fail('请求体不是合法 JSON', 400);
  }
}

function requireInstance(id) {
  const rec = getInstance(id);
  if (!rec) throw fail('实例不存在', 404);
  return rec;
}

/** Enrich a public instance record with values read back from server.properties. */
function withProps(inst) {
  try {
    const values = readProperties(path.join(serverDir(inst.id), 'server.properties'));
    return {
      ...inst,
      maxPlayers: Number(values['max-players']) || 20,
      motd: values.motd || '',
      gamemode: values.gamemode || 'survival',
      difficulty: values.difficulty || 'easy',
      onlineMode: values['online-mode'] !== 'false',
    };
  } catch {
    return inst;
  }
}

/* ───────────────────────── routes ───────────────────────── */

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

route('GET', /^\/api\/health$/, async () => ({ ok: true, version: VERSION }));

route('GET', /^\/api\/system$/, async () => {
  const javas = await findJavas();
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    hostname: os.hostname(),
    cpus: os.cpus().length,
    totalMemMb,
    freeMemMb: Math.floor(os.freemem() / 1024 / 1024),
    javas,
    recommendedJava: javas.some((j) => j.major >= 21) ? 21 : javas[0]?.major || null,
    settings: getSettings(),
  };
});

route('GET', /^\/api\/settings$/, async () => getSettings());
route('PUT', /^\/api\/settings$/, async (_m, req) => saveSettings(await body(req)));

route('GET', /^\/api\/types$/, async () => ({ types: SERVER_TYPES }));

route('GET', /^\/api\/versions$/, async (_m, _req, url) => {
  const type = url.searchParams.get('type') || 'paper';
  try {
    return { type, versions: await listVersions(type), fallback: false };
  } catch (err) {
    // Forge / NeoForge 的版本列表来自各自的 Maven，跟原版清单没有交集，
    // 拿原版版本号兜底只会得到一堆选不了的值 —— 不如如实报错。
    if (type === 'forge' || type === 'neoforge') {
      const name = type === 'forge' ? 'Forge' : 'NeoForge';
      return {
        type,
        versions: [],
        fallback: false,
        error:
          `${name} 的官方仓库在当前网络下访问不了（连接被重置）。` +
          (type === 'neoforge'
            ? '国内直连 NeoForge Maven 基本都会被拦，需要代理才能用。建议改用 Forge。'
            : '换个时间或换个网络再试。'),
      };
    }
    return { type, versions: FALLBACK_VERSIONS, fallback: true, error: err.message };
  }
});

route('GET', /^\/api\/builds$/, async (_m, _req, url) => {
  const type = url.searchParams.get('type') || 'paper';
  const version = url.searchParams.get('version');
  if (!version) throw fail('缺少 version 参数', 400);
  const builds = type === 'fabric' ? await listLoaderBuilds(version) : await listBuilds(type, version);
  return { type, version, builds, java: requiredJava(version, type) };
});

route('GET', /^\/api\/resolve$/, async (_m, _req, url) =>
  resolveDownload({
    type: url.searchParams.get('type'),
    version: url.searchParams.get('version'),
    build: url.searchParams.get('build') || undefined,
  }));

/* ── instances ── */

route('GET', /^\/api\/instances$/, async () => {
  await I.refreshExternalStatuses();
  return { instances: I.listPublic().map(withProps) };
});

route('POST', /^\/api\/instances$/, async (_m, req) => {
  const payload = await body(req);
  if (payload.port) {
    const busy = await I.portInUse(payload.port);
    if (busy && !payload.force) throw fail(`端口 ${payload.port} 已被占用，请换一个端口`, 409);
  }
  return { instance: withProps(await I.createInstance(payload)) };
});

route('GET', /^\/api\/instances\/([^/]+)$/, async (m) =>
  ({ instance: withProps(I.publicInstance(requireInstance(m[1]))) }));

route('PATCH', /^\/api\/instances\/([^/]+)$/, async (m, req) => {
  const rec = requireInstance(m[1]);
  const patch = await body(req);
  const allow = ['name', 'memoryMb', 'minMemoryMb', 'port', 'javaPath', 'jvmFlags', 'version', 'build', 'type', 'jar'];
  const clean = {};
  for (const k of allow) if (k in patch) clean[k] = patch[k];
  const next = upsertInstance({ ...rec, ...clean });
  if ('port' in clean) {
    writeProperties(path.join(serverDir(rec.id), 'server.properties'), { 'server-port': String(clean.port) });
  }
  return { instance: withProps(I.publicInstance(next)) };
});

route('DELETE', /^\/api\/instances\/([^/]+)$/, async (m, _req, url) => {
  const rec = requireInstance(m[1]);
  I.deleteInstance(rec.id, { removeFiles: url.searchParams.get('files') === '1' });
  removeInstance(rec.id);
  bus.emit('event', { type: 'instances', at: Date.now() });
  return { ok: true };
});

route('POST', /^\/api\/instances\/([^/]+)\/start$/, async (m) => {
  const result = await I.startInstance(m[1]);
  // 用户开了「自动联机」的话，等端口起来后自动恢复映射（不阻塞启动响应）
  C.autoEnableIfNeeded(m[1]).catch(() => {});
  return { result };
});

route('POST', /^\/api\/instances\/([^/]+)\/stop$/, async (m, req) => {
  const { force } = await body(req);
  return { ok: await I.stopInstance(m[1], { force }) };
});

/** 结束一个不由本面板启动的孤儿服务器进程。 */
route('POST', /^\/api\/instances\/([^/]+)\/kill-external$/, async (m) => {
  requireInstance(m[1]);
  I.killExternal(m[1]);
  I.invalidatePortCache();
  return { ok: true };
});

route('POST', /^\/api\/instances\/([^/]+)\/command$/, async (m, req) => {
  const { command } = await body(req);
  if (!command) throw fail('命令为空', 400);
  return { ok: I.sendCommand(m[1], command) };
});

route('GET', /^\/api\/instances\/([^/]+)\/logs$/, async (m, _req, url) =>
  ({ logs: I.getLogs(m[1], Number(url.searchParams.get('limit')) || 500) }));

route('GET', /^\/api\/instances\/([^/]+)\/properties$/, async (m) => {
  const rec = requireInstance(m[1]);
  return {
    schema: PROPERTY_SCHEMA,
    values: readProperties(path.join(serverDir(rec.id), 'server.properties')),
  };
});

route('PUT', /^\/api\/instances\/([^/]+)\/properties$/, async (m, req) => {
  const rec = requireInstance(m[1]);
  const patch = await body(req);
  const values = writeProperties(path.join(serverDir(rec.id), 'server.properties'), patch);
  if (patch['server-port']) upsertInstance({ ...rec, port: Number(patch['server-port']) });
  bus.emit('event', { type: 'instances', at: Date.now() });
  return { values };
});

/* ── files ── */

route('GET', /^\/api\/instances\/([^/]+)\/files$/, async (m, _req, url) =>
  I.listDir(m[1], url.searchParams.get('path') || '.'));

route('GET', /^\/api\/instances\/([^/]+)\/file$/, async (m, _req, url) =>
  I.readTextFile(m[1], url.searchParams.get('path')));

route('PUT', /^\/api\/instances\/([^/]+)\/file$/, async (m, req) => {
  const { path: p, content } = await body(req);
  return { ok: I.writeTextFile(m[1], p, content) };
});

/* ── plugins / mods ── */

route('GET', /^\/api\/instances\/([^/]+)\/plugins$/, async (m) => {
  const rec = requireInstance(m[1]);
  return { installed: await M.listInstalled(rec), folder: M.pluginFolder(rec.type) };
});

route('POST', /^\/api\/instances\/([^/]+)\/plugins$/, async (m, req) => {
  const rec = requireInstance(m[1]);
  const result = await M.installToInstance(rec, await body(req));
  upsertInstance({ ...getInstance(rec.id), installed: result.installed });
  return result;
});

route('DELETE', /^\/api\/instances\/([^/]+)\/plugins$/, async (m, _req, url) =>
  ({ ok: M.removeInstalled(requireInstance(m[1]), url.searchParams.get('name')) }));

route('POST', /^\/api\/instances\/([^/]+)\/plugins\/toggle$/, async (m, req) => {
  const { name } = await body(req);
  return M.toggleInstalled(requireInstance(m[1]), name);
});

route('GET', /^\/api\/modrinth\/search$/, async (_m, _req, url) =>
  M.search(url.searchParams.get('q'), {
    type: url.searchParams.get('type') || 'paper',
    version: url.searchParams.get('version') || undefined,
    limit: Number(url.searchParams.get('limit')) || 20,
    offset: Number(url.searchParams.get('offset')) || 0,
    sort: url.searchParams.get('sort') || 'relevance',
  }));

route('GET', /^\/api\/modrinth\/versions$/, async (_m, _req, url) =>
  ({ versions: await M.projectVersions(url.searchParams.get('project'), {
    type: url.searchParams.get('type') || 'paper',
    version: url.searchParams.get('version') || undefined,
  }) }));

/* ── 联机 / 内网穿透 ── */

route('GET', /^\/api\/connect\/diagnose$/, async () => C.fullDiagnose());

route('GET', /^\/api\/instances\/([^/]+)\/connect$/, async (m) => {
  requireInstance(m[1]);
  return C.status(m[1]);
});

route('POST', /^\/api\/instances\/([^/]+)\/connect$/, async (m, req) => {
  requireInstance(m[1]);
  const { verify = true } = await body(req);
  return C.enable(m[1], { verify });
});

route('DELETE', /^\/api\/instances\/([^/]+)\/connect$/, async (m) => {
  requireInstance(m[1]);
  return C.disable(m[1]);
});

route('POST', /^\/api\/instances\/([^/]+)\/connect\/reverify$/, async (m) => {
  requireInstance(m[1]);
  return C.reverify(m[1]);
});

route('PUT', /^\/api\/instances\/([^/]+)\/connect\/auto$/, async (m, req) => {
  requireInstance(m[1]);
  const { auto } = await body(req);
  return { connect: C.setAuto(m[1], auto) };
});

/* ── 隧道（内网穿透兜底）── */

route('GET', /^\/api\/tunnel\/providers$/, async () => ({
  providers: T.providerList(),
  installed: {
    frpc: Boolean(T.findBinaryInTunnel('frpc.exe')),
    playit: Boolean(T.findBinaryInTunnel('playit.exe')),
  },
}));

route('GET', /^\/api\/instances\/([^/]+)\/tunnel$/, async (m) => {
  requireInstance(m[1]);
  return T.status(m[1]);
});

route('POST', /^\/api\/instances\/([^/]+)\/tunnel$/, async (m, req) => {
  requireInstance(m[1]);
  const payload = await body(req);
  return T.start(m[1], payload);
});

route('DELETE', /^\/api\/instances\/([^/]+)\/tunnel$/, async (m) => {
  requireInstance(m[1]);
  return { stopped: T.stop(m[1]) };
});

route('GET', /^\/api\/instances\/([^/]+)\/tunnel\/logs$/, async (m, _req, url) => {
  requireInstance(m[1]);
  return { logs: T.logs(m[1], Number(url.searchParams.get('limit')) || 200) };
});

/* ── AI 助手（用户自己接 API）── */

route('GET', /^\/api\/ai\/config$/, async () => AI.publicConfig());

route('PUT', /^\/api\/ai\/config$/, async (_m, req) => AI.saveConfig(await body(req)));

route('POST', /^\/api\/ai\/test$/, async () => AI.testConnection());

route('GET', /^\/api\/ai\/tools$/, async () => ({
  tools: AI.TOOLS.map((t) => ({ name: t.name, description: t.description, dangerous: Boolean(t.dangerous) })),
}));

route('POST', /^\/api\/ai\/chat$/, async (_m, req) => {
  const payload = await body(req);
  // 模型一次可能要跑几十秒，告诉代理不要提前断开
  return AI.chat({
    messages: Array.isArray(payload.messages) ? payload.messages.slice(-40) : [],
    approve: payload.approve || null,
    pending: payload.pending || null,
  });
});

/* ── backups ── */

route('GET', /^\/api\/instances\/([^/]+)\/backups$/, async (m) => ({ backups: I.listBackups(m[1]) }));

route('POST', /^\/api\/instances\/([^/]+)\/backups$/, async (m, req) => {
  const { note } = await body(req);
  return { backup: await I.makeBackup(m[1], note) };
});

route('DELETE', /^\/api\/instances\/([^/]+)\/backups$/, async (m, _req, url) =>
  ({ ok: I.deleteBackup(m[1], url.searchParams.get('file')) }));

route('GET', /^\/api\/instances\/([^/]+)\/backups\/download$/, async (_m, _req, url) => {
  const file = path.basename(url.searchParams.get('file') || '');
  const full = path.join(BACKUP_DIR, file);
  if (!file || !fs.existsSync(full)) throw fail('备份不存在', 404);
  return { __file: full, fileName: file };
});

/* ───────────────────────── dispatch ───────────────────────── */

export async function handleApi(req, res, url) {
  if (url.pathname === '/api/events') return sse(req, res);

  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = r.pattern.exec(url.pathname);
    if (!m) continue;
    try {
      const out = await r.handler(m, req, url);
      if (out && out.__file) {
        const stat = fs.statSync(out.__file);
        res.writeHead(200, {
          'content-type': 'application/zip',
          'content-length': stat.size,
          'content-disposition': `attachment; filename="${encodeURIComponent(out.fileName)}"`,
        });
        fs.createReadStream(out.__file).pipe(res);
        return true;
      }
      json(res, out ?? { ok: true });
      return true;
    } catch (err) {
      json(res, { error: err.message || String(err) }, err.status || 500);
      return true;
    }
  }

  json(res, { error: `未知接口 ${url.pathname}` }, 404);
  return true;
}

function sse(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write('retry: 2000\n\n');

  const send = (payload) => {
    try {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
      /* client gone */
    }
  };

  send({ type: 'hello', at: Date.now(), instances: I.listPublic().map(withProps) });

  const onEvent = (e) => send(e);
  bus.on('event', onEvent);

  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* ignore */
    }
  }, 15000);

  const cleanup = () => {
    clearInterval(ping);
    bus.off('event', onEvent);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  return true;
}
