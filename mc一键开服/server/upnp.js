/**
 * UPnP IGD 端口映射 —— 零依赖，纯 Node。
 *
 * 流程：SSDP 组播发现网关 → 拉设备描述 XML → 找到 WANIPConnection 服务
 *      → SOAP AddPortMapping / DeletePortMapping / GetExternalIPAddress
 *
 * 面向的对象是非技术用户，所以每个失败路径都要给出人话解释，
 * 而不是把 SOAP fault code 原样抛出去。
 */
import dgram from 'node:dgram';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fetchJson } from './sources.js';

const run = promisify(execFile);

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

const SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
  'upnp:rootdevice',
];

/** UPnP 错误码 → 人话 */
const ERROR_TEXT = {
  401: '路由器拒绝了这次操作（Invalid Action）',
  402: '参数不被路由器接受（Invalid Args）',
  501: '路由器不支持这个操作（Action Failed）',
  606: '路由器不允许修改端口映射（可能被运营商锁定了）',
  714: '没有权限修改这条映射',
  715: '端口号不合法',
  716: '映射表已满，请先在路由器管理页删掉一些旧映射',
  718: '这个端口已经被路由器上另一条映射占用了',
  724: '路由器要求内外端口必须相同',
  725: '路由器只接受永久映射',
  726: '路由器要求远程主机不能为空',
  727: '路由器不允许外部端口固定',
  728: '路由器不支持静态端口映射',
  729: '路由器不允许内部客户端固定',
};

class UpnpError extends Error {
  constructor(code, message, raw) {
    super(message);
    this.name = 'UpnpError';
    this.code = code;
    this.raw = raw;
  }
}

/* ───────────────────────── 系统默认网关 ───────────────────────── */

/** 解析系统路由表，拿到本机真正的默认网关 IP（可能不止一个）。 */
export async function defaultGatewayIps() {
  const out = new Set();
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run('route', ['print', '-4'], { windowsHide: true, maxBuffer: 1 << 22 });
      for (const line of stdout.split(/\r?\n/)) {
        // 0.0.0.0          0.0.0.0      192.168.10.1     192.168.10.179     25
        const m = /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s/.exec(line);
        if (m && m[1] !== '0.0.0.0') out.add(m[1]);
      }
    } else {
      try {
        const { stdout } = await run('ip', ['route', 'show', 'default'], { maxBuffer: 1 << 20 });
        for (const m of stdout.matchAll(/default via (\d+\.\d+\.\d+\.\d+)/g)) out.add(m[1]);
      } catch {
        const { stdout } = await run('route', ['-n'], { maxBuffer: 1 << 20 });
        for (const m of stdout.matchAll(/^0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)/gm)) out.add(m[1]);
      }
    }
  } catch {
    /* 拿不到就走兜底逻辑 */
  }
  return [...out];
}

/* ───────────────────────── SSDP 发现 ───────────────────────── */

function discoverOnce(st, timeoutMs) {
  return new Promise((resolve) => {
    const found = [];
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      try {
        sock.close();
      } catch {
        /* ignore */
      }
      resolve(found);
    };

    sock.on('message', (buf, rinfo) => {
      const text = buf.toString('utf8');
      const location = /^LOCATION:\s*(\S+)/im.exec(text)?.[1];
      const server = /^SERVER:\s*(.+)$/im.exec(text)?.[1];
      const usn = /^USN:\s*(\S+)/im.exec(text)?.[1];
      if (location) found.push({ location: location.trim(), from: rinfo.address, server: server?.trim(), usn });
      // 已经拿到根设备就提前收工
      if (found.length >= 3) finish();
    });

    sock.on('error', finish);

    sock.bind(() => {
      try {
        sock.setBroadcast(true);
        sock.setMulticastTTL(2);
      } catch {
        /* ignore */
      }
      const msg = Buffer.from(
        'M-SEARCH * HTTP/1.1\r\n' +
          `HOST: ${SSDP_ADDR}:${SSDP_PORT}\r\n` +
          'MAN: "ssdp:discover"\r\n' +
          'MX: 2\r\n' +
          `ST: ${st}\r\n` +
          '\r\n',
      );
      try {
        sock.send(msg, 0, msg.length, SSDP_PORT, SSDP_ADDR);
      } catch {
        finish();
      }
    });

    setTimeout(finish, timeoutMs);
  });
}

