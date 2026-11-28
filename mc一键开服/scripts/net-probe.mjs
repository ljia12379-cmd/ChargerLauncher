/**
 * 只读网络环境诊断：判断这台机器适合哪种联机方案。
 * 不改任何配置，不发任何写操作，只做探测。
 */
import dgram from 'node:dgram';
import os from 'node:os';

const out = (k, v) => console.log(`${k.padEnd(22)} ${v}`);

async function get(url, ms = 6000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { signal: c.signal });
    return r.ok ? (await r.text()).trim() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/* ── 1. 本机网卡 ───────────────────────────────────────────── */
const nics = os.networkInterfaces();
const v4 = [];
const v6global = [];
const v6link = [];

for (const [name, addrs] of Object.entries(nics)) {
  for (const a of addrs || []) {
    if (a.internal) continue;
    if (a.family === 'IPv4') v4.push({ name, addr: a.address, mac: a.mac });
    else if (a.family === 'IPv6') {
      if (/^fe80:/i.test(a.address)) v6link.push({ name, addr: a.address });
      else v6global.push({ name, addr: a.address });
    }
  }
}

console.log('\n=== 1. 本机地址 ===');
out('内网 IPv4', v4.map((x) => `${x.addr} (${x.name})`).join(', ') || '无');
out('全局 IPv6', v6global.map((x) => `${x.addr} (${x.name})`).join(', ') || '无');
out('链路本地 IPv6', v6link.length ? `${v6link.length} 个` : '无');

/* ── 2. 出口公网地址 ───────────────────────────────────────── */
console.log('\n=== 2. 出口公网地址 ===');
const pub4 = await get('https://api.ipify.org');
const pub4b = await get('https://ipv4.icanhazip.com');
const pub6 = await get('https://api64.ipify.org');
const pub6b = await get('https://v6.ident.me');

out('公网 IPv4', pub4 || pub4b || '获取失败');
out('公网 IPv6', pub6 && pub6.includes(':') ? pub6 : pub6b || '无 / 不可用');
out('纯 IPv4 出口站', pub4b || '不可达');
out('纯 IPv6 出口站', pub6b || '不可达');

/* ── 3. NAT 类型判定 ───────────────────────────────────────── */
console.log('\n=== 3. NAT 判定 ===');

const isCgnat = (ip) => {
  const p = String(ip).split('.').map(Number);
  if (p.length !== 4) return false;
  // 100.64.0.0/10  —— RFC 6598 运营商级 NAT
  return p[0] === 100 && p[1] >= 64 && p[1] <= 127;
};
const isPrivate = (ip) => {
  const p = String(ip).split('.').map(Number);
  if (p.length !== 4) return false;
  return (
    p[0] === 10 ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) ||
    (p[0] === 127) ||
    (p[0] === 169 && p[1] === 254)
  );
};

const wan = pub4 || pub4b;
if (!wan) {
  out('结论', '无法取得公网 IPv4（可能没网/被墙/仅 IPv6）');
} else if (isCgnat(wan)) {
  out('公网 IPv4', `${wan}  ← 运营商级 NAT (CGNAT)`);
  out('结论', '❌ 没有独立公网 IPv4，端口映射/UPnP 一定失败');
} else if (isPrivate(wan)) {
  out('结论', '出口也是内网地址，网络结构特殊');
} else {
  const match = v4.find((x) => x.addr === wan);
  if (match) {
    out('结论', `✅ 公网 IPv4 直接落在本机网卡上（${match.name}），无需穿透`);
  } else {
    out('结论', `⚠️ 有公网 IPv4 (${wan})，但在路由器后面 → UPnP/端口映射可用`);
  }
}

/* ── 4. 路由器 UPnP / IGD 探测（SSDP M-SEARCH）─────────────── */
console.log('\n=== 4. 路由器 UPnP (SSDP 探测) ===');

function ssdpProbe(timeoutMs = 4000) {
  return new Promise((resolve) => {
    const found = [];
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const msg = Buffer.from(
      'M-SEARCH * HTTP/1.1\r\n' +
        'HOST: 239.255.255.250:1900\r\n' +
        'MAN: "ssdp:discover"\r\n' +
        'MX: 2\r\n' +
        'ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n' +
        '\r\n',
    );

    sock.on('message', (buf, rinfo) => {
      const text = buf.toString('utf8');
      const loc = /LOCATION:\s*(\S+)/i.exec(text)?.[1];
      if (loc) found.push({ from: rinfo.address, location: loc });
    });
    sock.on('error', () => {
      try { sock.close(); } catch {}
      resolve(found);
    });

    sock.bind(() => {
      try {
        sock.setBroadcast(true);
        sock.send(msg, 0, msg.length, 1900, '239.255.255.250');
      } catch {}
    });

    setTimeout(() => {
      try { sock.close(); } catch {}
      resolve(found);
    }, timeoutMs);
  });
}

const igd = await ssdpProbe();
if (igd.length) {
  for (const d of igd) out('发现 IGD', `${d.from}  ${d.location}`);
  // 拉一下设备描述的 friendlyName
  try {
    const xml = await get(igd[0].location, 5000);
    const name = /<friendlyName>([^<]+)</i.exec(xml || '')?.[1];
    const model = /<modelName>([^<]+)</i.exec(xml || '')?.[1];
    if (name || model) out('路由器型号', `${name || ''} ${model || ''}`.trim());
    const hasWan = /WANIPConnection|WANPPPConnection/i.test(xml || '');
    out('支持端口映射', hasWan ? '✅ 是（有 WANIPConnection 服务）' : '❓ 设备描述里没看到 WAN 服务');
  } catch {
    out('设备描述', '拉取失败');
  }
} else {
  out('发现 IGD', '❌ 无响应（UPnP 关闭，或路由器不支持）');
}

/* ── 5. 关键端口本机占用 ───────────────────────────────────── */
console.log('\n=== 5. 参考 ===');
out('操作系统', `${os.platform()} ${os.release()}`);
out('主机名', os.hostname());

console.log('\n诊断结束。\n');
