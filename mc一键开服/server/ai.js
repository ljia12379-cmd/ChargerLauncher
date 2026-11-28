/**
 * AI 助手：用户自带 API Key，面板负责把「面板能力」暴露成工具，让模型来调用。
 *
 * 设计约束：
 * 1. **密钥只落在本机**：存在 data/ai.json，接口永远不会把完整 key 回传给前端。
 * 2. **零依赖**：直接说 OpenAI 兼容的 /chat/completions 协议，用内置 fetch。
 *    国内主流服务（DeepSeek / 通义 / 智谱 / Kimi / 硅基流动）和本地 ollama
 *    全都兼容这套，所以不需要为每家写适配。
 * 3. **危险操作要确认**：删除实例、强制停止这类不可逆的，模型发起后必须
 *    用户点确认才真正执行。
 * 4. **工具是白名单**：模型只能调用下面 TOOLS 里声明的动作，碰不到任意 shell。
 */
import fs from 'node:fs';
import path from 'node:path';

import os from 'node:os';

import { DATA_DIR, serverDir, totalMemMb } from './paths.js';
import { getSettings, getInstance, upsertInstance } from './store.js';
import { PROPERTY_SCHEMA, readProperties, writeProperties } from './properties.js';
import { findJavas } from './java.js';
import * as I from './instance.js';
import * as C from './connectivity.js';
import * as T from './tunnel.js';
import * as M from './modrinth.js';

const AI_FILE = path.join(DATA_DIR, 'ai.json');

/* ───────────────────────── 配置 ───────────────────────── */

const EMPTY_AI = {
  version: 1,
  provider: 'deepseek',
  baseUrl: '',
  model: '',
  apiKey: '',
  temperature: 0.3,
  maxSteps: 8,
  // 模型每次想动「危险动作」时都要用户点一次，默认开
  confirmDangerous: true,
};

/** 常见服务商的默认值，用户只填 key 就能用。 */
export const PROVIDER_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', keyUrl: 'https://platform.deepseek.com/api_keys', free: false },
  { id: 'qwen', name: '通义千问（阿里云）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', keyUrl: 'https://bailian.console.aliyun.com/', free: true },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys', free: true },
  { id: 'moonshot', name: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', keyUrl: 'https://platform.moonshot.cn/console/api-keys', free: false },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct', keyUrl: 'https://cloud.siliconflow.cn/account/ak', free: true },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keyUrl: 'https://platform.openai.com/api-keys', free: false },
  { id: 'ollama', name: '本地 Ollama（不需要 key）', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', keyUrl: null, free: true },
  { id: 'custom', name: '自定义（任意 OpenAI 兼容接口）', baseUrl: '', model: '', keyUrl: null, free: false },
];

function readAi() {
  try {
    const raw = JSON.parse(fs.readFileSync(AI_FILE, 'utf8'));
    return { ...EMPTY_AI, ...raw };
  } catch {
    return { ...EMPTY_AI };
  }
}

function writeAi(next) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = AI_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, AI_FILE);
  return next;
}

/** 只把 key 的尾巴露出来，让用户能确认「填的是哪一个」。 */
function maskKey(key) {
  const k = String(key || '');
  if (!k) return '';
  if (k.length <= 8) return '•'.repeat(k.length);
  return `${k.slice(0, 3)}${'•'.repeat(Math.max(4, k.length - 7))}${k.slice(-4)}`;
}

export function publicConfig() {
  const cfg = readAi();
  const preset = PROVIDER_PRESETS.find((p) => p.id === cfg.provider);
  return {
    provider: cfg.provider,
    baseUrl: cfg.baseUrl || preset?.baseUrl || '',
    model: cfg.model || preset?.model || '',
    hasKey: Boolean(cfg.apiKey),
    keyHint: maskKey(cfg.apiKey),
    temperature: cfg.temperature,
    maxSteps: cfg.maxSteps,
    confirmDangerous: cfg.confirmDangerous,
    presets: PROVIDER_PRESETS,
  };
}

