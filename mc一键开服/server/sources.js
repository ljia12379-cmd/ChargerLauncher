import fs from 'node:fs';
import path from 'node:path';
import { CACHE_DIR } from './paths.js';

const UA = 'mc-oneclick-server/1.0 (+local launcher)';
const memo = new Map();

export async function fetchJson(url, { ttlMs = 5 * 60 * 1000, timeoutMs = 25000, retries = 2 } = {}) {
  const hit = memo.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${url}`);
      const value = await res.json();
      memo.set(url, { at: Date.now(), value });
      return value;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/** 拉文本（XML / 纯文本接口用），带缓存与重试。 */
export async function fetchText(url, { ttlMs = 5 * 60 * 1000, timeoutMs = 30000, retries = 2 } = {}) {
  const hit = memo.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${url}`);
      const value = await res.text();
      memo.set(url, { at: Date.now(), value });
      return value;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/** Curated fallback list, used when the upstream version manifest is unreachable. */export const FALLBACK_VERSIONS = [
  '1.21.4', '1.21.3', '1.21.1', '1.21', '1.20.6', '1.20.4', '1.20.1', '1.20',
  '1.19.4', '1.19.2', '1.18.2', '1.17.1', '1.16.5', '1.15.2', '1.14.4', '1.12.2',
];

async function vanillaManifest() {
  return fetchJson('https://launchermeta.mojang.com/mc/game/version_manifest_v2.json', { ttlMs: 30 * 60 * 1000 });
}

/** Ordered release versions for a server flavour. */
export async function listVersions(type) {
  switch (type) {
    case 'vanilla': {
      const man = await vanillaManifest();
      return man.versions.filter((v) => v.type === 'release').map((v) => v.id);
    }
    case 'paper':
    case 'velocity':
    case 'waterfall': {
      const data = await fetchJson(`https://fill.papermc.io/v3/projects/${type}`);
      const out = [];
      for (const group of Object.values(data.versions || {})) {
        for (const v of group) if (!/(pre|rc)/i.test(v)) out.push(v);
      }
      return [...new Set(out)];
    }
    case 'purpur': {
      const data = await fetchJson('https://api.purpurmc.org/v2/purpur');
      return (data.versions || []).reverse();
    }
    case 'fabric': {
      const man = await vanillaManifest();
      return man.versions.filter((v) => v.type === 'release').map((v) => v.id);
    }
    case 'forge':
    case 'neoforge': {
      const idx = await modLoaderIndex(type);
      return idx.mcVersions;
    }
    default:
      throw new Error(`不支持的服务端类型：${type}`);
  }
}

/* ─────────────── Forge / NeoForge ───────────────
 * 这两个不是「一个 jar」，而是安装器：跑一次 --installServer 之后
 * 会生成 libraries/ 和启动参数文件。版本号形如 1.20.1-47.4.10。
 */

const FORGE_MAVEN = 'https://maven.minecraftforge.net/net/minecraftforge/forge';
const FORGE_PROMOS = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';
const NEOFORGE_MAVEN = 'https://maven.neoforged.net/releases/net/neoforged/neoforge';

/** NeoForge 的版本号（21.1.72）映射到 MC 版本（1.21.1）：主版本前加 1.。 */
function neoforgeMcVersion(neoVersion) {
  const m = /^(\d+)\.(\d+)\./.exec(neoVersion);
  return m ? `1.${m[1]}.${m[2]}` : null;
}

function compareMc(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] || 0) - (pa[i] || 0);
    if (d) return d;
  }
  return 0;
}

const indexCache = new Map();

