const BASE = '/api';

async function request(method, path, payload) {
  const res = await fetch(BASE + path, {
    method,
    headers: payload !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`服务端返回了非 JSON 内容（${res.status}）`);
  }
  if (!res.ok) throw new Error(data.error || `请求失败 ${res.status}`);
  return data;
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, b) => request('POST', p, b),
  put: (p, b) => request('PUT', p, b),
  patch: (p, b) => request('PATCH', p, b),
  del: (p) => request('DELETE', p),

  system: () => request('GET', '/system'),
  types: () => request('GET', '/types'),
  versions: (type) => request('GET', `/versions?type=${encodeURIComponent(type)}`),
  builds: (type, version) =>
    request('GET', `/builds?type=${encodeURIComponent(type)}&version=${encodeURIComponent(version)}`),

  instances: () => request('GET', '/instances'),
  instance: (id) => request('GET', `/instances/${id}`),
  createInstance: (payload) => request('POST', '/instances', payload),
  updateInstance: (id, patch) => request('PATCH', `/instances/${id}`, patch),
  deleteInstance: (id, files) => request('DELETE', `/instances/${id}${files ? '?files=1' : ''}`),

  start: (id) => request('POST', `/instances/${id}/start`, {}),
  stop: (id, force) => request('POST', `/instances/${id}/stop`, { force }),
  killExternal: (id) => request('POST', `/instances/${id}/kill-external`, {}),
  command: (id, command) => request('POST', `/instances/${id}/command`, { command }),
  logs: (id, limit = 600) => request('GET', `/instances/${id}/logs?limit=${limit}`),

  properties: (id) => request('GET', `/instances/${id}/properties`),
  saveProperties: (id, patch) => request('PUT', `/instances/${id}/properties`, patch),

  files: (id, p = '.') => request('GET', `/instances/${id}/files?path=${encodeURIComponent(p)}`),
  readFile: (id, p) => request('GET', `/instances/${id}/file?path=${encodeURIComponent(p)}`),
  writeFile: (id, p, content) => request('PUT', `/instances/${id}/file`, { path: p, content }),

  plugins: (id) => request('GET', `/instances/${id}/plugins`),
  installPlugin: (id, payload) => request('POST', `/instances/${id}/plugins`, payload),
  removePlugin: (id, name) => request('DELETE', `/instances/${id}/plugins?name=${encodeURIComponent(name)}`),
  togglePlugin: (id, name) => request('POST', `/instances/${id}/plugins/toggle`, { name }),

  backups: (id) => request('GET', `/instances/${id}/backups`),
  createBackup: (id, note) => request('POST', `/instances/${id}/backups`, { note }),
  deleteBackup: (id, file) => request('DELETE', `/instances/${id}/backups?file=${encodeURIComponent(file)}`),

  search: (params) => request('GET', `/modrinth/search?${new URLSearchParams(params)}`),
  projectVersions: (params) => request('GET', `/modrinth/versions?${new URLSearchParams(params)}`),

  settings: () => request('GET', '/settings'),
  saveSettings: (patch) => request('PUT', '/settings', patch),

  connectDiagnose: () => request('GET', '/connect/diagnose'),
  connectStatus: (id) => request('GET', `/instances/${id}/connect`),
  connectEnable: (id, verify = true) => request('POST', `/instances/${id}/connect`, { verify }),
  connectDisable: (id) => request('DELETE', `/instances/${id}/connect`),
  connectReverify: (id) => request('POST', `/instances/${id}/connect/reverify`, {}),
  setConnectAuto: (id, auto) => request('PUT', `/instances/${id}/connect/auto`, { auto }),

  tunnelProviders: () => request('GET', '/tunnel/providers'),
  tunnelStatus: (id) => request('GET', `/instances/${id}/tunnel`),
  tunnelStart: (id, payload) => request('POST', `/instances/${id}/tunnel`, payload),
  tunnelStop: (id) => request('DELETE', `/instances/${id}/tunnel`),
  tunnelLogs: (id, limit = 200) => request('GET', `/instances/${id}/tunnel/logs?limit=${limit}`),

  /* AI 助手：用户自己接的模型 */
  aiConfig: () => request('GET', '/ai/config'),
  saveAiConfig: (patch) => request('PUT', '/ai/config', patch),
  aiTest: () => request('POST', '/ai/test', {}),
  aiTools: () => request('GET', '/ai/tools'),
  aiChat: (payload) => request('POST', '/ai/chat', payload),
};
