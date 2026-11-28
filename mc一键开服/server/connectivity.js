/**
 * 「联机」编排层：诊断 → 端口映射 → 公网验证 → 持久化。
 *
 * 目标是把「怎么让朋友连进来」这件事收敛成一个按钮。
 * 不同网络环境走不同路径，但用户不需要理解这些：
 *
 *   公网 IP + UPnP         → 自动映射，一步到位
 *   公网 IP + 双重 NAT     → 告诉用户在哪台设备上点哪一下（给出确切 IP）
 *   运营商大内网 (CGNAT)   → 只能用隧道
 *   IPv6 可用              → 直接给 IPv6 地址
 */
import os from 'node:os';
import { getInstance, upsertInstance, listInstances } from './store.js';
import { emit } from './bus.js';
import {
  findGateway, getExternalIp, addMapping, deleteMapping, getSpecificMapping,
  publicIp, diagnose as upnpDiagnose,
} from './upnp.js';
import { checkReachable, localListening } from './reachcheck.js';

/* ───────────────────── 工具 ───────────────────── */

const isPrivateV4 = (ip) => {
  const p = String(ip || '').split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n))) return false;
  return (
    p[0] === 10 ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
    p[0] === 127
  );
};

const isCgnat = (ip) => {
  const p = String(ip || '').split('.').map(Number);
  return p.length === 4 && p[0] === 100 && p[1] >= 64 && p[1] <= 127;
};