/** 把 maven-metadata 拉下来解析成「MC 版本 → 加载器版本列表」。 */
async function modLoaderIndex(type) {
  const hit = indexCache.get(type);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.value;

  let byMc = new Map();

  if (type === 'forge') {
    const xml = await fetchText(`${FORGE_MAVEN}/maven-metadata.xml`, { ttlMs: 30 * 60 * 1000, timeoutMs: 30000 });
    for (const m of xml.matchAll(/<version>([^<]+)<\/version>/g)) {
      const key = m[1];
      const idx = key.indexOf('-');
      if (idx <= 0) continue;
      const mc = key.slice(0, idx);
      const loader = key.slice(idx + 1);
      if (!/^\d/.test(mc) || !/^\d/.test(loader)) continue;
      if (!byMc.has(mc)) byMc.set(mc, []);
      byMc.get(mc).push(loader);
    }
  } else {
    const xml = await fetchText(`${NEOFORGE_MAVEN}/maven-metadata.xml`, { ttlMs: 30 * 60 * 1000, timeoutMs: 30000 });
    for (const m of xml.matchAll(/<version>([^<]+)<\/version>/g)) {
      const loader = m[1];
      if (/beta|alpha/i.test(loader)) continue;
      const mc = neoforgeMcVersion(loader);
      if (!mc) continue;
      if (!byMc.has(mc)) byMc.set(mc, []);
      byMc.get(mc).push(loader);
    }
  }

  // 每个 MC 版本内部按加载器版本倒序（新的在前）
  for (const [mc, list] of byMc) {
    list.sort((a, b) => {
      const pa = a.split('.').map(Number);
      const pb = b.split('.').map(Number);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pb[i] || 0) - (pa[i] || 0);
        if (d) return d;
      }
      return 0;
    });
  }

  // 只保留有正式原版版本号的 MC 版本（过滤掉快照/预发布）
  let releases = null;
  try {
    const man = await vanillaManifest();
    releases = new Set(man.versions.filter((v) => v.type === 'release').map((v) => v.id));
  } catch {
    /* 拉不到原版清单就不过滤 */
  }

  const mcVersions = [...byMc.keys()]
    .filter((mc) => !releases || releases.has(mc))
    .sort(compareMc);

  const value = { byMc, mcVersions };
  indexCache.set(type, { at: Date.now(), value });
  return value;
}

/** Forge 官方的 recommended / latest 标记，用来在构建列表里打标。 */
async function forgePromos() {
  try {
    const data = await fetchJson(FORGE_PROMOS, { ttlMs: 30 * 60 * 1000 });
    return data.promos || {};
  } catch {
    return {};
  }
}

/** Ordered build numbers for one version of a build-based flavour. */
export async function listBuilds(type, version) {
  if (type === 'purpur') {
    const data = await fetchJson(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(version)}`);
    return [...(data.builds?.all || [])].reverse().map((b) => ({ id: b, channel: 'default' }));
  }
  if (type === 'paper' || type === 'velocity' || type === 'waterfall') {
    const data = await fetchJson(`https://fill.papermc.io/v3/projects/${type}/versions/${encodeURIComponent(version)}`);
    return (data.builds || []).map((b) => ({ id: b, channel: 'default' }));
  }
  if (type === 'forge' || type === 'neoforge') {
    const idx = await modLoaderIndex(type);
    const list = idx.byMc.get(version) || [];
    if (!list.length) return [];
    const promos = type === 'forge' ? await forgePromos() : {};
    const recommended = promos[`${version}-recommended`];
    const latest = promos[`${version}-latest`];
    return list.map((id) => ({
      id,
      channel: id === recommended ? 'recommended' : id === latest ? 'latest' : 'default',
    }));
  }
  return [];
}

let fabricInstallerCache = null;
async function fabricInstaller() {
  if (fabricInstallerCache) return fabricInstallerCache;
  const list = await fetchJson('https://meta.fabricmc.net/v2/versions/installer', { ttlMs: 60 * 60 * 1000 });
  fabricInstallerCache = list[0]?.version;
  if (!fabricInstallerCache) throw new Error('无法获取 Fabric 安装器版本');
  return fabricInstallerCache;
}