export function saveConfig(patch) {
  const cur = readAi();
  const next = { ...cur };

  if (typeof patch.provider === 'string' && PROVIDER_PRESETS.some((p) => p.id === patch.provider)) {
    const changed = next.provider !== patch.provider;
    next.provider = patch.provider;
    // 换服务商时把上一个服务商的地址/模型清掉，否则会拿着 A 的地址配 B 的 key
    if (changed) {
      next.baseUrl = '';
      next.model = '';
    }
  }
  if (typeof patch.baseUrl === 'string') next.baseUrl = patch.baseUrl.trim();
  if (typeof patch.model === 'string') next.model = patch.model.trim();
  if (typeof patch.temperature === 'number' && Number.isFinite(patch.temperature)) {
    next.temperature = Math.max(0, Math.min(1.5, patch.temperature));
  }
  if (Number.isInteger(patch.maxSteps)) next.maxSteps = Math.max(1, Math.min(20, patch.maxSteps));
  if (typeof patch.confirmDangerous === 'boolean') next.confirmDangerous = patch.confirmDangerous;

  // 传空字符串 = 显式清除；不传 = 保持原样
  if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) next.apiKey = patch.apiKey.trim();
  if (patch.clearKey === true) next.apiKey = '';

  writeAi(next);
  return publicConfig();
}

function resolvedConfig() {
  const cfg = readAi();
  const preset = PROVIDER_PRESETS.find((p) => p.id === cfg.provider);
  const baseUrl = (cfg.baseUrl || preset?.baseUrl || '').replace(/\/+$/, '');
  const model = cfg.model || preset?.model || '';
  return { ...cfg, baseUrl, model, isLocal: /^https?:\/\/(127\.0\.0\.1|localhost)/.test(baseUrl) };
}

export function isConfigured() {
  const cfg = resolvedConfig();
  return Boolean(cfg.baseUrl && cfg.model && (cfg.apiKey || cfg.isLocal));
}

/* ───────────────────────── 工具定义 ───────────────────────── */

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });

/** 需要用户点头才执行的工具 */
const DANGEROUS = new Set(['stop_server_force', 'delete_server', 'restart_everything']);

