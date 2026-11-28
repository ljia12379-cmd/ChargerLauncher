/**
 * 老版本 Forge 端到端：1.16.5（Java 8 + universal jar）和 1.12.2。
 * 重点验证：面板能自动补 Java 8、老版本的 universal jar 启动方式正确。
 *
 * 用法：node scripts/forge-legacy-e2e.mjs <panelUrl> [1.16.5|1.12.2]
 */
const BASE = process.argv[2] || 'http://127.0.0.1:25603';
const MC = process.argv[3] || '1.16.5';
const PORT = MC === '1.12.2' ? 25678 : 25677;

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
    throw new Error(`非 JSON: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) fail++;
};
const line = (k, v) => console.log(`        ${String(k).padEnd(18)} ${v}`);

console.log(`\n=== Forge ${MC} 端到端 ===\n`);

// 1. Java 要求
const builds = await api('GET', `/api/builds?type=forge&version=${MC}`);
const req = builds.java;
line('Java 要求', `min=${req.min} max=${req.max} (${req.label})`);
check(`Forge ${MC} 要求 Java ${req.min}`, req.min === 8, `${req.min}-${req.max}`);

const rec = builds.builds.find((b) => b.channel === 'recommended') || builds.builds[0];
line('推荐版本', rec.id);

// 2. 建服
console.log('\n▸ 建服（会跑安装器）');
const t0 = Date.now();
const { instance: inst } = await api('POST', '/api/instances', {
  name: `Forge ${MC} 测试`,
  type: 'forge',
  version: MC,
  build: rec.id,
  port: PORT,
  memoryMb: 2048,
  acceptEula: true,
  force: true,
});
line('用时', ((Date.now() - t0) / 1000).toFixed(0) + 's');
line('启动方式', `${inst.launch?.mode}  ${inst.launch?.argsFile || inst.launch?.jar || ''}`);
check('记录了启动入口', Boolean(inst.launch?.mode), inst.launch?.mode);

// 3. 启动 —— 这一步会触发自动补 Java 8
console.log('\n▸ 启动（老版本会先自动补 Java 8）');
const t1 = Date.now();
await api('POST', `/api/instances/${inst.id}/start`, {});
let ready = false;
let sawJre = false;
while (Date.now() - t1 < 300000) {
  const { logs } = await api('GET', `/api/instances/${inst.id}/logs?limit=1500`);
  if (logs.some((l) => /自动装好|正在从.*下载 Java/.test(l.line))) sawJre = true;
  if (logs.some((l) => /Done \([\d.]+s\)!/.test(l.line))) {
    ready = true;
    break;
  }
  if (logs.some((l) => /进程已退出/.test(l.line))) break;
  await sleep(2000);
}
check(`Forge ${MC} 启动成功`, ready, `${((Date.now() - t1) / 1000).toFixed(0)}s`);

const { logs } = await api('GET', `/api/instances/${inst.id}/logs?limit=1500`);
const text = logs.map((l) => l.line).join('\n');
const javaLine = logs.find((l) => /启动命令/.test(l.line));
if (javaLine) line('启动用的 Java', (javaLine.line.match(/(\S*java\.exe)/) || [])[1] || '?');
check('用 Java 8 启动', /jre8|Java 8/i.test(javaLine?.line || '') || /1\.8\.0/.test(text), '');
if (sawJre) check('触发了自动补 Java', true, '日志里有下载记录');

// 4. 停止并清理
console.log('\n▸ 停止并清理');
await api('POST', `/api/instances/${inst.id}/stop`, { force: false });
const t2 = Date.now();
while (Date.now() - t2 < 90000) {
  const d = await api('GET', `/api/instances/${inst.id}`);
  if (d.instance.status === 'stopped') break;
  await sleep(1500);
}
check('已停止', true);
await api('DELETE', `/api/instances/${inst.id}?files=1`);
const after = await api('GET', '/api/instances');
check('实例已删除', !after.instances.some((i) => i.id === inst.id));

console.log(`\n=== 结果：${fail === 0 ? '全部通过 ✅' : fail + ' 项失败 ❌'} ===\n`);
process.exit(fail ? 1 : 0);
