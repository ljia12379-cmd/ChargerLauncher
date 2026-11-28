/**
 * 端到端自检：真实创建 → 启动 → 等就绪 → 发指令 → 停止 → 清理
 * 用法：node scripts/e2e.mjs [panelUrl]
 */
const BASE = process.argv[2] || 'http://127.0.0.1:25580';

const api = async (method, path, payload) => {
  const res = await fetch(BASE + path, {
    method,
    headers: payload ? { 'content-type': 'application/json' } : undefined,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${method} ${path} → 非 JSON：${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${data.error || ''}`);
  return data;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('·', ...a);

let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};

async function main() {
  console.log('\n=== MC 一键开服 · 端到端自检 ===\n');

  // 1. 基础接口
  const health = await api('GET', '/api/health');
  check('面板存活', health.ok === true, `v${health.version}`);

  const sys = await api('GET', '/api/system');
  check('检测到 Java', (sys.javas || []).length > 0, (sys.javas || []).map((j) => `Java ${j.major} ${j.vendor}`).join(', '));

  const types = await api('GET', '/api/types');
  check('服务端类型列表', (types.types || []).length >= 5, types.types.map((t) => t.name).join(' / '));

  // 2. 版本解析（每个类型）
  for (const t of ['paper', 'vanilla', 'purpur', 'fabric']) {
    try {
      const v = await api('GET', `/api/versions?type=${t}`);
      check(`版本列表 ${t}`, (v.versions || []).length > 0, `${v.versions.length} 个，最新 ${v.versions[0]}`);
    } catch (err) {
      check(`版本列表 ${t}`, false, err.message);
    }
  }

  // 3. 下载地址解析，但不真正下载
  const resolved = await api('GET', '/api/resolve?type=paper&version=1.21.4');
  check('Paper 下载地址解析', String(resolved.url).startsWith('https://'), resolved.fileName);

  // 4. 端口占用检测
  let portBusy = false;
  try {
    await api('POST', '/api/instances', { name: '端口占用测试', type: 'paper', version: '1.21.4', port: 25580 });
  } catch (err) {
    portBusy = /占用/.test(err.message);
  }
  check('端口冲突检测', portBusy, '25580 已被面板本身占用');

  // 5. 真实创建
  const port = 25655;
  log('创建真实 Paper 1.21.4 实例（会下载约 50 MB 核心）…');
  const started = Date.now();
  const created = await api('POST', '/api/instances', {
    name: '自检服务器',
    type: 'paper',
    version: '1.21.4',
    port,
    memoryMb: 2048,
    acceptEula: true,
    force: true,
  });
  const inst = created.instance;
  check('创建实例', !!inst?.id, `${inst.name} (${inst.id}) 用时 ${((Date.now() - started) / 1000).toFixed(1)}s`);

  const list = await api('GET', '/api/instances');
  check('实例出现在列表里', list.instances.some((i) => i.id === inst.id));
  check('server.properties 回读', list.instances.find((i) => i.id === inst.id).maxPlayers === 20);

  // 6. 配置读写
  const props = await api('GET', `/api/instances/${inst.id}/properties`);
  check('配置 schema', (props.schema || []).length >= 4, `${props.schema.length} 个分组`);
  await api('PUT', `/api/instances/${inst.id}/properties`, { motd: '自检 · 中文 MOTD', difficulty: 'normal', 'max-players': '13' });
  const after = await api('GET', `/api/instances/${inst.id}/properties`);
  check('中文 MOTD 往返', after.values.motd === '自检 · 中文 MOTD', JSON.stringify(after.values.motd));
  check('数值配置写入', after.values['max-players'] === '13');

  // 7. 文件浏览
  const files = await api('GET', `/api/instances/${inst.id}/files?path=.`);
  const names = files.entries.map((e) => e.name);
  check('文件列表', names.includes('eula.txt') && names.includes('server.properties'), names.join(', '));
  const eula = await api('GET', `/api/instances/${inst.id}/file?path=eula.txt`);
  check('EULA 已写入', /eula\s*=\s*true/i.test(eula.content));

  // 8. 路径穿越防护
  let blocked = false;
  try {
    await api('GET', `/api/instances/${inst.id}/file?path=../../registry.json`);
  } catch {
    blocked = true;
  }
  check('路径穿越被拦截', blocked);

  // 9. 启动并等待就绪
  log('启动服务器，等待 "Done" 日志…');
  await api('POST', `/api/instances/${inst.id}/start`, {});
  const t0 = Date.now();
  let ready = false;
  let lastCount = 0;
  while (Date.now() - t0 < 180000) {
    const { logs } = await api('GET', `/api/instances/${inst.id}/logs?limit=800`);
    lastCount = logs.length;
    if (logs.some((l) => /Done \([\d.]+s\)!/.test(l.line))) {
      ready = true;
      break;
    }
    if (logs.some((l) => /进程已退出/.test(l.line))) break;
    await sleep(1500);
  }
  check('服务器启动并输出 Done', ready, ready ? `${((Date.now() - t0) / 1000).toFixed(1)}s 就绪，${lastCount} 行日志` : `超时，最后 ${lastCount} 行日志`);

  const detail = await api('GET', `/api/instances/${inst.id}`);
  check('状态变为 running', detail.instance.status === 'running', detail.instance.status);

  // 10. 配置生效验证
  const { logs } = await api('GET', `/api/instances/${inst.id}/logs?limit=800`);
  check('端口生效', logs.some((l) => l.line.includes(`Starting Minecraft server on *:${port}`) || l.line.includes(`:${port}`)), `监听 ${port}`);

  // 11. 发送指令
  await api('POST', `/api/instances/${inst.id}/command`, { command: 'list' });
  await sleep(1500);
  const after2 = await api('GET', `/api/instances/${inst.id}/logs?limit=200`);
  check('指令被执行', after2.logs.some((l) => /There are 0 of a max of 13 players online/.test(l.line)), 'list 返回了新的 max-players=13');

  // 12. 备份
  log('生成备份…');
  const bak = await api('POST', `/api/instances/${inst.id}/backups`, { note: 'e2e 测试' });
  check('备份生成', bak.backup.size > 1000, `${bak.backup.file} (${(bak.backup.size / 1024 / 1024).toFixed(1)} MB)`);
  const baks = await api('GET', `/api/instances/${inst.id}/backups`);
  check('备份可列出', baks.backups.length === 1);

  // 13. 停止
  log('优雅停止…');
  await api('POST', `/api/instances/${inst.id}/stop`, { force: false });
  const t1 = Date.now();
  let stopped = false;
  while (Date.now() - t1 < 60000) {
    const d = await api('GET', `/api/instances/${inst.id}`);
    if (d.instance.status === 'stopped') {
      stopped = true;
      break;
    }
    await sleep(1000);
  }
  check('服务器已停止', stopped);

  const finalLogs = await api('GET', `/api/instances/${inst.id}/logs?limit=60`);
  check('世界已保存', finalLogs.logs.some((l) => /Saving worlds|All dimensions are saved/.test(l.line)));

  // 14. 清理
  await api('DELETE', `/api/instances/${inst.id}/backups?file=${encodeURIComponent(bak.backup.file)}`);
  await api('DELETE', `/api/instances/${inst.id}?files=1`);
  const after3 = await api('GET', '/api/instances');
  check('实例已删除', !after3.instances.some((i) => i.id === inst.id));

  console.log(`\n=== 结果：${failures === 0 ? '全部通过 ✅' : failures + ' 项失败 ❌'} ===\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\n自检异常终止：', err.message);
  process.exit(2);
});