export const TOOLS = [
  {
    name: 'get_overview',
    description: '查看这台电脑上的整体情况：所有服务器实例（状态、端口、内存、版本）、系统内存、检测到的 Java、以及面板设置。排查问题前先调用它。',
    parameters: { type: 'object', properties: {}, required: [] },
    async run() {
      await I.refreshExternalStatuses();
      const instances = I.listPublic().map((rec) => {
        let props = {};
        try {
          props = readProperties(path.join(serverDir(rec.id), 'server.properties'));
        } catch {
          /* properties 缺失不影响总览 */
        }
        return {
          id: rec.id,
          name: rec.name,
          type: rec.type,
          version: rec.version,
          port: rec.port,
          status: rec.status,
          memoryMb: rec.memoryMb,
          externalPid: rec.externalPid || null,
          motd: props.motd || '',
          onlineMode: props['online-mode'] !== 'false',
          maxPlayers: props['max-players'],
        };
      });
      const javas = await findJavas();
      return {
        instances,
        settings: getSettings(),
        memory: { totalMb: totalMemMb, freeMb: Math.floor(os.freemem() / 1024 / 1024) },
        javas: javas.map((j) => ({ major: j.major, vendor: j.vendor, path: j.path })),
        tunnelProviders: T.providerList().map((p) => ({ id: p.id, name: p.name, needs: p.needs })),
      };
    },
  },
  {
    name: 'get_connect_status',
    description: '查看某个服务器的联机情况：端口是否已映射到公网、验证是否通过、公网地址、局域网地址、是否检测到双重 NAT、隧道是否在跑。朋友连不进来时调用它。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID') }, required: ['instanceId'] },
    async run({ instanceId }) {
      const st = await C.status(instanceId);
      return { ...st, tunnel: T.status(instanceId) };
    },
  },
  {
    name: 'diagnose_network',
    description: '运行完整的网络诊断：判断宽带类型（独立公网 IP / CGNAT / 双重 NAT / IPv6）、路由器是否支持 UPnP，并给出推荐方案和操作步骤。',
    parameters: { type: 'object', properties: {}, required: [] },
    async run() {
      const d = await C.fullDiagnose();
      // 只挑模型判断需要的字段，避免把一大堆原始探测结果塞进上下文
      return {
        recommended: d.recommended,
        title: d.title,
        message: d.message,
        steps: d.steps,
        ipv6: d.ipv6 || null,
        cgnat: Boolean(d.cgnat),
        doubleNat: Boolean(d.doubleNat),
        gateway: d.gateway ? { address: d.gateway.gateway, routerName: d.gateway.routerName } : null,
        wanIp: d.wanIp || null,
        routerWanIp: d.routerWanIp || null,
        upstreamRouter: d.upstreamRouter || null,
      };
    },
  },
  {
    name: 'enable_connect',
    description: '为某个服务器开启联机（在路由器上做端口映射并验证公网可达）。会真的改路由器配置，成功后可停止时自动清理。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID') }, required: ['instanceId'] },
    async run({ instanceId }) {
      const res = await C.enable(instanceId, { verify: true });
      return { connect: res.connect, verification: res.verification };
    },
  },
  {
    name: 'disable_connect',
    description: '关闭某个服务器的联机（删除路由器上对应的端口映射）。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID') }, required: ['instanceId'] },
    async run({ instanceId }) {
      return { ok: await C.disable(instanceId) };
    },
  },
  {
    name: 'set_connect_auto',
    description: '设置「服务器启动时是否自动开启联机」。',
    parameters: {
      type: 'object',
      properties: { instanceId: str('服务器实例 ID'), auto: { type: 'boolean', description: 'true = 启动时自动开启' } },
      required: ['instanceId', 'auto'],
    },
    async run({ instanceId, auto }) {
      return { ok: C.setAuto(instanceId, Boolean(auto)) };
    },
  },
  {
    name: 'start_tunnel',
    description:
      '启动内网穿透隧道（端口映射走不通时用）。provider 可选 playit / chmlfrp / custom / own-client / sakura / openfrp。' +
      'playit 只需要 secret；custom 和 chmlfrp 需要 token/serverAddr/serverPort/remotePort；own-client、sakura、openfrp 需要 exePath/args/address。',
    parameters: {
      type: 'object',
      properties: {
        instanceId: str('服务器实例 ID'),
        provider: str('服务商 id', { enum: ['playit', 'chmlfrp', 'custom', 'own-client', 'sakura', 'openfrp'] }),
        secret: str('playit 的 Secret Key'),
        token: str('frps 的访问密钥'),
        serverAddr: str('frps 服务端地址'),
        serverPort: num('frps 服务端端口，通常 7000'),
        remotePort: num('公网端口'),
        exePath: str('客户端程序完整路径'),
        args: str('客户端启动参数'),
        address: str('服务商分配的公网地址'),
      },
      required: ['instanceId', 'provider'],
    },
    async run(args) {
      const { instanceId, ...opts } = args;
      const res = await T.start(instanceId, opts);
      return { ...res, status: T.status(instanceId) };
    },
  },
  {
    name: 'stop_tunnel',
    description: '停止正在运行的隧道。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID') }, required: ['instanceId'] },
    async run({ instanceId }) {
      return { stopped: T.stop(instanceId), status: T.status(instanceId) };
    },
  },
  {
    name: 'get_console_logs',
    description: '读取服务器最近的控制台输出，用来判断启动失败、崩溃、插件报错的原因。',
    parameters: {
      type: 'object',
      properties: { instanceId: str('服务器实例 ID'), lines: num('要多少行，默认 120，最多 400') },
      required: ['instanceId'],
    },
    async run({ instanceId, lines }) {
      const n = Math.max(10, Math.min(400, Number(lines) || 120));
      return { lines: I.getLogs(instanceId, n).map((l) => l.line) };
    },
  },
  {
    name: 'get_properties',
    description: '读取某个服务器的 server.properties 当前值，以及可选字段的中文说明。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID') }, required: ['instanceId'] },
    async run({ instanceId }) {
      const values = readProperties(path.join(serverDir(instanceId), 'server.properties'));
      return { values, schema: PROPERTY_SCHEMA };
    },
  },
  {
    name: 'update_properties',
    description:
      '修改某个服务器的 server.properties。只需要传要改的键值，未提及的保持原样。' +
      '注意：大多数设置要重启服务器才生效，改完请告诉用户，或者调用 restart_server。',
    parameters: {
      type: 'object',
      properties: {
        instanceId: str('服务器实例 ID'),
        values: { type: 'object', description: '要写入的键值对，例如 {"motd":"我的服务器","difficulty":"hard"}' },
      },
      required: ['instanceId', 'values'],
    },
    async run({ instanceId, values }) {
      const allowed = new Set(PROPERTY_SCHEMA.flatMap((g) => g.fields.map((f) => f.key)));
      const clean = {};
      const rejected = [];
      for (const [k, v] of Object.entries(values || {})) {
        if (allowed.has(k)) clean[k] = typeof v === 'boolean' ? String(v) : String(v);
        else rejected.push(k);
      }
      if (!Object.keys(clean).length) throw new Error(`没有可写入的键。面板只允许改这些：${[...allowed].join(', ')}`);
      const next = writeProperties(path.join(serverDir(instanceId), 'server.properties'), clean);
      return { updated: Object.keys(clean), rejected, values: Object.fromEntries(Object.keys(clean).map((k) => [k, next[k]])) };
    },
  },
  {
    name: 'start_server',
    description: '启动一个已存在的服务器实例。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID') }, required: ['instanceId'] },
    async run({ instanceId }) {
      const result = await I.startInstance(instanceId);
      C.autoEnableIfNeeded(instanceId).catch(() => {});
      return { ok: true, result };
    },
  },
  {
    name: 'stop_server',
    description: '优雅停止服务器（先保存世界再退出）。日常关服都用这个。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID') }, required: ['instanceId'] },
    async run({ instanceId }) {
      return { ok: await I.stopInstance(instanceId, { force: false }) };
    },
  },
  {
    name: 'stop_server_force',
    description: '⚠️ 危险：强制结束进程，不保存世界，可能造成存档损坏。只有在服务器卡死、优雅停止无效时才用。',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: { instanceId: str('服务器实例 ID'), reason: str('为什么必须强制结束') },
      required: ['instanceId', 'reason'],
    },
    async run({ instanceId }) {
      return { ok: await I.stopInstance(instanceId, { force: true }) };
    },
  },
  {
    name: 'restart_server',
    description: '重启服务器（先优雅停止，等世界保存完，再启动）。改完配置一般用这个。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID') }, required: ['instanceId'] },
    async run({ instanceId }) {
      await I.stopInstance(instanceId, { force: false });
      // 等端口真正释放，否则重启会撞上「端口被占用」
      const port = getInstance(instanceId)?.port;
      for (let i = 0; i < 30 && port; i++) {
        if (!(await I.portInUse(port))) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const result = await I.startInstance(instanceId);
      C.autoEnableIfNeeded(instanceId).catch(() => {});
      return { ok: true, result };
    },
  },
  {
    name: 'send_command',
    description: '在服务器控制台执行一条 Minecraft 指令，例如 "whitelist add Steve"、"op Alex"、"save-all"、"time set day"。不要带前面的斜杠。',
    parameters: {
      type: 'object',
      properties: { instanceId: str('服务器实例 ID'), command: str('要执行的指令，不带斜杠') },
      required: ['instanceId', 'command'],
    },
    async run({ instanceId, command }) {
      const cmd = String(command || '').replace(/^\//, '').trim();
      if (!cmd) throw new Error('指令为空');
      return { ok: I.sendCommand(instanceId, cmd) };
    },
  },
  {
    name: 'create_server',
    description:
      '新建一台服务器。type 可选 paper / purpur / vanilla / fabric / forge / neoforge / velocity / waterfall，推荐 paper。' +
      '创建过程要下载核心，可能耗时一两分钟。',
    parameters: {
      type: 'object',
      properties: {
        name: str('服务器名称，会显示在侧栏'),
        type: str('核心类型', { enum: ['paper', 'purpur', 'vanilla', 'fabric', 'forge', 'neoforge', 'velocity', 'waterfall'] }),
        version: str('游戏版本，例如 1.21.4'),
        port: num('端口，默认 25565。同一台机器上不能重复'),
        memoryMb: num('分配内存 MB，推荐 2048–8192'),
      },
      required: ['name', 'type', 'version'],
    },
    async run({ name, type, version, port, memoryMb }) {
      if (port) {
        const busy = await I.portInUse(port);
        if (busy) throw new Error(`端口 ${port} 已被占用，换一个，或者先停掉占用的程序`);
      }
      const rec = await I.createInstance({ name, type, version, port: port || 25565, memoryMb });
      return { instance: I.publicInstance(rec) };
    },
  },
  {
    name: 'delete_server',
    description: '⚠️ 危险：彻底删除一台服务器。默认连文件一起删，存档不可恢复。执行前必须先备份。',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        instanceId: str('服务器实例 ID'),
        reason: str('为什么要删除'),
        keepFiles: { type: 'boolean', description: 'true = 只从面板移除，保留磁盘文件' },
      },
      required: ['instanceId', 'reason'],
    },
    async run({ instanceId, keepFiles }) {
      I.deleteInstance(instanceId, { removeFiles: !keepFiles });
      return { ok: true, keptFiles: Boolean(keepFiles) };
    },
  },
  {
    name: 'list_files',
    description: '列出服务器目录里的文件，用来找插件、配置文件、日志。',
    parameters: {
      type: 'object',
      properties: { instanceId: str('服务器实例 ID'), dir: str('相对路径，默认为根目录') },
      required: ['instanceId'],
    },
    async run({ instanceId, dir }) {
      return { entries: I.listDir(instanceId, dir || '.') };
    },
  },
  {
    name: 'read_file',
    description: '读取服务器目录里的一个文本文件（插件配置、日志等）。',
    parameters: {
      type: 'object',
      properties: { instanceId: str('服务器实例 ID'), file: str('相对路径，例如 plugins/Essentials/config.yml') },
      required: ['instanceId', 'file'],
    },
    async run({ instanceId, file }) {
      return { content: I.readTextFile(instanceId, file) };
    },
  },
  {
    name: 'write_file',
    description: '写入服务器目录里的一个文本文件。会覆盖整个文件，写之前先 read_file 确认内容。',
    parameters: {
      type: 'object',
      properties: {
        instanceId: str('服务器实例 ID'),
        file: str('相对路径'),
        content: str('完整的新内容'),
      },
      required: ['instanceId', 'file', 'content'],
    },
    async run({ instanceId, file, content }) {
      I.writeTextFile(instanceId, file, String(content ?? ''));
      const st = fs.statSync(path.join(serverDir(instanceId), file));
      return { ok: true, bytes: st.size };
    },
  },
  {
    name: 'backup_server',
    description: '立即备份某个服务器（把世界打包成 zip）。删除服务器、改配置、升级版本之前强烈建议先调用。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID'), note: str('备注') }, required: ['instanceId'] },
    async run({ instanceId, note }) {
      return { backup: await I.makeBackup(instanceId, note || 'AI 备份') };
    },
  },
  {
    name: 'list_backups',
    description: '列出某个服务器已有的备份。',
    parameters: { type: 'object', properties: { instanceId: str('服务器实例 ID') }, required: ['instanceId'] },
    async run({ instanceId }) {
      return { backups: I.listBackups(instanceId) };
    },
  },
  {
    name: 'search_plugins',
    description: '在 Modrinth 上搜索插件或 Mod，按服务器平台和版本自动过滤。',
    parameters: {
      type: 'object',
      properties: {
        instanceId: str('服务器实例 ID'),
        query: str('搜索关键词'),
      },
      required: ['instanceId', 'query'],
    },
    async run({ instanceId, query }) {
      const rec = getInstance(instanceId);
      if (!rec) throw new Error('实例不存在');
      const res = await M.search(query, { type: rec.type, version: rec.version });
      return {
        hits: (res.hits || []).slice(0, 8).map((h) => ({
          projectId: h.slug || h.project_id,
          title: h.title,
          description: (h.description || '').slice(0, 160),
          downloads: h.downloads,
          projectType: h.project_type,
        })),
      };
    },
  },
  {
    name: 'install_plugin',
    description: '把 Modrinth 上的一个项目装到服务器的 plugins/ 或 mods/ 目录。projectId 来自 search_plugins 的结果。',
    parameters: {
      type: 'object',
      properties: {
        instanceId: str('服务器实例 ID'),
        projectId: str('Modrinth 项目 id 或 slug'),
      },
      required: ['instanceId', 'projectId'],
    },
    async run({ instanceId, projectId }) {
      const rec = getInstance(instanceId);
      if (!rec) throw new Error('实例不存在');
      return { installed: await M.installToInstance(rec, { projectId }) };
    },
  },
  {
    name: 'update_instance',
    description: '修改服务器实例本身的基本设置：名称、内存、端口、自动分配的 Java 路径、JVM 参数。',
    parameters: {
      type: 'object',
      properties: {
        instanceId: str('服务器实例 ID'),
        name: str('新名称'),
        memoryMb: num('内存 MB'),
        port: num('端口'),
        javaPath: str('Java 可执行文件路径'),
        jvmFlags: str('JVM 参数'),
      },
      required: ['instanceId'],
    },
    async run({ instanceId, ...patch }) {
      const allow = ['name', 'memoryMb', 'port', 'javaPath', 'jvmFlags'];
      const clean = {};
      for (const k of allow) if (patch[k] !== undefined && patch[k] !== null && patch[k] !== '') clean[k] = patch[k];
      if (!Object.keys(clean).length) throw new Error('没有要修改的字段');
      const rec = getInstance(instanceId);
      if (!rec) throw new Error('实例不存在');
      const next = upsertInstance({ ...rec, ...clean });
      if ('port' in clean) {
        writeProperties(path.join(serverDir(instanceId), 'server.properties'), { 'server-port': String(clean.port) });
      }
      return { updated: clean, instance: I.publicInstance(next) };
    },
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** 发给模型的工具描述（去掉本地的 run 实现和危险标记）。 */
const toolSchemas = () =>
  TOOLS.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));

