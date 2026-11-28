/**
 * 联机功能端到端测试（跑在独立面板端口上，不碰用户正在用的面板）。
 * 完整走一遍：诊断 → 开启 → 查看状态 → 关闭 → 确认路由器映射已清理。
 */
import { finish } from './_finish.mjs';

const BASE = process.argv[2] || 'http://127.0.0.1:25600';

const api = async (method, path, payload) => {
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
    throw new Error(`${method} ${path} → 非 JSON: ${text.slice(0, 160)}`);
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
};

let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail++;
};
const line = (k, v) => console.log(`        ${String(k).padEnd(18)} ${v}`);

async function main() {
  console.log('\n=== 联机功能端到端测试 ===\n');

  // 1. 诊断
  console.log('▸ 网络诊断');
  const d = await api('GET', '/api/connect/diagnose');
  check('诊断返回推荐路径', Boolean(d.recommended), d.recommended);
  line('公网 IP', d.wanIp || '-');
  line('双重 NAT', d.doubleNat ? '是' : '否');
  line('外层设备', d.upstreamRouterIp || d.upstreamRouter || '-');
  check('双重 NAT 时给出可操作步骤', !d.doubleNat || (d.steps || []).length >= 2, `${(d.steps || []).length} 步`);

  // 2. 挑一个正在运行的实例
  const { instances } = await api('GET', '/api/instances');
  const running = instances.filter((i) => i.status === 'running' || i.status === 'external');
  if (!running.length) {
    console.log('\n  没有正在运行的服务器 —— 诊断部分已通过，「开启/关闭映射」这几步跳过了。');
    console.log('  想跑完整流程：先在面板里启动任意一台服务器，再执行本脚本。');
    console.log(`\n=== 结果：${fail === 0 ? '诊断全部通过（开启流程已跳过）' : fail + ' 项失败'} ===\n`);
    return finish(fail ? 1 : 0);
  }
  const inst = running[0];
  line('测试实例', `${inst.name} (${inst.id}) 端口 ${inst.port}`);

  // 3. 初始状态
  console.log('\n▸ 初始状态');
  const s0 = await api('GET', `/api/instances/${inst.id}/connect`);
  check('状态接口可用', typeof s0.listening === 'boolean');
  line('本机在监听', s0.listening ? '是' : '否');
  line('已开启联机', s0.connect.enabled ? '是' : '否');
  line('局域网地址', s0.lan?.text || '-');

  // 4. 开启
  console.log('\n▸ 开启联机');
  let enabled = null;
  try {
    const res = await api('POST', `/api/instances/${inst.id}/connect`, { verify: true });
    enabled = res;
    check('开启成功', Boolean(res.connect?.enabled));
    line('对外地址', res.connect.address || '-');
    line('路由器', `${res.gateway.name} (${res.gateway.address})`);
    line('映射确认', res.connect.confirmed ? JSON.stringify(res.connect.confirmed) : '（路由器不支持回读）');
    line('公网验证', res.verification ? res.verification.verdict : '-');
    if (res.verification?.message) line('验证说明', res.verification.message);
    check(
      '双重 NAT 时如实报告不通',
      !d.doubleNat || res.verification?.reachable === false,
      d.doubleNat ? '已正确识别为不可达' : '（非双重 NAT，跳过）',
    );
  } catch (err) {
    check('开启成功', false, err.message);
  }

  // 5. 再查状态确认持久化
  if (enabled) {
    console.log('\n▸ 状态回读（确认已持久化）');
    const s1 = await api('GET', `/api/instances/${inst.id}/connect`);
    check('enabled 已持久化', s1.connect.enabled === true);
    check('address 已持久化', Boolean(s1.connect.address), s1.connect.address);
    check('路由器上映射仍然存在', s1.mappingAlive !== false, String(s1.mappingAlive));

    // 6. 自动开关
    console.log('\n▸ 自动联机开关');
    const a1 = await api('PUT', `/api/instances/${inst.id}/connect/auto`, { auto: true });
    check('打开 auto', a1.connect.auto === true);
    const a2 = await api('PUT', `/api/instances/${inst.id}/connect/auto`, { auto: false });
    check('关闭 auto', a2.connect.auto === false);

    // 7. 关闭
    console.log('\n▸ 关闭联机（应删除路由器映射）');
    const off = await api('DELETE', `/api/instances/${inst.id}/connect`);
    check('关闭成功', off.connect.enabled === false);
    check('路由器映射已删除', off.removed === true, off.removed ? '已清理' : '删除失败');
    const s2 = await api('GET', `/api/instances/${inst.id}/connect`);
    check('mappingAlive 变为 false', s2.mappingAlive === false, String(s2.mappingAlive));
  }

  console.log(`\n=== 结果：${fail === 0 ? '全部通过 ✅' : fail + ' 项失败 ❌'} ===\n`);
  return finish(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('\n测试异常终止：', err.message);
  finish(2);
});