export async function listLoaderBuilds(version) {
  const list = await fetchJson(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(version)}`);
  return list.map((x) => ({ id: x.loader.version, channel: x.loader.stable ? 'stable' : 'beta' })).slice(0, 30);
}

/**
 * Resolve an executable download for a flavour.
 * @returns {{ url:string, fileName:string, sha256?:string, size?:number, note?:string, loader?:string }}
 */
export async function resolveDownload({ type, version, build }) {
  switch (type) {
    case 'vanilla': {
      const man = await vanillaManifest();
      const entry = man.versions.find((v) => v.id === version && v.type === 'release');
      if (!entry) throw new Error(`Vanilla 没有版本 ${version}`);
      const meta = await fetchJson(entry.url, { ttlMs: 60 * 60 * 1000 });
      const server = meta.downloads?.server;
      if (!server) throw new Error(`版本 ${version} 没有官方服务端下载`);
      return {
        url: server.url,
        fileName: `minecraft-server-${version}.jar`,
        sha256: server.sha1 ? undefined : undefined,
        size: server.size,
        note: `Mojang 官方服务端 ${version}`,
      };
    }
    case 'paper':
    case 'velocity':
    case 'waterfall': {
      const builds = await listBuilds(type, version);
      const target = build ? String(build) : String(builds[0]?.id);
      if (!target) throw new Error(`${type} ${version} 没有可用构建`);
      const info = await fetchJson(
        `https://fill.papermc.io/v3/projects/${type}/versions/${encodeURIComponent(version)}/builds/${target}`,
      );
      const dl = info.downloads?.['server:default'] || Object.values(info.downloads || {})[0];
      if (!dl?.url) throw new Error(`${type} 构建 ${target} 没有下载地址`);
      return {
        url: dl.url,
        fileName: dl.name || `${type}-${version}-${target}.jar`,
        sha256: dl.checksums?.sha256,
        size: dl.size,
        note: `${type} ${version} build ${target}`,
        java: info.java?.version?.minimum,
        jvmFlags: info.java?.flags?.recommended || [],
      };
    }
    case 'purpur': {
      const latest = await fetchJson(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(version)}`);
      const target = build ? String(build) : String(latest.build);
      const info = await fetchJson(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(version)}/${target}`);
      return {
        url: `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(version)}/${target}/download`,
        fileName: `purpur-${version}-${target}.jar`,
        md5: info.md5,
        note: `Purpur ${version} build ${target}`,
      };
    }
    case 'fabric': {
      const installer = await fabricInstaller();
      const loaders = await listLoaderBuilds(version);
      const loader = build || loaders[0]?.id;
      if (!loader) throw new Error(`Fabric 没有支持 ${version} 的加载器`);
      return {
        url: `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(version)}/${encodeURIComponent(loader)}/${encodeURIComponent(installer)}/server/jar`,
        fileName: `fabric-server-${version}-${loader}.jar`,
        note: `Fabric ${version} · loader ${loader}`,
        loader,
      };
    }
    case 'forge':
    case 'neoforge': {
      const builds = await listBuilds(type, version);
      const target = build ? String(build) : String(builds[0]?.id);
      if (!target) throw new Error(`${type} ${version} 没有可用版本`);
      // Forge 的 artifact 路径是 {mc}-{loader}，NeoForge 只有 {loader}
      const artifact = type === 'forge' ? `${version}-${target}` : target;
      const base = type === 'forge' ? FORGE_MAVEN : NEOFORGE_MAVEN;
      const prefix = type === 'forge' ? 'forge' : 'neoforge';
      return {
        url: `${base}/${artifact}/${prefix}-${artifact}-installer.jar`,
        fileName: `${prefix}-${artifact}-installer.jar`,
        // 这个标记告诉上层：这不是能直接跑的 jar，得先用 --installServer 装一次
        installer: true,
        loader: target,
        note: `${type === 'forge' ? 'Forge' : 'NeoForge'} ${version} · ${target}`,
      };
    }
    default:
      throw new Error(`不支持的服务端类型：${type}`);
  }
}

export function cachePathFor(fileName) {
  return path.join(CACHE_DIR, fileName);
}

export function isCached(fileName) {
  const p = cachePathFor(fileName);
  try {
    return fs.statSync(p).size > 1024;
  } catch {
    return false;
  }
}

export const SERVER_TYPES = [
  { id: 'paper', name: 'Paper', blurb: '性能最强的原版兼容核心，支持 Bukkit/Spigot 插件。推荐。', kind: 'plugin' },
  { id: 'purpur', name: 'Purpur', blurb: '基于 Paper 的增强分支，额外的可配置玩法选项。', kind: 'plugin' },
  { id: 'fabric', name: 'Fabric', blurb: '轻量 Mod 加载器，启动快、更新跟得紧。', kind: 'mod' },
  { id: 'forge', name: 'Forge', blurb: '模组生态最庞大的加载器。需要跑一次安装器，首次建服较慢。', kind: 'mod' },
  { id: 'neoforge', name: 'NeoForge', blurb: 'Forge 的现代分支，1.20.2 之后的事实标准。同样需要安装。', kind: 'mod' },
  { id: 'vanilla', name: 'Vanilla', blurb: 'Mojang 官方原版服务端，零改动，不支持插件。', kind: 'none' },
  { id: 'velocity', name: 'Velocity', blurb: '现代高性能群组代理，用于连接多个子服。', kind: 'proxy' },
  { id: 'waterfall', name: 'Waterfall', blurb: '传统 BungeeCord 分支代理，兼容旧插件。', kind: 'proxy' },
];