/* ───────────────────────── 系统提示词 ───────────────────────── */

function systemPrompt() {
  const settings = getSettings();
  return `你是「MC 一键开服」面板内置的 AI 助手。你通过调用工具直接操作这个面板：开服、改配置、开联机、配隧道、装插件、看日志、排查问题。

工作原则：
1. **先看再动**。不知道现状就先调用 get_overview；连不上就先 get_connect_status 和 diagnose_network。不要凭猜测改配置。
2. **改配置前考虑后果**。改 server.properties 大多要重启才生效，改完要明确告诉用户「需要重启」，必要时调用 restart_server。
3. **危险操作要克制**。stop_server_force 会让存档有损坏风险，delete_server 会真的删文件。只有在用户明确要求、或者确实卡死时才用，并且先 backup_server。
4. **说人话**。用户是普通玩家，不是运维。不要堆术语，结论先行，必要时给出下一步该点什么。
5. **如实报告**。工具报错就把报错翻译成人话告诉用户，不要假装成功；做不到的事直接说做不到。

关于联机，有两种方式：
- 端口映射（enable_connect）：需要独立公网 IP 且路由器支持 UPnP，免费、满速、延迟最低。能用就优先用它。
- 隧道（start_tunnel）：运营商做了 NAT 时唯一可行的路。playit 只要一个 Secret Key 最简单；自建 frps 需要地址和密钥。

当前面板默认设置：自动写入 EULA=${settings.autoEula ? '开启' : '关闭'}，自动下载 Java=${settings.autoJre ? '开启' : '关闭'}，默认内存 ${settings.defaultMemMb} MB。

回答用简体中文，适度使用 Markdown（短列表、加粗关键结论）。不要写很长的排比句。`;
}

