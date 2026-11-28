/**
 * Forge 端到端测试：建服（含安装器）→ 启动 → 等 Done → 发指令 → 停止 → 清理。
 * 用法：node scripts/forge-e2e.mjs [panelUrl]
 */
const BASE = process.argv[2] || 'http://127.0.0.1:25602';
const PORT = 25666;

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
const line = (k, v) => console.log(`        ${String(k).padEnd(16)} ${v}`);

async function main() {
  console.log('\n=== Forge 端到端测试 ===\n');

  // 1. 类型列表里要有 forge
  const { types } = await api('GET', '/api/types');
  check('服务端类型包含 Forge', types.some((t) => t.id === 'forge'));
  line('全部类型', types.map((t) => t.name).join(' / '));

  // 2. 版本与构建
  const v = await api('GET', '/api/versions?type=forge');
  check('Forge 版本列表', (v.versions || []).length > 0, `${v.versions.length} 个 MC 版本`);
  check('列表里有 1.20.1', v.versions.includes('1.20.1'));

  const b = await api('GET', '/api/builds?type=forge&version=1.20.1');
  check('1.20.1 的 Forge 构建', (b.builds || []).length > 0, `${b.builds.length} 个`);
  const rec = b.builds.find((x) => x.channel === 'recommended');
  line('推荐版本', rec ? rec.id : '（无标记）');
  const target = rec || b.builds[0];
  check('需要 Java 17', b.java?.min === 17, `${b.java?.min}–${b.java?.max ?? '∞'} (${b.java?.label})`);

  // 3. 建服（这一步会真的跑安装器）
  console.log('\n▸ 创建 Forge 实例（下载 + 安装，通常 1–3 分钟）');
  const t0 = Date.now();
  const created = await api('POST', '/api/instances', {
    name: 'Forge 测试服',
    type: 'forge',
    version: '1.20.1',
    build: target.id,
    port: PORT,
    memoryMb: 2048,
    acceptEula: true,
    force: true,
  });
  const inst = created.instance;
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  check('创建成功', Boolean(inst?.id), `${inst.name} (${inst.id}) 用时 ${secs}s`);
  line('启动方式', inst.launch ? `${inst.launch.mode}  ${inst.launch.argsFile || inst.launch.jar || ''}` : '（未记录）');
  check('记录了启动入口', Boolean(inst.launch?.mode), inst.launch?.mode);

  // 4. 检查目录结构
  const files = await api('GET', `/api/instances/${inst.id}/files?path=.`);
  const names = files.entries.map((e) => e.name);
  check('存在 libraries/', names.includes('libraries'), names.slice(0, 8).join(', '));
  check('存在 mods/', names.includes('mods'));

  const libFiles = await api('GET', `/api/instances/${inst.id}/files?path=libraries/net/minecraftforge/forge`);
  check('libraries 里有 Forge 目录', libFiles.entries.length > 0, libFiles.entries.map((e) => e.name).join(', '));

  // 5. 启动
  console.log('\n▸ 启动 Forge 服务器');
  const t1 = Date.now();
  await api('POST', `/api/instances/${inst.id}/start`, {});
  let ready = false;
  let logCount = 0;
  while (Date.now() - t1 < 300000) {
    const { logs } = await api('GET', `/api/instances/${inst.id}/logs?limit=1200`);
    logCount = logs.length;
    if (logs.some((l) => /Done \([\d.]+s\)!/.test(l.line))) {
      ready = true;
      break;
    }
    if (logs.some((l) => /进程已退出/.test(l.line))) break;
    await sleep(2000);
  }
  check('Forge 服务器启动并输出 Done', ready, ready ? `${((Date.now() - t1) / 1000).toFixed(0)}s，${logCount} 行日志` : `超时，${logCount} 行日志`);

  const { logs } = await api('GET', `/api/instances/${inst.id}/logs?limit=1200`);
  const text = logs.map((l) => l.line).join('\n');
  check('日志里有 Forge 标识', /forge|Forge/i.test(text));
  const javaline = logs.find((l) => /Starting minecraft server version/.test(l.line));
  if (javaline) line('版本行', javaline.line.replace(/^\[[^\]]+\]\s*/, '').slice(0, 80));

  // 6. 指令
  if (ready) {
    await api('POST', `/api/instances/${inst.id}/command`, { command: 'forge tps' });
    await sleep(2500);
    const again = await api('GET', `/api/instances/${inst.id}/logs?limit=120`);
    check('可以执行 Forge 专属指令', again.logs.some((l) => /tps|dimension|Overall/i.test(l.line)), 'forge tps');
  }

  // 7. 停止
  console.log('\n▸ 停止');
  await api('POST', `/api/instances/${inst.id}/stop`, { force: false });
  const t2 = Date.now();
  let stopped = false;
  while (Date.now() - t2 < 90000) {
    const d = await api('GET', `/api/instances/${inst.id}`);
    if (d.instance.status === 'stopped') {
      stopped = true;
      break;
    }
    await sleep(1500);
  }
  check('已优雅停止', stopped);

  // 8. 清理
  await api('DELETE', `/api/instances/${inst.id}?files=1`);
  const after = await api('GET', '/api/instances');
  check('实例已删除', !after.instances.some((i) => i.id === inst.id));

  console.log(`\n=== 结果：${fail === 0 ? '全部通过 ✅' : fail + ' 项失败 ❌'} ===\n`);
  return finish(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('\n测试异常终止：', err.message);
  finish(2);
});
