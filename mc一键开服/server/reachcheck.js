/**
 * 公网可达性验证：从外部真的连一次，而不是只看路由器说「映射成功」。
 *
 * 这件事必须做，因为「SOAP 返回成功」和「外面真的能连上」是两件事：
 * 运营商封入站、双重 NAT、上级设备不放行 —— 都会让映射看起来成功但实际不通。
 */
import net from 'node:net';

const UA = 'mc-oneclick-server/1.0 (+local launcher)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getText(url, { timeoutMs = 12000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': UA, ...headers } });
    return { ok: res.ok, status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

/* ── 服务 A：check-host.net（多国节点，最可靠）───────────────── */

async function viaCheckHost(host, port) {
  const sub = await getText(
    `https://check-host.net/check-tcp?host=${encodeURIComponent(`${host}:${port}`)}&max_nodes=5`,
    { headers: { accept: 'application/json' } },
  );
  if (!sub.ok) return { service: 'check-host.net', error: `HTTP ${sub.status}` };

  let requestId;
  try {
    requestId = JSON.parse(sub.text).request_id;
  } catch {
    return { service: 'check-host.net', error: '返回内容不是 JSON' };
  }
  if (!requestId) return { service: 'check-host.net', error: '没有拿到检测 ID' };

  for (let i = 0; i < 14; i++) {
    await sleep(1800);
    let parsed;
    try {
      parsed = JSON.parse((await getText(`https://check-host.net/check-result/${requestId}`, { headers: { accept: 'application/json' } })).text);
    } catch {
      continue;
    }
    const entries = Object.entries(parsed || {});
    const settled = entries.filter(([, v]) => v !== null && v !== undefined);
    if (settled.length < Math.min(3, entries.length)) continue;

    const nodes = settled.map(([name, v]) => {
      const r = Array.isArray(v) ? v[0] : v;
      if (!r) return { name, ok: false, note: '无结果' };
      if (r.error) return { name, ok: false, note: r.error };
      return { name, ok: true, note: `连接成功 ${r.time ?? '?'}s` };
    });
    const okCount = nodes.filter((n) => n.ok).length;
    return { service: 'check-host.net', ok: okCount > 0, nodes, detail: `${okCount}/${nodes.length} 个节点连通` };
  }
  return { service: 'check-host.net', error: '检测超时' };
}

/* ── 服务 B：从外部 HTTP 服务反查（备用）─────────────────────── */

async function viaPortChecker(host, port) {
  // portchecker.io 的公开接口
  try {
    const res = await fetch('https://portchecker.io/api/v1/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': UA },
      body: JSON.stringify({ host, ports: [Number(port)] }),
    });
    if (!res.ok) return { service: 'portchecker.io', error: `HTTP ${res.status}` };
    const j = await res.json();
    const entry = Array.isArray(j) ? j[0] : j?.check?.[0] ?? j;
    const open = entry?.status === true || entry?.open === true || entry?.status === 'open';
    return { service: 'portchecker.io', ok: Boolean(open), detail: open ? '端口开放' : '端口关闭' };
  } catch (e) {
    return { service: 'portchecker.io', error: e.message };
  }
}

/**
 * 综合判断一个 host:port 从公网是否可达。
 * 多个服务交叉验证：只要有一个服务明确说「通」，就算通；
 * 全都明确说「不通」才算不通。全部服务都失败 → 结论不确定。
 */
export async function checkReachable(host, port, { services = ['check-host.net', 'portchecker.io'] } = {}) {
  const runners = {
    'check-host.net': () => viaCheckHost(host, port),
    'portchecker.io': () => viaPortChecker(host, port),
  };

  const picked = services.map((s) => runners[s]).filter(Boolean);
  const results = await Promise.all(
    picked.map((fn) =>
      fn().catch((err) => ({ service: '?', error: err.message })),
    ),
  );

  const definite = results.filter((r) => !r.error);
  const anyOk = definite.some((r) => r.ok);

  let verdict;
  if (anyOk) verdict = 'reachable';
  else if (definite.length) verdict = 'blocked';
  else verdict = 'unknown';

  return {
    host,
    port,
    verdict,
    reachable: verdict === 'reachable',
    results,
    message:
      verdict === 'reachable'
        ? '公网可以连上，地址可以发给朋友了。'
        : verdict === 'blocked'
          ? '外部连不上这个端口 —— 映射建好了，但流量没有真正到达本机。'
          : '检测服务都没响应，无法确定（不影响你直接让朋友试连）。',
  };
}

/* ── 本地端口是否真的有服务在监听（比端口扫描更快更准）─────── */

export function localListening(port, host = '127.0.0.1', timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    const done = (v) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

/** 本机公网出口是否支持 IPv6。 */
export async function hasPublicIpv6() {
  try {
    const r = await getText('https://v6.ident.me', { timeoutMs: 6000 });
    return r.ok && r.text.includes(':') ? r.text.trim() : null;
  } catch {
    return null;
  }
}