/* ───────────────────────── 调用模型 ───────────────────────── */

async function callModel(messages, { signal } = {}) {
  const cfg = resolvedConfig();
  if (!cfg.baseUrl) throw Object.assign(new Error('还没有配置 AI 服务地址'), { status: 400 });
  if (!cfg.model) throw Object.assign(new Error('还没有配置模型名'), { status: 400 });
  if (!cfg.apiKey && !cfg.isLocal) throw Object.assign(new Error('还没有填写 API Key'), { status: 400 });

  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      tools: toolSchemas(),
      tool_choice: 'auto',
      temperature: cfg.temperature,
      max_tokens: 2048,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let detail = text.slice(0, 400);
    try {
      const j = JSON.parse(text);
      detail = j.error?.message || j.message || detail;
    } catch {
      /* 保留原始文本 */
    }
    const hint =
      res.status === 401
        ? 'API Key 无效或已过期，去设置里换一个'
        : res.status === 402 || res.status === 403
          ? '这个账号没有权限或额度用完了'
          : res.status === 429
            ? '请求太频繁或额度用尽，等一会儿再试'
            : res.status === 404
              ? '接口地址或模型名不对，确认「服务地址」结尾是 /v1 这种形式'
              : `服务返回 ${res.status}`;
    throw Object.assign(new Error(`${hint}。原始信息：${detail}`), { status: 502 });
  }

  const data = await res.json();
  const choice = data.choices?.[0];
  if (!choice) throw Object.assign(new Error('服务返回了空结果'), { status: 502 });
  return { message: choice.message, usage: data.usage || null, finish: choice.finish_reason };
}

