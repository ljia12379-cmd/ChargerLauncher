/**
 * 用亚洲节点复测可达性。
 * 之前的测试节点全在欧美，对中国联通家宽可能不具代表性 ——
 * 如果亚洲（尤其香港）节点能连上，说明中国朋友其实连得进来。
 */
import { findGateway, addMapping, deleteMapping, publicIp, getExternalIp } from '../server/upnp.js';

const PORT = 25565;
const ASIA = ['hk1', 'jp1', 'sg1', 'vn1', 'in1'];
const line = (k, v) => console.log(`  ${String(k).padEnd(26)} ${v}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function checkFrom(host, port, nodes) {
  const params = new URLSearchParams({ host: `${host}:${port}`, max_nodes: String(nodes.length) });
  for (const n of nodes) params.append('node', `${n}.node.check-host.net`);

  const sub = await fetch(`https://check-host.net/check-tcp?${params}`, {
    headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 mc-oneclick' },
  });
  if (!sub.ok) return { error: `提交失败 HTTP ${sub.status}` };
  const { request_id: rid } = await sub.json();
  if (!rid) return { error: '无 request_id' };

  for (let i = 0; i < 15; i++) {
    await sleep(1800);
    const r = await fetch(`https://check-host.net/check-result/${rid}`, {
      headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 mc-oneclick' },
    });
    const j = await r.json();
    const entries = Object.entries(j || {});
    const settled = entries.filter(([, v]) => v !== null && v !== undefined);
    if (settled.length < entries.length) continue;
    return {
      nodes: settled.map(([name, v]) => {
        const x = Array.isArray(v) ? v[0] : v;
        const short = name.split('.')[0];
        if (!x) return { name: short, ok: false, note: '无结果' };
        if (x.error) return { name: short, ok: false, note: x.error };
        return { name: short, ok: true, note: `连接成功 ${x.time ?? '?'}s` };
      }),
    };
  }
  return { error: '检测超时' };
}

console.log('\n=== 亚洲节点可达性复测 ===\n');

// 取两个不同的公网出口 IP 都试一遍
const ipA = await publicIp();
const gw = await findGateway();
const ipB = gw ? await getExternalIp(gw).catch(() => null) : null;

line('出口站看到的 IP', ipA || '-');
line('路由器上报 WAN', ipB || '-');
line('本机内网 IP', gw?.localIp || '-');
line('测试端口', String(PORT) + '（你的服务器正在监听）');

let mapped = false;
try {
  if (!gw) throw new Error('没找到 UPnP 网关');
  await addMapping(gw, {
    externalPort: PORT,
    internalPort: PORT,
    internalIp: gw.localIp,
    protocol: 'TCP',
    description: 'MC-Asia-Reachability-Test',
  });
  mapped = true;
  line('UPnP 映射', '已建立');
  console.log('');

  for (const ip of [...new Set([ipA, ipB].filter(Boolean))]) {
    console.log(`▸ 测试 ${ip}:${PORT}`);
    const res = await checkFrom(ip, PORT, ASIA);
    if (res.error) {
      line('  结果', res.error);
    } else {
      for (const n of res.nodes) line(`  ${n.name}`, `${n.ok ? '✅' : '❌'} ${n.note}`);
      const ok = res.nodes.filter((n) => n.ok).length;
      line('  小结', `${ok}/${res.nodes.length} 个亚洲节点连通`);
    }
    console.log('');
  }
} catch (e) {
  line('失败', e.message);
} finally {
  if (mapped && gw) {
    try {
      await deleteMapping(gw, { externalPort: PORT, protocol: 'TCP' });
      line('清理', '✅ 测试映射已删除');
    } catch (e) {
      line('清理', '⚠️ ' + e.message);
    }
  }
}

console.log('\n=== 复测结束 ===\n');
