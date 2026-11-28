/**
 * 实测：发现网关 → 读外部 IP → 加一条映射 → 回读确认 → 删掉。
 * 只碰一条临时映射（外部端口 25999），用完立刻删除。
 */
import { findGateway, getExternalIp, getStatusInfo, addMapping, getSpecificMapping, deleteMapping, listMappings, diagnose } from '../server/upnp.js';

const TEST_PORT = 25999;
const TEST_IP = '192.168.0.105';

const line = (k, v) => console.log(`  ${k.padEnd(20)} ${v}`);

console.log('\n=== UPnP 实测 ===\n');

console.log('▸ 综合诊断');
const d = await diagnose();
line('结论', d.verdict);
line('公网 IPv4', d.wanIp || '—');
line('CGNAT', d.cgnat ? '是' : '否');
line('IPv6', d.ipv6 || '无');
line('本机内网 IP', d.localIp || '—');
line('说明', d.message);

if (!d.gateway) {
  console.log('\n❌ 没发现可用网关，后面的测试跳过。\n');
  process.exit(0);
}

const gw = d.gateway;
console.log('\n▸ 网关详情');
line('设备', `${gw.friendlyName} ${gw.modelName}`.trim());
line('地址', gw.gateway);
line('描述文件', gw.location);
line('服务类型', gw.serviceType);
line('控制地址', gw.controlUrl);

console.log('\n▸ 读取路由器状态');
try {
  const ext = await getExternalIp(gw);
  line('路由器报告 WAN IP', ext || '（读不到）');
  line('与出口站一致', ext === d.wanIp ? '✅ 一致' : `⚠️ 不一致（出口站看到 ${d.wanIp}）`);
} catch (e) {
  line('GetExternalIPAddress', '失败：' + e.message);
}
try {
  const st = await getStatusInfo(gw);
  if (st) line('连接状态', `${st.status || '?'}（已连接 ${st.uptime || '?'} 秒）`);
} catch {
  /* 忽略 */
}

console.log('\n▸ 现有映射表（前 12 条）');
try {
  const list = await listMappings(gw, 12);
  if (!list.length) line('（空）', '路由器上没有已存在的映射');
  for (const m of list) {
    line(`${m.protocol} ${m.externalPort}`, `→ ${m.internalClient}:${m.internalPort}  "${m.description || ''}" ${m.enabled ? '' : '(已禁用)'}`);
  }
} catch (e) {
  line('读取失败', e.message);
}

console.log(`\n▸ 加一条测试映射  外部 ${TEST_PORT} → ${TEST_IP}:${TEST_PORT}`);
try {
  const res = await addMapping(gw, {
    externalPort: TEST_PORT,
    internalPort: TEST_PORT,
    internalIp: TEST_IP,
    protocol: 'TCP',
    description: 'MC-OneClick-Panel-Test',
  });
  line('AddPortMapping', '✅ 成功');
  line('回读确认', res.confirmed ? JSON.stringify(res.confirmed) : '（路由器不支持回读）');

  const back = await getSpecificMapping(gw, TEST_PORT, 'TCP');
  line('独立回读', back ? JSON.stringify(back) : '读不到');

  console.log(`\n▸ 删除测试映射`);
  await deleteMapping(gw, { externalPort: TEST_PORT, protocol: 'TCP' });
  const after = await getSpecificMapping(gw, TEST_PORT, 'TCP');
  line('删除后回读', after ? '⚠️ 还在' : '✅ 已清除');
} catch (e) {
  line('AddPortMapping', `❌ 失败：${e.message}`);
  if (e.code) line('错误码', String(e.code));
  if (e.raw) line('原始响应', e.raw.replace(/\s+/g, ' ').slice(0, 240));
}

console.log('\n=== 实测结束 ===\n');
