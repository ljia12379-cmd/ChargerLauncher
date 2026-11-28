/**
 * server.properties is read by two writers in practice:
 *   - this panel writes pure-ASCII with \uXXXX escapes (safe for every MC version)
 *   - Minecraft itself rewrites the file as UTF-8 (Java's Properties.store(Writer))
 * so the reader has to sniff which one it is looking at.
 */

import defaultFs from 'node:fs';

/** Pick UTF-8 when the bytes are valid UTF-8, otherwise fall back to ISO-8859-1. */
function decodeBuffer(buf) {
  const utf8 = buf.toString('utf8');
  return utf8.includes('\uFFFD') ? buf.toString('latin1') : utf8;
}

/** Single-pass decode of java.util.Properties escapes. */
function decodeValue(raw) {
  const s = String(raw);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = s[i + 1];
    if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) {
      out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16));
      i += 5;
    } else if (next === undefined) {
      out += '\\';
    } else {
      out += next === 't' ? '\t' : next === 'n' ? '\n' : next === 'r' ? '\r' : next;
      i += 1;
    }
  }
  return out;
}

/** Escape backslashes + non-ASCII so Java reads Chinese MOTDs byte-for-byte. */
function encodeValue(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/[^\x20-\x7E]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function parseProperties(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    out[trimmed.slice(0, eq).trim()] = decodeValue(trimmed.slice(eq + 1));
  }
  return out;
}

export function serializeProperties(obj) {
  const lines = [
    '#Minecraft server properties',
    `#${new Date().toUTCString()}`,
  ];
  for (const [k, v] of Object.entries(obj)) lines.push(`${k}=${encodeValue(v)}`);
  return lines.join('\n') + '\n';
}

export function readProperties(file, fsMod) {
  const fs = fsMod || defaultFs;
  try {
    return parseProperties(decodeBuffer(fs.readFileSync(file)));
  } catch {
    return {};
  }
}

/** Merge `patch` into the on-disk file, preserving unknown keys and comments. */
export function writeProperties(file, patch, fsMod) {
  const fs = fsMod || defaultFs;
  const current = readProperties(file, fs);
  const next = { ...current, ...patch };
  const tmp = file + '.tmp';
  // serializeProperties() escapes every non-ASCII char, so the result is ASCII
  // and byte-identical whether a reader treats the file as UTF-8 or latin1.
  fs.writeFileSync(tmp, serializeProperties(next), 'ascii');
  fs.renameSync(tmp, file);
  return next;
}

/** Every field this panel exposes, grouped for the settings UI. */
export const PROPERTY_SCHEMA = [
  {
    group: '基础',
    fields: [
      { key: 'motd', label: '服务器标语 (MOTD)', type: 'text', help: '在多人游戏列表里显示的名称，支持 § 颜色代码。' },
      { key: 'server-port', label: '服务端口', type: 'number', min: 1, max: 65535, help: '默认 25565。同一台机器上每个实例必须不同。' },
      { key: 'server-ip', label: '绑定 IP', type: 'text', help: '留空表示监听所有网卡。' },
      { key: 'max-players', label: '最大玩家数', type: 'number', min: 1, max: 2147483647 },
      { key: 'online-mode', label: '正版验证', type: 'boolean', help: '关闭后盗版客户端也能进入。' },
      { key: 'white-list', label: '白名单', type: 'boolean' },
      { key: 'enforce-whitelist', label: '强制白名单', type: 'boolean' },
    ],
  },
  {
    group: '玩法',
    fields: [
      { key: 'gamemode', label: '默认游戏模式', type: 'select', options: ['survival', 'creative', 'adventure', 'spectator'] },
      { key: 'difficulty', label: '难度', type: 'select', options: ['peaceful', 'easy', 'normal', 'hard'] },
      { key: 'hardcore', label: '极限模式', type: 'boolean' },
      { key: 'pvp', label: '允许 PVP', type: 'boolean' },
      { key: 'force-gamemode', label: '强制游戏模式', type: 'boolean' },
      { key: 'allow-flight', label: '允许飞行', type: 'boolean' },
      { key: 'allow-nether', label: '允许下界', type: 'boolean' },
      { key: 'spawn-monsters', label: '生成怪物', type: 'boolean' },
      { key: 'spawn-animals', label: '生成动物', type: 'boolean' },
      { key: 'spawn-npcs', label: '生成村民', type: 'boolean' },
      { key: 'generate-structures', label: '生成结构', type: 'boolean' },
      { key: 'level-type', label: '世界类型', type: 'text' },
      { key: 'level-seed', label: '世界种子', type: 'text' },
    ],
  },
  {
    group: '世界',
    fields: [
      { key: 'level-name', label: '世界文件夹', type: 'text' },
      { key: 'view-distance', label: '视距', type: 'number', min: 3, max: 32 },
      { key: 'simulation-distance', label: '模拟距离', type: 'number', min: 3, max: 32 },
      { key: 'max-world-size', label: '世界边界半径', type: 'number' },
      { key: 'spawn-protection', label: '出生点保护半径', type: 'number' },
      { key: 'enable-command-block', label: '启用命令方块', type: 'boolean' },
    ],
  },
  {
    group: '性能与网络',
    fields: [
      { key: 'network-compression-threshold', label: '网络压缩阈值', type: 'number', help: '-1 关闭，越大越省带宽但更吃 CPU。' },
      { key: 'entity-broadcast-range-percentage', label: '实体广播范围 %', type: 'number', min: 10, max: 1000 },
      { key: 'max-tick-time', label: '看门狗超时 (ms)', type: 'number' },
      { key: 'sync-chunk-writes', label: '同步区块写入', type: 'boolean' },
    ],
  },
  {
    group: '其他',
    fields: [
      { key: 'enable-rcon', label: '启用 RCON', type: 'boolean' },
      { key: 'rcon.port', label: 'RCON 端口', type: 'number' },
      { key: 'rcon.password', label: 'RCON 密码', type: 'text' },
      { key: 'enable-query', label: '启用 Query', type: 'boolean' },
      { key: 'query.port', label: 'Query 端口', type: 'number' },
      { key: 'enable-status', label: '在列表中显示状态', type: 'boolean' },
      { key: 'hide-online-players', label: '隐藏在线玩家', type: 'boolean' },
      { key: 'op-permission-level', label: 'OP 权限等级', type: 'number', min: 1, max: 4 },
      { key: 'player-idle-timeout', label: '挂机踢出 (分钟)', type: 'number' },
      { key: 'function-permission-level', label: '函数权限等级', type: 'number', min: 1, max: 4 },
    ],
  },
];
