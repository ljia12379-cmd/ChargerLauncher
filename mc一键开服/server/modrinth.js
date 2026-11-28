import fs from 'node:fs';
import path from 'node:path';
import { fetchJson } from './sources.js';
import { download } from './download.js';
import { safeJoin, serverDir } from './paths.js';

const API = 'https://api.modrinth.com/v2';
const UA = 'mc-oneclick-server/1.0 (+local launcher)';

/** Which Modrinth loader tag matches a server flavour. */
export function loaderTag(type) {
  switch (type) {
    case 'paper':
    case 'purpur':
    case 'waterfall':
      return 'bukkit';
    case 'velocity':
      return 'velocity';
    case 'fabric':
      return 'fabric';
    case 'forge':
      return 'forge';
    case 'neoforge':
      return 'neoforge';
    default:
      return null;
  }
}

/** Mod 加载器把文件放进 mods/，插件平台放进 plugins/。 */
export function pluginFolder(type) {
  if (type === 'fabric' || type === 'forge' || type === 'neoforge') return 'mods';
  if (type === 'velocity' || type === 'waterfall') return 'plugins';
  if (type === 'none' || type === 'vanilla') return null;
  return 'plugins';
}

export async function search(q, { type, version, limit = 20, offset = 0, sort = 'relevance' } = {}) {
  if (!q || !String(q).trim()) return { hits: [], total_hits: 0 };
  const facets = [];
  const wantMod = type === 'fabric' || type === 'forge' || type === 'neoforge';
  const wantPlugin = ['paper', 'purpur', 'velocity', 'waterfall'].includes(type);
  if (wantMod) facets.push(['project_type:mod']);
  else if (wantPlugin) facets.push(['project_type:plugin']);
  else facets.push(['project_type:mod', 'project_type:plugin']);

  const loader = loaderTag(type);
  if (loader) facets.push([`categories:${loader}`]);
  if (version) facets.push([`versions:${version}`]);

  const url =
    `${API}/search?query=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}&index=${sort}` +
    `&facets=${encodeURIComponent(JSON.stringify(facets))}`;

  const data = await fetchJson(url, { ttlMs: 60 * 1000 });
  return {
    total_hits: data.total_hits,
    offset: data.offset,
    hits: (data.hits || []).map((h) => ({
      id: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      author: h.author,
      downloads: h.downloads,
      follows: h.follows,
      icon: h.icon_url,
      categories: h.display_categories || h.categories || [],
      versions: h.versions || [],
      clientSide: h.client_side,
      serverSide: h.server_side,
      projectType: h.project_type,
      allTypes: h.all_project_types || [h.project_type],
    })),
  };
}

export async function projectVersions(projectId, { type, version } = {}) {
  const loader = loaderTag(type);
  const params = new URLSearchParams();
  if (loader) params.set('loaders', JSON.stringify([loader]));
  if (version) params.set('game_versions', JSON.stringify([version]));
  const data = await fetchJson(`${API}/project/${encodeURIComponent(projectId)}/version?${params}`, { ttlMs: 60 * 1000 });
  return (Array.isArray(data) ? data : []).map((v) => ({
    id: v.id,
    name: v.name,
    version_number: v.version_number,
    game_versions: v.game_versions,
    loaders: v.loaders,
    downloads: v.downloads,
    date: v.date_published,
    channel: v.version_type,
    files: (v.files || []).map((f) => ({
      url: f.url,
      filename: f.filename,
      size: f.size,
      primary: f.primary,
      hashes: f.hashes,
    })),
  }));
}

/** Download a Modrinth version file into the instance's plugins/ or mods/ folder. */
export async function installToInstance(rec, { projectId, versionId, folder }) {
  const target = folder || pluginFolder(rec.type);
  if (!target) throw new Error(`${rec.type} 不支持安装插件或 Mod`);

  const versions = await projectVersions(projectId, { type: rec.type, version: rec.version });
  const chosen = versionId ? versions.find((v) => v.id === versionId) : versions[0];
  if (!chosen) throw new Error('没有找到适配当前版本的文件');

  const file = chosen.files.find((f) => f.primary) || chosen.files[0];
  if (!file) throw new Error('该版本没有可下载文件');

  const destDir = safeJoin(serverDir(rec.id), target);
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, path.basename(file.filename));

  await download(file.url, dest, {
    label: file.filename,
    sha256: file.hashes?.sha256,
    channel: rec.id,
  });

  const prev = JSON.parse(JSON.stringify(rec));
  const installed = [
    { name: path.basename(file.filename), projectId, versionId: chosen.id, version: chosen.version_number, at: Date.now() },
    ...(prev.installed || []).filter((x) => x.name !== path.basename(file.filename)),
  ];
  return { file: path.basename(file.filename), folder: target, version: chosen.version_number, installed };
}

export async function listInstalled(rec) {
  const folder = pluginFolder(rec.type);
  if (!folder) return [];
  const dir = safeJoin(serverDir(rec.id), folder);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(jar|zip|jar\.disabled)$/i.test(e.name))
    .map((e) => {
      const st = fs.statSync(path.join(dir, e.name));
      return { name: e.name, folder, size: st.size, mtime: st.mtimeMs, disabled: e.name.endsWith('.disabled') };
    });
}

export function removeInstalled(rec, name) {
  const folder = pluginFolder(rec.type);
  if (!folder) throw new Error('该实例没有插件目录');
  const full = safeJoin(serverDir(rec.id), path.join(folder, path.basename(name)));
  if (fs.existsSync(full)) fs.rmSync(full, { force: true });
  return true;
}

export function toggleInstalled(rec, name) {
  const folder = pluginFolder(rec.type);
  if (!folder) throw new Error('该实例没有插件目录');
  const full = safeJoin(serverDir(rec.id), path.join(folder, path.basename(name)));
  if (!fs.existsSync(full)) throw new Error('文件不存在');
  const disabled = full.endsWith('.disabled');
  const next = disabled ? full.slice(0, -'.disabled'.length) : full + '.disabled';
  fs.renameSync(full, next);
  return { name: path.basename(next), disabled: !disabled };
}