/** 把一次工具调用的结果压成模型能读的文本。 */
function toolResultText(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  // 防止某次查询把上下文撑爆
  return text.length > 12000 ? text.slice(0, 12000) + '\n…（结果太长已截断）' : text;
}

/* ───────────────────────── 对话主循环 ───────────────────────── */

/**
 * 跑一轮对话。
 *
 * 遇到危险工具时会**暂停**并把待确认的操作交回前端：用户点头后前端带上
 * `approve` 再请求一次，这里接着往下跑。这样模型没法自己给自己批准。
 *
 * @param {object} params
 * @param {Array}  params.messages  前端维护的历史（只含 role/content，工具消息由服务端补）
 * @param {string} [params.approve] 用户已确认执行的工具调用 id
 * @param {Array}  [params.pending] 上一轮暂停时的完整上下文（原样回传）
 */
export async function chat({ messages = [], approve = null, pending = null, signal } = {}) {
  if (!isConfigured()) {
    throw Object.assign(new Error('AI 还没配置好，先去「面板设置 → AI 助手」填 API Key'), { status: 400 });
  }

  const cfg = resolvedConfig();
  let convo;
  if (pending?.convo) {
    convo = pending.convo;
  } else {
    convo = [{ role: 'system', content: systemPrompt() }];
    for (const m of messages) {
      if (!m || !m.role) continue;
      if (m.role === 'user' || m.role === 'assistant') {
        convo.push({ role: m.role, content: String(m.content ?? '') });
      }
    }
  }

  const steps = [];
  let usedSteps = 0;

  // 用户批准了上次挂起的危险操作：先把它跑掉
  if (approve && pending?.needsApproval) {
    const call = pending.needsApproval;
    const tool = TOOL_BY_NAME.get(call.name);
    let result;
    if (!tool) {
      result = { error: `没有名为 ${call.name} 的工具` };
    } else {
      try {
        result = await tool.run(call.args || {});
      } catch (err) {
        result = { error: err.message || String(err) };
      }
    }
    steps.push({ tool: call.name, args: call.args, result, approved: true });
    convo.push({ role: 'tool', tool_call_id: call.id, content: toolResultText(result) });
  } else if (approve) {
    // 批准了一个已不存在的待确认项：如实告诉模型，别让它以为做过了
    convo.push({ role: 'tool', tool_call_id: approve, content: '错误：待确认的操作已失效，没有执行' });
  }

  for (;;) {
    usedSteps++;
    if (usedSteps > cfg.maxSteps) {
      return {
        reply: '这一步我能做的操作有点多，先停在这里。上面已经完成的部分都生效了，你可以看看结果，再让我接着做。',
        steps,
        usage: null,
        truncated: true,
        convo,
      };
    }

    let out;
    try {
      out = await callModel(convo, { signal });
    } catch (err) {
      // 把已经跑完的步骤带回去，前端好在失败时也展示进度
      err.steps = steps;
      throw err;
    }

    const msg = out.message || {};
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

    // 没有工具调用 = 这一轮结束
    if (!toolCalls.length) {
      return { reply: msg.content || '', steps, usage: out.usage, convo };
    }

    convo.push({ role: 'assistant', content: msg.content || '', tool_calls: toolCalls });

    // 逐个执行；碰到危险操作就停在这里等用户确认
    for (const call of toolCalls) {
      const name = call.function?.name;
      const tool = TOOL_BY_NAME.get(name);

      if (!tool) {
        convo.push({ role: 'tool', tool_call_id: call.id, content: `错误：没有名为 ${name} 的工具` });
        continue;
      }

      let args = {};
      try {
        args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        convo.push({ role: 'tool', tool_call_id: call.id, content: '错误：参数不是合法 JSON' });
        continue;
      }

      // 危险操作：默认拦下来问用户（用户可以在设置里关掉这个确认）
      if (DANGEROUS.has(name) && cfg.confirmDangerous) {
        return {
          reply: msg.content || '',
          steps,
          usage: out.usage,
          needsApproval: {
            id: call.id,
            name,
            args,
            label: describeCall(name, args),
          },
          // 前端只需要把这一小块存着，批准时原样带回来。
          // 注意 needsApproval 要放进去：批准时服务端就靠它知道该跑哪个调用。
          resume: {
            needsApproval: {
              id: call.id,
              name,
              args,
            },
            convo: convo,
          },
        };
      }

      let result;
      try {
        result = await tool.run(args);
      } catch (err) {
        result = { error: err.message || String(err) };
      }

      steps.push({ tool: name, args, result });
      convo.push({ role: 'tool', tool_call_id: call.id, content: toolResultText(result) });
    }
  }
}

/** 给确认弹窗用的一句人话描述。 */
function describeCall(name, args) {
  const inst = args.instanceId ? getInstance(args.instanceId)?.name || args.instanceId : '';
  return (
    {
      stop_server_force: `强制结束「${inst}」的进程（不保存世界，可能损坏存档）`,
      delete_server: args.keepFiles ? `把「${inst}」从面板移除（保留文件）` : `彻底删除「${inst}」，包括存档文件`,
      restart_everything: '重启所有服务器',
    }[name] || name
  );
}

/** 连通性测试：发一条最小请求，验证 key / 地址 / 模型名。 */
export async function testConnection() {
  const cfg = resolvedConfig();
  if (!cfg.baseUrl || !cfg.model) throw Object.assign(new Error('先填好服务地址和模型名'), { status: 400 });
  if (!cfg.apiKey && !cfg.isLocal) throw Object.assign(new Error('先填写 API Key'), { status: 400 });

  const started = Date.now();
  const out = await callModel([{ role: 'user', content: '只回复两个字：可用' }]);
  return {
    ok: true,
    ms: Date.now() - started,
    reply: (out.message?.content || '').slice(0, 60),
    model: cfg.model,
    baseUrl: cfg.baseUrl,
  };
}

