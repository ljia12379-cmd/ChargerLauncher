/**
 * 隧道管理器测试。
 *
 * 用 node.exe 当「客户端程序」、脚本当它的参数，完整走一遍：
 * 启动 → 状态机 → 日志接管 → 停止。
 * 这样不需要真的注册服务商账号，也能验证进程生命周期和解析逻辑。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getInstance, listInstances } from '../server/store.js';
import * as T from '../server/tunnel.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, 'fake-tunnel-client.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const line = (k, v) => console.log(`  ${String(k).padEnd(20)} ${v}`);

let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail++;
};

async function main() {
  console.log('\n=== 隧道管理器测试 ===\n');

  const instances = listInstances();
  if (!instances.length) {
    console.log('  没有实例，无法测试。');
    process.exit(0);
  }
  const inst = instances[0];

  console.log('▸ 服务商列表');
  const providers = T.providerList();
  check('返回了服务商', providers.length >= 5, providers.map((p) => p.id).join(', '));
  check('包含「已有客户端」模式', providers.some((p) => p.id === 'own-client'));

  console.log('\n▸ 初始状态');
  const s0 = T.status(inst.id);
  check('未运行', s0.running === false, `status=${s0.status}`);

  console.log('\n▸ 参数校验');
  try {
    await T.start(inst.id, { provider: 'own-client', exePath: 'C:\\不存在的\\frpc.exe', args: '', address: 'x:1' });
    check('不存在的路径被拒绝', false);
  } catch (err) {
    check('不存在的路径被拒绝', /找不到这个文件/.test(err.message), err.message);
  }
  try {
    await T.start(inst.id, { provider: 'own-client', exePath: process.execPath, args: '', address: '' });
    check('缺少公网地址被拒绝', false);
  } catch (err) {
    check('缺少公网地址被拒绝', /公网地址/.test(err.message), err.message);
  }
  try {
    await T.start(inst.id, { provider: 'custom', serverAddr: '', serverPort: '' });
    check('frp 缺少节点信息被拒绝', false);
  } catch (err) {
    check('frp 缺少节点信息被拒绝', /服务器地址/.test(err.message), err.message);
  }
  try {
    await T.start(inst.id, { provider: 'sakura', exePath: '', args: '', address: '' });
    check('樱花（已有客户端模式）缺少 exe 路径被拒绝', false);
  } catch (err) {
    check('樱花（已有客户端模式）缺少 exe 路径被拒绝', /客户端程序路径/.test(err.message), err.message);
  }

  console.log('\n▸ 启动（已有客户端模式）');
  const res = await T.start(inst.id, {
    provider: 'own-client',
    exePath: process.execPath,
    args: `"${FAKE}"`,
    address: 'cn-test-1.example.com:25565',
  });
  line('status', res.status);
  line('address', res.address);
  check('状态为 running', res.status === 'running', res.status);
  check('地址正确', res.address === 'cn-test-1.example.com:25565');

  console.log('\n▸ 日志接管');
  await sleep(1200);
  const st = T.status(inst.id);
  const text = st.logs.map((l) => l.line).join('\n');
  check('拿到了客户端输出', st.logs.length > 0, `${st.logs.length} 行`);
  check('识别出 start proxy success', /start proxy success/.test(text));
  line('样例日志', st.logs[0]?.line || '-');

  console.log('\n▸ 重复启动应被拒绝');
  try {
    await T.start(inst.id, { provider: 'own-client', exePath: process.execPath, args: `"${FAKE}"`, address: 'x:1' });
    check('重复启动被拒绝', false);
  } catch (err) {
    check('重复启动被拒绝', /已经在运行/.test(err.message), err.message);
  }

  console.log('\n▸ 停止');
  const stopped = T.stop(inst.id);
  check('stop 返回 true', stopped === true);
  await sleep(900);
  const s2 = T.status(inst.id);
  check('状态已停止', s2.running === false && s2.status !== 'running', `status=${s2.status}`);

  console.log('\n▸ 没有客户端时的拒绝');
  try {
    await T.start(inst.id, { provider: 'nope' });
    check('未知服务商被拒绝', false);
  } catch (err) {
    check('未知服务商被拒绝', /未知的隧道服务商/.test(err.message), err.message);
  }

  T.stopAll();
  console.log(`\n=== 结果：${fail === 0 ? '全部通过 ✅' : fail + ' 项失败 ❌'} ===\n`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('测试异常：', err);
  process.exit(2);
});