/** 组播找网关，返回去重后的设备描述地址。 */
export async function discoverGateways({ timeoutMs = 2600 } = {}) {
  const batches = await Promise.all(SEARCH_TARGETS.map((st) => discoverOnce(st, timeoutMs)));
  const byLocation = new Map();
  for (const hit of batches.flat()) {
    if (!byLocation.has(hit.location)) byLocation.set(hit.location, hit);
  }
  return [...byLocation.values()];
}

/* ───────────────────────── 设备描述 ───────────────────────── */

function pickLocalIpFor(host) {
  const nics = os.networkInterfaces();
  const prefix = String(host).split('.').slice(0, 3).join('.');
  const all = [];

  for (const list of Object.values(nics)) {
    for (const a of list || []) {
      if (a.internal || a.family !== 'IPv4') continue;
      if (/^169\.254\./.test(a.address)) continue; // APIPA，没拿到 DHCP
      all.push(a.address);
      if (a.address.startsWith(prefix + '.')) return a.address;
    }
  }
  return all[0] || null;
}

async function fetchText(url, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'mc-oneclick-server/1.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function tag(xml, name) {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return m ? m[1].trim() : null;
}

/**
 * 解析设备描述，找出可用的 WAN 连接服务。
 * 返回 { location, friendlyName, modelName, serviceType, controlUrl, localIp, gateway }
 */
export async function describeGateway(hit) {
  const xml = await fetchText(hit.location);
  const friendlyName = tag(xml, 'friendlyName') || '';
  const modelName = tag(xml, 'modelName') || '';
  const urlBase = tag(xml, 'URLBase') || '';

  // 逐个 <service> 块找 WANIPConnection / WANPPPConnection
  const services = [...xml.matchAll(/<service>([\s\S]*?)<\/service>/gi)].map((m) => m[1]);
  const wan = services.find((s) => /WAN(IP|PPP)Connection:\d/i.test(tag(s, 'serviceType') || ''));
  if (!wan) return null;

  const serviceType = tag(wan, 'serviceType');
  const rawControl = tag(wan, 'controlURL');
  if (!serviceType || !rawControl) return null;

  const base = urlBase || hit.location;
  const controlUrl = new URL(rawControl, base).toString();

  return {
    location: hit.location,
    friendlyName,
    modelName,
    serviceType,
    controlUrl,
    localIp: pickLocalIpFor(hit.from),
    gateway: hit.from,
  };
}

/**
 * 发现并描述一个可用的 IGD。
 *
 * 关键点：一个网段上可能同时有好几台设备响应 SSDP（光猫 + 无线路由器 +
 * 中继节点都会），但只有**本机默认网关**那台才真的负责转发。挑错了会得到
 * 「映射建立成功但外面连不上」这种最难查的故障，所以这里优先选默认网关。
 */
export async function findGateway(opts = {}) {
  const hits = await discoverGateways(opts);
  if (!hits.length) return null;

  const defaultGws = new Set(await defaultGatewayIps().catch(() => []));
  const isDefault = (hit) => defaultGws.has(hit.from);

  // 默认网关优先，其他按响应顺序兜底
  const ordered = [...hits.filter(isDefault), ...hits.filter((h) => !isDefault(h))];

  let firstAny = null;
  for (const hit of ordered) {
    try {
      const gw = await describeGateway(hit);
      if (!gw) continue;
      gw.isDefaultGateway = isDefault(hit);
      if (gw.isDefaultGateway) return gw;
      if (!firstAny) firstAny = gw;
    } catch {
      /* 换下一个候选 */
    }
  }
  // 一个默认网关都没匹配上（比如路由表读不到）—— 退回第一个能用的
  return firstAny;
}