/** 外层设备的管理页是否在线（http/https 一起发，谁先通用谁，最多等 2 秒）。 */
async function upstreamResponds(ip) {
  const tryUrl = async (url) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    try {
      const res = await fetch(url, { signal: ctrl.signal, redirect: 'manual' });
      return res.status < 500 ? ip : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const results = await Promise.all([tryUrl(`http://${ip}/`), tryUrl(`https://${ip}/`)]);
  return results.some(Boolean);
}

/* ───────────────────── 诊断 ───────────────────── */

/**
 * 完整的联网能力诊断，给出「这台机器适合怎么联机」的明确结论。
 * 结果会被前端直接渲染成一张平铺直叙的卡片。
 */
export async function fullDiagnose() {
  const base = await upnpDiagnose();

  const out = {
    ...base,
    doubleNat: false,
    upstreamRouter: null,
    upstreamRouterIp: null,
    relayTarget: null,
    recommended: 'unknown',
    steps: [],
  };

  if (base.gateway) {
    // upnpDiagnose 已经读过路由器的 WAN IP 了，直接复用，不再多打一次 SOAP
    const routerWan = base.externalIp || (await getExternalIp(base.gateway).catch(() => null));
    out.routerWanIp = routerWan;

    // 路由器自己报的 WAN IP 是内网地址 → 上面还有一层 NAT
    if (routerWan && isPrivateV4(routerWan)) {
      out.doubleNat = true;
      out.relayTarget = routerWan;
      const guess = routerWan.split('.').slice(0, 3).join('.') + '.1';
      out.upstreamRouter = guess;
      out.upstreamRouterIp = (await upstreamResponds(guess)) ? guess : null;
    }
  }

  // 推荐路径
  if (out.ipv6) {
    out.recommended = 'ipv6';
    out.title = '可以直接用 IPv6 联机';
    out.message = `你有可用的公网 IPv6（${out.ipv6}），朋友用 IPv6 地址就能直连，不需要任何映射或第三方。`;
    out.steps = [
      { text: '把下面显示的 IPv6 地址发给朋友', done: true },
      { text: '注意：朋友那边也必须有 IPv6 才能连上', done: false },
    ];
  } else if (out.cgnat) {
    out.recommended = 'tunnel';
    out.title = '你的宽带来的是「大内网」地址';
    out.message = '运营商级 NAT（CGNAT）没有独立公网 IP，任何端口映射都做不了，只能走隧道服务。';
    out.steps = [{ text: '使用第三方隧道（playit.gg 之类的免费服务）', done: false }];
  } else if (out.doubleNat) {
    out.recommended = 'double-nat';
    out.title = '家里有两层路由器，需要在外层放行一次';
    out.message = `内层路由器（${out.gateway.gateway}）已经能自动开端口，但它的上级设备（${out.upstreamRouter || '外层路由器'}）也需要放行，这一层面板没法自动配置。`;
    out.steps = [
      {
        text: `在浏览器打开外层路由器管理页${out.upstreamRouter ? `：http://${out.upstreamRouter}` : ''}`,
        done: false,
        link: out.upstreamRouter ? `http://${out.upstreamRouter}` : null,
      },
      {
        text: `找到「DMZ 主机」或「端口映射 / 虚拟服务器」，把 ${out.relayTarget || '内层路由器的 WAN IP'} 设为 DMZ 主机`,
        done: false,
      },
      { text: '保存后回到面板点「重新检测」，通了就能用', done: false },
    ];
  } else if (out.gateway && out.wanIp) {
    out.recommended = 'upnp';
    out.title = '可以直接开服给朋友连';
    out.message = `有独立公网 IP（${out.wanIp}），路由器支持自动端口映射，面板点一下就配好了。`;
    out.steps = [{ text: '点下面的「开启联机」按钮', done: false }];
  } else if (out.wanIp) {
    out.recommended = 'manual';
    out.title = '有公网 IP，但路由器没开 UPnP';
    out.message = '需要在路由器管理页手动做一次端口映射，或者改用隧道服务。';
    out.steps = [
      {
        text: '打开路由器管理页',
        done: false,
        link: out.gateway ? `http://${out.gateway.gateway}` : null,
      },
      { text: '找到「端口映射 / 虚拟服务器」，把外部端口转发到本机', done: false },
    ];
  } else {
    out.recommended = 'offline';
    out.title = '现在连不上外网';
    out.message = '先检查一下网络连接。';
  }

  return out;
}

/* ───────────────────── 开启 / 关闭 ───────────────────── */

function connectState(rec) {
  return {
    enabled: false,
    auto: false,
    mode: null,
    externalPort: null,
    internalIp: null,
    address: null,
    verified: null,
    verifiedAt: null,
    lastCheck: null,
    error: null,
    ...(rec.connect || {}),
  };
}

function save(rec, patch) {
  const next = { ...rec, connect: { ...connectState(rec), ...patch } };
  upsertInstance(next);
  emit('connect', { id: rec.id, connect: next.connect });
  emit('instances', {});
  return next.connect;
}

/**
 * 给某个实例开启联机。
 * 会先确认服务器真的在监听，再做映射，最后从公网验证一次。
 */
export async function enable(instanceId, { verify = true } = {}) {
  const rec = getInstance(instanceId);
  if (!rec) throw Object.assign(new Error('实例不存在'), { status: 404 });

  // 1. 本地必须真的有服务在监听，否则映射出去也是空的
  const listening = await localListening(rec.port);
  if (!listening) {
    throw new Error(`端口 ${rec.port} 上还没有服务在监听 —— 请先启动服务器，再开启联机。`);
  }

  // 2. 网关
  const gw = await findGateway();
  if (!gw) {
    const d = await fullDiagnose();
    const err = new Error(
      d.doubleNat
        ? '路由器不支持自动端口映射，而且检测到家里有两层路由器 —— 请到「联机」页按提示在外层设备放行一次。'
        : '没有找到支持 UPnP 的路由器，没法自动开端口。可以改用隧道服务。',
    );
    err.status = 409;
    err.diagnose = d;
    throw err;
  }

  // 3. 用一个不冲突的外部端口（默认和内部一致）
  const externalPort = rec.port;
  let confirmed = null;

  // 先清掉同端口的旧映射：换了网络（或换了路由器）之后，旧映射指向的是旧内网 IP，
  // 不删掉就会一直往一台已经不在这个网段的机器上转发。删完再建，重开就是幂等的。
  try {
    await deleteMapping(gw, { externalPort, protocol: 'TCP' });
  } catch {
    /* 本来没有、或路由器不支持删除，都不影响新增 */
  }

  try {
    const res = await addMapping(gw, {
      externalPort,
      internalPort: rec.port,
      internalIp: gw.localIp,
      protocol: 'TCP',
      description: `MC-OneClick ${rec.name}`.slice(0, 60),
    });
    confirmed = res.confirmed;
  } catch (err) {
    throw new Error(`端口映射失败：${err.message}`);
  }

  // 路由器上报的 WAN 地址如果是内网地址，说明上面还有一层 NAT ——
  // 这时「朋友该连的地址」仍然是真实公网 IP，只是现在还不通。
  const routerWan = await getExternalIp(gw).catch(() => null);
  const routerWanIsPrivate = routerWan ? isPrivateV4(routerWan) : false;
  const wanIp = routerWan && !routerWanIsPrivate ? routerWan : await publicIp();
  const address = wanIp ? `${wanIp}:${externalPort}` : null;

  let verification = null;
  if (routerWanIsPrivate) {
    verification = {
      verdict: 'blocked',
      reachable: false,
      message: `路由器上报的上行地址是内网地址（${routerWan}），说明家里有两层路由器。地址已经算好了，但需要在外层设备上再放行一次才能真正连通。`,
      results: [],
    };
  } else if (verify && wanIp) {
    verification = await checkReachable(wanIp, externalPort);
  }

  const state = save(rec, {
    enabled: true,
    mode: 'upnp',
    externalPort,
    internalIp: gw.localIp,
    wanIp,
    address,
    gateway: gw.gateway,
    routerName: `${gw.friendlyName} ${gw.modelName}`.trim(),
    routerWanIp: routerWan,
    doubleNat: routerWanIsPrivate,
    confirmed,
    verified: verification ? verification.reachable : null,
    verifiedAt: Date.now(),
    lastCheck: verification,
    error: null,
  });

  return { connect: state, verification, gateway: { address: gw.gateway, name: gw.friendlyName } };
}

/** 关闭联机：删掉路由器上的映射。 */
export async function disable(instanceId) {
  const rec = getInstance(instanceId);
  if (!rec) throw Object.assign(new Error('实例不存在'), { status: 404 });
  const state = connectState(rec);

  let removed = false;
  if (state.enabled && state.externalPort) {
    try {
      const gw = await findGateway();
      if (gw) {
        await deleteMapping(gw, { externalPort: state.externalPort, protocol: 'TCP' });
        removed = true;
      }
    } catch (err) {
      // 删不掉也要把面板状态清掉，否则用户卡在「已开启」看着更糊涂
      state.error = `删除路由器映射失败：${err.message}`;
    }
  }

  const next = save(rec, {
    enabled: false,
    mode: null,
    externalPort: null,
    internalIp: null,
    address: null,
    gateway: null,
    routerName: null,
    routerWanIp: null,
    doubleNat: null,
    confirmed: null,
    verified: null,
    verifiedAt: null,
    lastCheck: null,
    error: state.error || null,
  });
  return { connect: next, removed };
}

/** 只重新验证，不动映射。 */
export async function reverify(instanceId) {
  const rec = getInstance(instanceId);
  if (!rec) throw Object.assign(new Error('实例不存在'), { status: 404 });
  const state = connectState(rec);
  if (!state.enabled || !state.externalPort) throw new Error('还没有开启联机');

  const gw = await findGateway().catch(() => null);
  const wanIp = (state.wanIp && !isPrivateV4(state.wanIp) ? state.wanIp : null) || (gw ? await getExternalIp(gw).catch(() => null) : null) || (await publicIp());

  const listening = await localListening(rec.port);
  const verification = wanIp && !isPrivateV4(wanIp)
    ? await checkReachable(wanIp, state.externalPort)
    : { verdict: 'blocked', reachable: false, message: '拿不到公网 IP，或路由器上报的是内网地址。', results: [] };

  const next = save(rec, {
    wanIp,
    address: wanIp ? `${wanIp}:${state.externalPort}` : state.address,
    verified: verification.reachable,
    verifiedAt: Date.now(),
    lastCheck: { ...verification, listening },
    error: listening ? null : '本机端口上没有服务在监听，服务器可能已经停了。',
  });
  return { connect: next, verification, listening };
}

/** 当前的联机状态（含是否监听、是否过期）。 */
export async function status(instanceId) {
  const rec = getInstance(instanceId);
  if (!rec) throw Object.assign(new Error('实例不存在'), { status: 404 });
  const state = connectState(rec);
  const listening = await localListening(rec.port);
  const lan = lanAddressPort(rec.port);

  // mappingAlive: true=路由器上映射还在 / false=没有映射 / null=查询失败
  let mappingAlive = false;
  if (state.enabled && state.externalPort) {
    try {
      const gw = await findGateway();
      mappingAlive = gw ? Boolean(await getSpecificMapping(gw, state.externalPort, 'TCP')) : null;
    } catch {
      mappingAlive = null;
    }
  }

  // 换网络 / 换路由器之后，保存的内网地址就对不上了 ——
  // 这时候映射会一直往旧地址转发，表现为「显示已开启但谁也连不上」。
  const stale = Boolean(state.enabled && state.internalIp && lan && state.internalIp !== lan.address);

  return { connect: state, listening, mappingAlive, lan, stale };
}

/** 切换「服务器启动时自动开联机」。 */
export function setAuto(instanceId, auto) {
  const rec = getInstance(instanceId);
  if (!rec) throw Object.assign(new Error('实例不存在'), { status: 404 });
  return save(rec, { auto: Boolean(auto) });
}

/** 当前的内网地址（取第一个能用的 IPv4，跳过 VMware/APIPA 之类的虚拟网卡）。 */
export function lanAddressPort(port) {
  const nics = os.networkInterfaces();
  const candidates = [];
  for (const [name, list] of Object.entries(nics)) {
    for (const a of list || []) {
      if (a.internal || a.family !== 'IPv4') continue;
      if (/^169\.254\./.test(a.address)) continue;
      candidates.push({ name, address: a.address });
    }
  }
  // 优先无线/以太网这类真实网卡，把 VMware / VirtualBox 排到后面
  const real = candidates.find((c) => !/vmware|virtualbox|hyper-v|loopback|vethernet/i.test(c.name));
  const pick = real || candidates[0];
  return pick ? { address: pick.address, port, text: `${pick.address}:${port}`, adapter: pick.name } : null;
}

/** 服务器启动后自动恢复映射（如果用户开了自动联机）。 */
export async function autoEnableIfNeeded(instanceId) {
  const rec = getInstance(instanceId);
  if (!rec) return null;
  const state = connectState(rec);
  if (!state.auto) return null;
  try {
    // 等端口起来
    for (let i = 0; i < 40; i++) {
      if (await localListening(rec.port)) break;
      await new Promise((r) => setTimeout(r, 3000));
    }
    return await enable(instanceId, { verify: false });
  } catch {
    return null;
  }
}

/** 面板启动时把所有已开启的联机映射对一遍，顺手清理失效的。 */
export async function reconcileAll() {
  const results = [];
  for (const rec of listInstances()) {
    const state = connectState(rec);
    if (!state.enabled || !state.externalPort) continue;
    try {
      const listening = await localListening(rec.port);
      results.push({ id: rec.id, listening, address: state.address });
    } catch {
      /* ignore */
    }
  }
  return results;
}

export { connectState };