/* ───────────────────────── SOAP ───────────────────────── */

function soapBody(serviceType, action, args) {
  const inner = Object.entries(args)
    .map(([k, v]) => `<${k}>${String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</${k}>`)
    .join('');
  return (
    '<?xml version="1.0"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${serviceType}">${inner}</u:${action}></s:Body>` +
    '</s:Envelope>'
  );
}

async function soap(gw, action, args, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(gw.controlUrl, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'text/xml; charset="utf-8"',
        soapaction: `"${gw.serviceType}#${action}"`,
        'user-agent': 'mc-oneclick-server/1.0',
      },
      body: soapBody(gw.serviceType, action, args),
    });
  } catch (err) {
    clearTimeout(timer);
    throw new UpnpError(0, `路由器没有响应（${err.message}）`);
  }
  clearTimeout(timer);

  const text = await res.text();

  // SOAP Fault 通常以 HTTP 500 回来
  const code = /<errorCode>(\d+)<\/errorCode>/i.exec(text)?.[1];
  if (code) {
    const n = Number(code);
    throw new UpnpError(n, ERROR_TEXT[n] || `路由器返回错误码 ${n}`, text.slice(0, 400));
  }
  if (!res.ok) {
    throw new UpnpError(0, `路由器返回 HTTP ${res.status}`, text.slice(0, 400));
  }
  return text;
}

/* ───────────────────────── 对外 API ───────────────────────── */

export async function getExternalIp(gw) {
  const text = await soap(gw, 'GetExternalIPAddress', {});
  return tag(text, 'NewExternalIPAddress') || null;
}

export async function getStatusInfo(gw) {
  try {
    const text = await soap(gw, 'GetStatusInfo', {});
    return {
      status: tag(text, 'NewConnectionStatus'),
      uptime: Number(tag(text, 'NewUptime')) || null,
      lastError: tag(text, 'NewLastConnectionError'),
    };
  } catch {
    return null;
  }
}

/**
 * 添加一条端口映射。
 * 大部分路由器接受 LeaseDuration=0（永久），少数只认有限租约，
 * 所以 725 错误时自动改用 7 天租约重试一次。
 */
export async function addMapping(gw, { externalPort, internalPort, internalIp, protocol = 'TCP', description = 'MC One-Click Server', leaseDuration = 0 }) {
  const args = {
    NewRemoteHost: '',
    NewExternalPort: String(externalPort),
    NewProtocol: protocol,
    NewInternalPort: String(internalPort),
    NewInternalClient: internalIp,
    NewEnabled: '1',
    NewPortMappingDescription: description,
    NewLeaseDuration: String(leaseDuration),
  };

  try {
    await soap(gw, 'AddPortMapping', args);
  } catch (err) {
    if (err.code === 725 && leaseDuration === 0) {
      await soap(gw, 'AddPortMapping', { ...args, NewLeaseDuration: '604800' });
    } else if (err.code === 718) {
      // 端口已被占用 —— 先删掉同名/同端口的旧映射再试一次
      try {
        await soap(gw, 'DeletePortMapping', {
          NewRemoteHost: '',
          NewExternalPort: String(externalPort),
          NewProtocol: protocol,
        });
        await soap(gw, 'AddPortMapping', args);
      } catch {
        throw err;
      }
    } else {
      throw err;
    }
  }

  // 回读确认，别只信 SOAP 没报错
  const confirmed = await getSpecificMapping(gw, externalPort, protocol);
  return { ok: true, confirmed };
}

export async function deleteMapping(gw, { externalPort, protocol = 'TCP' }) {
  try {
    await soap(gw, 'DeletePortMapping', {
      NewRemoteHost: '',
      NewExternalPort: String(externalPort),
      NewProtocol: protocol,
    });
    return true;
  } catch (err) {
    if (err.code === 714) return true; // 本来就没有
    throw err;
  }
}

export async function getSpecificMapping(gw, externalPort, protocol = 'TCP') {
  try {
    const text = await soap(gw, 'GetSpecificPortMappingEntry', {
      NewRemoteHost: '',
      NewExternalPort: String(externalPort),
      NewProtocol: protocol,
    });
    return {
      internalPort: tag(text, 'NewInternalPort'),
      internalClient: tag(text, 'NewInternalClient'),
      description: tag(text, 'NewPortMappingDescription'),
      enabled: tag(text, 'NewEnabled') === '1',
      leaseDuration: Number(tag(text, 'NewLeaseDuration')) || 0,
    };
  } catch {
    return null;
  }
}

/** 列出路由器上已有的映射（最多 40 条，避免慢路由器上转太久）。 */
export async function listMappings(gw, limit = 40) {
  const out = [];
  for (let i = 0; i < limit; i++) {
    try {
      const text = await soap(
        gw,
        'GetGenericPortMappingEntry',
        { NewPortMappingIndex: String(i) },
        5000,
      );
      out.push({
        externalPort: tag(text, 'NewExternalPort'),
        internalPort: tag(text, 'NewInternalPort'),
        internalClient: tag(text, 'NewInternalClient'),
        protocol: tag(text, 'NewProtocol'),
        description: tag(text, 'NewPortMappingDescription'),
        enabled: tag(text, 'NewEnabled') === '1',
      });
    } catch (err) {
      // 713 = SpecifiedArrayIndexInvalid，表示到底了
      break;
    }
  }
  return out;
}

/* ───────────────────────── 综合诊断 ───────────────────────── */

/**
 * 一次完整的联网体检：适合哪种联机方式？
 * 返回 { verdict, wan, gateway, externalIp, ... }
 */
export async function diagnose({ timeoutMs = 2600 } = {}) {
  const result = {
    ok: false,
    wanIp: null,
    localIp: null,
    cgnat: false,
    ipv6: null,
    gateway: null,
    externalIp: null,
    mappingWorks: false,
    inboundReachable: null,
    verdict: 'unknown',
    message: '',
    hints: [],
  };

  // 1. 出口 IP 与 IPv6（并行，别串着等超时）
  const [ip4, ip6] = await Promise.all([publicIp(), publicIpv6().catch(() => null)]);
  result.wanIp = ip4;
  result.ipv6 = ip6;
  if (!result.wanIp) result.message = '连不上外网，没法判断公网地址。';

  // 2. IPv6
  try {
    const r = await fetchJson('https://api64.ipify.org?format=json', { ttlMs: 30000, timeoutMs: 8000 });
    if (r.ip && r.ip.includes(':')) result.ipv6 = r.ip;
  } catch {
    try {
      const t = await fetchText('https://v6.ident.me', 6000);
      if (t.includes(':')) result.ipv6 = t.trim();
    } catch {
      /* 没有就没有 */
    }
  }

  // 3. CGNAT 判定
  if (result.wanIp) {
    const p = result.wanIp.split('.').map(Number);
    if (p.length === 4) result.cgnat = p[0] === 100 && p[1] >= 64 && p[1] <= 127;
  }

  // 4. 找网关
  try {
    result.gateway = await findGateway({ timeoutMs });
  } catch {
    result.gateway = null;
  }

  if (result.gateway) {
    result.localIp = result.gateway.localIp;
    try {
      result.externalIp = await getExternalIp(result.gateway);
    } catch {
      /* 有些路由器不给读 */
    }
    result.mappingWorks = true;
  }

  // 5. 给结论
  if (result.cgnat) {
    result.verdict = 'cgnat';
    result.message = '你的宽带是运营商级 NAT（大内网），没有独立公网 IP，端口映射做不了。';
    result.hints.push('需要走第三方隧道服务（playit.gg / 樱花frp）才能让外面的人连进来。');
  } else if (!result.wanIp) {
    result.verdict = 'offline';
    result.message = '现在连不上外网，先检查一下网络。';
  } else if (result.mappingWorks) {
    result.verdict = 'upnp';
    result.ok = true;
    result.message = `有独立公网 IP（${result.wanIp}），路由器支持自动端口映射 —— 可以直接开服给朋友连。`;
    result.hints.push('面板会自动帮你把端口开到公网，不需要注册任何账号。');
  } else {
    result.verdict = 'manual';
    result.ok = true;
    result.message = `有独立公网 IP（${result.wanIp}），但路由器没开 UPnP，需要手动做一次端口映射。`;
    result.hints.push('登录路由器管理页，把外部端口转发到本机的服务端口即可。');
  }

  return result;
}

/* ───────────────────────── 公网地址 ───────────────────────── */

let publicIpCache = null;
let publicIpv6Cache = null;

/**
 * 竞速取第一个有效结果。
 * 不能用 Promise.all —— 那样会等最慢的那个源超时，墙内表现就是「转圈 40 秒」。
 */
function firstValid(tasks, isValid) {
  return new Promise((resolve) => {
    let pending = tasks.length;
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    if (!pending) return finish(null);
    for (const task of tasks) {
      Promise.resolve()
        .then(task)
        .then((v) => {
          if (isValid(v)) finish(v);
        })
        .catch(() => {})
        .finally(() => {
          if (--pending === 0) finish(null);
        });
    }
  });
}

const isV4 = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(s || '').trim());
const isV6 = (s) => typeof s === 'string' && s.includes(':') && /[0-9a-f]{2,}/i.test(s);

/**
 * 公网 IPv4 —— 六个源同时问，谁先答对用谁。
 * 结果缓存 60 秒，避免每次进「联机」页都重新问一遍。
 */
export async function publicIp({ force = false, perSourceMs = 5000 } = {}) {
  if (!force && publicIpCache && Date.now() - publicIpCache.at < 60_000) return publicIpCache.ip;

  const tasks = [
    async () => (await fetchJson('https://api.ipify.org?format=json', { ttlMs: 60000, timeoutMs: perSourceMs })).ip,
    async () => (await fetchText('https://ipv4.icanhazip.com', perSourceMs)).trim(),
    async () => (await fetchJson('https://ipinfo.io/json', { ttlMs: 60000, timeoutMs: perSourceMs })).ip,
    async () => (await fetchText('https://api.ip.sb/ip', perSourceMs)).trim(),
    async () => (await fetchText('https://ifconfig.me/ip', perSourceMs)).trim(),
    async () => {
      const t = await fetchText('https://myip.ipip.net', perSourceMs);
      return t.trim().replace(/^[^:：]*[:：]\s*/, '').split(/\s+/)[0];
    },
  ];

  const ip = await firstValid(tasks, isV4);
  if (ip) publicIpCache = { ip: String(ip).trim(), at: Date.now() };
  return ip ? String(ip).trim() : null;
}

/** 公网 IPv6（有的话）。 */
export async function publicIpv6({ perSourceMs = 5000 } = {}) {
  if (publicIpv6Cache && Date.now() - publicIpv6Cache.at < 60_000) return publicIpv6Cache.ip;

  const tasks = [
    async () => (await fetchJson('https://api64.ipify.org?format=json', { ttlMs: 60000, timeoutMs: perSourceMs })).ip,
    async () => (await fetchText('https://v6.ident.me', perSourceMs)).trim(),
    async () => (await fetchText('https://ipv6.icanhazip.com', perSourceMs)).trim(),
  ];

  const ip = await firstValid(tasks, isV6);
  if (ip) publicIpv6Cache = { ip, at: Date.now() };
  return ip || null;
}

export { UpnpError };
