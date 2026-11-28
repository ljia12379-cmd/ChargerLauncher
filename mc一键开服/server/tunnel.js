/**
 * 隧道管理（内网穿透的兜底方案）。
 *
 * 什么时候需要它：运营商做了 NAT（CGNAT，或者像联通那样给你一个"看起来是公网"
 * 但实际是地址池的 IP），这时候任何端口映射都进不来，只能靠一台有公网的中转服务器。
 *
 * 本模块只做三件事，把用户的手工操作压到最少：
 *   1. 自动下载并管理客户端二进制
 *   2. 用面板收集到的信息生成配置
 *   3. 起进程、把输出接进面板控制台、从日志里解析出分配到的公网地址
 *
 * 刻意不自己实现 frp 协议：yamux 多路复用 + 加密 + 认证跨版本极脆，
 * 维护成本远高于直接管官方二进制。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { DATA_DIR } from './paths.js';
import { emit, logLine } from './bus.js';
import { download } from './download.js';
import { getInstance, upsertInstance } from './store.js';

const execFileAsync = promisify(execFile);

const TUNNEL_DIR = path.join(DATA_DIR, 'tunnel');
const MAX_LINES = 800;

/* ───────────────────── 服务商预设 ───────────────────── */

export const PROVIDERS = [
  {
    id: 'sakura',
    name: '樱花 frp',
    kind: 'exe',
    site: 'https://www.natfrp.com/',
    blurb: '国内老牌免费 frp，节点多、延迟低（10–40ms）。需要注册 + 实名认证。',
    latency: '很低',
    needs: ['exePath', 'args', 'address'],
    docs: 'https://doc.natfrp.com/frpc/usage.html',
    help:
      '樱花用的是自家改造的 frpc（私有协议），官方 frpc 连不上他们的节点 —— 实测报「节点拒绝了登录」。所以必须用他们面板里下载的那个 frpc。',
    steps: [
      {
        text: '登录樱花管理面板，在用户信息页点「查看访问密钥」，复制那串密钥',
        link: 'https://www.natfrp.com/user/',
        linkText: '打开管理面板',
      },
      {
        text: '管理面板左侧找到「软件下载」，程序选 frpc，系统选 Windows + amd64，下载下来（建议放到一个固定的目录，比如 D:\\frpc\\）',
      },
      {
        text: '打开隧道列表，在你那条隧道右侧点「配置文件」，弹窗里就是启动参数 —— 形如 -f 你的访问密钥:隧道ID，整段复制',
        link: 'https://www.natfrp.com/tunnel/',
        linkText: '打开隧道列表',
      },
      {
        text: '公网地址也在隧道列表里：显示成连接地址的那一栏，形如 cn-xx.natfrp.com:12345，这是朋友最终要连的',
      },
    ],
    alt: {
      title: '不想找启动参数？让 frpc 自己生成',
      steps: [
        '下载好 frpc 之后，先不要填进面板。直接双击它（或者在该目录开个命令行跑 frpc.exe）—— 不带参数运行会打开一个文字界面。',
        '在 Token 那一栏粘贴访问密钥，按 Tab 切到 Login 再回车登录。',
        '方向键选中你要开的隧道，按空格把它标成绿色。',
        '按 Ctrl+C。frpc 会把启动参数写进同目录的 frpc.ini，并开始工作。',
        '回到面板：客户端路径填 frpc.exe，「启动参数」留空，公网地址照抄隧道列表里的那个 —— 因为 frpc.ini 已经存在，之后每次启动都会直接连上。',
      ],
    },
  },
  {
    id: 'openfrp',
    name: 'OpenFrp',
    kind: 'exe',
    site: 'https://www.openfrp.net/',
    blurb: '免费额度较大的 frp 服务，国内节点。需要注册。官方提供启动器。',
    latency: '很低',
    needs: ['exePath', 'args', 'address'],
    docs: 'https://github.com/ZGIT-Network/OpenFrpLauncher',
    help:
      'OpenFrp 有自己的启动器（OpenFrpLauncher）。下载后用启动器登录、创建隧道，' +
      '把启动器 exe 的路径填进来，公网地址从启动器或他们的网页上抄过来。',
  },
  {
    id: 'chmlfrp',
    name: 'ChmlFrp',
    kind: 'frp',
    site: 'https://www.chmlfrp.cn/',
    blurb: '免费 frp，国内节点，注册简单。基于标准 frp，面板能自动配。',
    latency: '很低',
    needs: ['token', 'serverAddr', 'serverPort', 'remotePort'],
    docs: 'https://www.chmlfrp.cn/',
    help:
      '在面板里创建隧道后，节点信息、密钥和远程端口都在隧道详情页。' +
      '如果连不上并提示「节点拒绝了登录」，说明他们也换了改造版客户端，改用「已有客户端」模式即可。',
  },
  {
    id: 'playit',
    name: 'playit.gg',
    kind: 'playit',
    site: 'https://playit.gg/',
    blurb: '专为 Minecraft 做的隧道，支持 Java 版和基岩版。不需要实名，但服务器在海外，国内延迟偏高。',
    latency: '偏高（150ms+）',
    needs: ['secret'],
    docs: 'https://playit.gg/account/setup/wizard/new-account/docker/docker-name',
    help: '在上面那个链接里生成一个 Secret Key，整段复制粘贴到下面即可。面板会自动下载客户端、启动并读出分配给你的地址。',
  },
  {
    id: 'custom',
    name: '自建 frps',
    kind: 'frp',
    site: 'https://github.com/fatedier/frp',
    blurb: '自己有云服务器的话最划算：延迟可控、带宽独享、不依赖任何第三方，也不用实名。',
    latency: '取决于你的服务器',
    needs: ['token', 'serverAddr', 'serverPort', 'remotePort'],
    docs: 'https://gofrp.org/zh-cn/docs/setup/',
    help: '在云服务器上跑 frps，把 frps.toml 里的 bindPort 和 auth.token 填到下面。这是唯一 100% 由面板全自动配置的模式。',
  },
  {
    id: 'own-client',
    name: '已有客户端',
    kind: 'exe',
    site: null,
    blurb: '已经下载了某个服务商的专用客户端？把文件路径和启动参数填进来，面板负责跑起来、接管日志、显示状态。',
    latency: '取决于服务商',
    needs: ['exePath', 'args', 'address'],
    docs: null,
    help: '适用范围：服务商给了专用客户端的场景（樱花 frp、OpenFrp 启动器，以及各种国内面板商的改造版客户端）。',
    steps: [
      { text: '客户端程序路径：填 exe 的完整路径。路径里有空格也没关系，直接粘；也可以带引号。' },
      { text: '启动参数：服务商告诉你的那段参数原样粘贴，比如 -f 访问密钥:隧道ID。如果客户端没有参数（或者配置写在同目录的 ini/json 里），这一栏留空。' },
      { text: '公网地址：朋友最终要连的那个地址，在服务商的隧道列表里，形如 cn-cq-1.natfrp.com:12345。' },
    ],
  },
];

const byId = (id) => PROVIDERS.find((p) => p.id === id) || null;

/* ───────────────────── 日志清洗与错误诊断 ───────────────────── */

/** frpc 的日志带 ANSI 颜色，直接进界面会看到 [0m 这种残渣。 */
function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\[\d+(;\d+)*m/g, '');
}

/**
 * 把客户端的英文报错翻译成「人话 + 下一步该干什么」。
 *
 * frp 的报错是写给开发者看的，用户看到 "session shutdown"
 * 或者 "invalid configuration in upstream client" 完全无从下手。
 */
export function diagnoseClientError(text) {
  const t = stripAnsi(text);

  if (/session shutdown/i.test(t)) {
    return {
      code: 'tls-mismatch',
      title: '节点不支持加密连接',
      message: '客户端和节点之间的 TLS 握手被断开 —— 这个节点没开加密。',
      suggestion: '面板会自动改用不加密的方式重试一次，通常这样就能连上。',
    };
  }

  if (/invalid configuration in upstream client/i.test(t)) {
    return {
      code: 'non-standard-server',
      title: '节点拒绝了登录',
      message:
        '服务端明确拒绝了这次登录。要么密钥不对，要么这个节点根本不是标准 frp 服务端 —— 国内不少服务商（比如樱花 frp）用的是自家改造的客户端和私有协议，官方 frpc 连不上。',
      suggestion:
        '先确认密钥是从服务商面板直接复制的。如果确认没抄错，就把「隧道服务商」切换成「已有客户端」，填上服务商给你下载的 exe 路径和启动参数 —— 那种客户端才认得他们的协议。',
    };
  }

  if (/token in login (does ?n[o']?t|does not) match|token.*mismatch/i.test(t)) {
    return {
      code: 'bad-token',
      title: '密钥不对',
      message: '节点收到了登录请求，但密钥跟它记录的对不上。',
      suggestion: '回服务商面板重新复制一次访问密钥，注意别带上多余的空格或换行。',
    };
  }

  if (/connection refused/i.test(t)) {
    return {
      code: 'refused',
      title: '节点拒绝了连接',
      message: '目标端口没有服务在监听，或者被防火墙挡住了。',
      suggestion: '核对服务端地址和端口 —— 多数服务商是 7000，但也有人用别的端口。',
    };
  }

  if (/i\/o timeout|timeout|deadline exceeded/i.test(t)) {
    return {
      code: 'timeout',
      title: '连不上节点',
      message: '网络超时，数据包没有到达节点。',
      suggestion: '检查服务端地址是否写对；如果是海外节点，也可能是网络本身不通。',
    };
  }

  if (/no such host|lookup .* failed/i.test(t)) {
    return {
      code: 'dns',
      title: '域名解析失败',
      message: '这个服务端地址解析不出 IP。',
      suggestion: '检查地址有没有拼错 —— 比如把节点域名写成了服务商的面板域名。',
    };
  }

  if (/remote port.*already|port already used/i.test(t)) {
    return {
      code: 'port-taken',
      title: '远程端口被占用',
      message: '你想用的公网端口已经被别人占了。',
      suggestion: '回服务商面板换一个端口，或者重新创建一条隧道。',
    };
  }

  return {
    code: 'unknown',
    title: '客户端没能连上',
    message: '这是客户端最后输出的几行，可以对照服务商的文档看。',
    suggestion: '确认服务端地址、端口、密钥都是从服务商面板直接复制的。',
  };
}

/** 挑出最有诊断价值的几行日志。 */
function pickKeyLines(text, max = 4) {
  return stripAnsi(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((l) => /\[W\]|\[E\]|error|fail|refus|timeout|mismatch|denied/i.test(l))
    .slice(-max);
}

/* ───────────────────── 运行时状态 ───────────────────── */

const runtime = new Map(); // instanceId → { child, logs, address, status, error, provider }

function rt(id) {
  if (!runtime.has(id)) {
    runtime.set(id, {
      child: null,
      logs: [],
      address: null,
      status: 'stopped',
      error: null,
      provider: null,
      startedAt: null,
      signal: null,
      lastWarn: null,
      stopping: false,
      diagnosis: null,
    });
  }
  return runtime.get(id);
}

function pushLog(id, line) {
  const st = rt(id);
  const clean = stripAnsi(line);
  st.logs.push({ line: clean, at: Date.now() });
  if (st.logs.length > MAX_LINES) st.logs.splice(0, st.logs.length - MAX_LINES);
  logLine(id, `[隧道] ${clean}`, 'tunnel');

  // frp 建连成功
  if (/start proxy success/i.test(clean)) st.signal = 'frp-ok';
  // playit 拿到对外地址
  const addr = parsePlayitAddress(clean);
  if (addr) {
    st.address = addr;
    st.signal = 'playit-ok';
    emit('tunnel', { id, address: addr, status: st.status });
  }
  if (/error|failed|invalid|denied|refused/i.test(clean)) st.lastWarn = clean.trim().slice(0, 300);
}

/** 从 playit 的输出里认出它分配的公网地址。 */
function parsePlayitAddress(line) {
  const s = String(line);
  let m;
  if ((m = /([a-z0-9][a-z0-9-]*\.(?:playit\.gg|playit\.rip|joinmc\.link|auto\.playit\.gg))[:\s]+(\d{2,5})/i.exec(s))) {
    return `${m[1]}:${m[2]}`;
  }
  if ((m = /(?:address|endpoint|tunnel)[^\n]{0,30}?([a-z0-9][a-z0-9-]*\.[a-z.]{4,})[:\s]+(\d{2,5})/i.exec(s))) {
    return `${m[1]}:${m[2]}`;
  }
  return null;
}

/* ───────────────────── 二进制管理 ───────────────────── */

/**
 * 固定的客户端版本。
 *
 * 刻意不用 GitHub API 取 latest：匿名调用每小时只有 60 次，被限流后表现为
 * 「下载客户端失败」这种让人摸不着头脑的报错。版本写死、直链下载最可靠，
 * 想升级时改这里就行。
 */
const PINNED = {
  frp: {
    version: '0.71.0',
    asset: 'frp_0.71.0_windows_amd64.zip',
    url: 'https://github.com/fatedier/frp/releases/download/v0.71.0/frp_0.71.0_windows_amd64.zip',
    size: 13.9 * 1024 * 1024,
  },
  playit: {
    version: '1.0.10',
    asset: 'playit-windows-x86_64.exe',
    url: 'https://github.com/playit-cloud/playit-agent/releases/download/v1.0.10/playit-windows-x86_64.exe',
    size: 4.8 * 1024 * 1024,
  },
};

function ensureDir() {
  fs.mkdirSync(TUNNEL_DIR, { recursive: true });
}

function findBinary(root, name) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name.toLowerCase() === name.toLowerCase()) return full;
    }
  }
  return null;
}

/**
 * 下载直链，失败时换镜像再试。
 *
 * 顺序是实测出来的：GitHub 直连在国内会「连上但不给数据」，一直挂到超时；
 * gh-proxy.com 实测能跑到 800 KB/s。所以直连放最后兜底。
 */
async function downloadWithMirrors(url, dest, label) {
  const mirrors = [
    `https://gh-proxy.com/${url}`,
    `https://ghfast.top/${url}`,
    `https://ghproxy.net/${url}`,
    `https://github.moeyy.xyz/${url}`,
    url,
  ];
  let lastErr;
  for (const u of mirrors) {
    let host = u;
    try {
      host = new URL(u).host;
    } catch {
      /* 用原串 */
    }
    try {
      await download(u, dest, { label, channel: 'tunnel', timeoutMs: 45000 });
      return u;
    } catch (err) {
      lastErr = err;
      try {
        fs.rmSync(dest + '.part', { force: true });
      } catch {
        /* ignore */
      }
    }
  }
  throw lastErr || new Error('所有下载源都失败了');
}

/** 确保 frpc.exe 就绪，返回它的绝对路径。 */
export async function ensureFrpc({ onProgress } = {}) {
  ensureDir();
  const existing = findBinary(TUNNEL_DIR, 'frpc.exe');
  if (existing) return existing;

  const pin = PINNED.frp;
  const zip = path.join(TUNNEL_DIR, pin.asset);
  onProgress?.(`正在下载 frp 客户端 v${pin.version}（约 ${(pin.size / 1024 / 1024).toFixed(0)} MB，国内可能偏慢）…`);

  const used = await downloadWithMirrors(pin.url, zip, 'frp 客户端');
  if (used !== pin.url) onProgress?.(`直连太慢，已改用镜像：${new URL(used).host}`);

  onProgress?.('正在解压…');
  // Windows 10+ 自带的 bsdtar 可以直接解 zip
  await execFileAsync('tar', ['-xf', zip, '-C', TUNNEL_DIR], { windowsHide: true, maxBuffer: 1 << 26 });
  fs.rmSync(zip, { force: true });

  const exe = findBinary(TUNNEL_DIR, 'frpc.exe');
  if (!exe) throw new Error('解压后没有找到 frpc.exe');
  return exe;
}

/** 确保 playit 客户端就绪。 */
export async function ensurePlayit({ onProgress } = {}) {
  ensureDir();
  const existing = findBinary(TUNNEL_DIR, 'playit.exe');
  if (existing) return existing;

  const pin = PINNED.playit;
  const exe = path.join(TUNNEL_DIR, 'playit.exe');
  onProgress?.(`正在下载 playit 客户端 v${pin.version}（约 ${(pin.size / 1024 / 1024).toFixed(0)} MB）…`);
  const used = await downloadWithMirrors(pin.url, exe, 'playit 客户端');
  if (used !== pin.url) onProgress?.(`已改用镜像：${new URL(used).host}`);
  return exe;
}

/* ───────────────────── 配置生成 ───────────────────── */

export function frpConfigPath(instanceId) {
  return path.join(TUNNEL_DIR, `frpc-${instanceId}.toml`);
}

/**
 * 生成 frp 客户端配置（官方 v0.52+ 的 TOML 格式）。
 * 这个格式自建 frps 和大部分国内服务商都兼容。
 */
export function writeFrpConfig(instanceId, { serverAddr, serverPort, token, remotePort, localPort, localIp = '127.0.0.1', tls = true }) {
  ensureDir();
  const lines = [
    `# 由 MC 一键开服自动生成，请勿手工编辑（面板会覆盖）`,
    `serverAddr = ${JSON.stringify(String(serverAddr))}`,
    `serverPort = ${Number(serverPort) || 7000}`,
    `auth.method = "token"`,
    `auth.token = ${JSON.stringify(String(token || ''))}`,
    `transport.tls.enable = ${tls ? 'true' : 'false'}`,
    `log.to = "console"`,
    `log.level = "info"`,
    '',
    '[[proxies]]',
    `name = ${JSON.stringify(`mc-${instanceId}`.slice(0, 40))}`,
    'type = "tcp"',
    `localIP = ${JSON.stringify(localIp)}`,
    `localPort = ${Number(localPort)}`,
    `remotePort = ${Number(remotePort)}`,
    '',
  ];
  const file = frpConfigPath(instanceId);
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  return file;
}

/* ───────────────────── 启停 ───────────────────── */

/** 把子进程接进面板：状态、日志泵、退出处理。 */
function attachChild(instanceId, child, providerId) {
  const st = rt(instanceId);
  st.child = child;
  st.status = 'starting';
  st.error = null;
  st.diagnosis = null;
  st.provider = providerId;
  st.startedAt = Date.now();
  st.signal = null;
  st.lastWarn = null;
  st.attemptFrom = st.logs.length;

  const pump = (stream) => {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buf += chunk;
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() ?? '';
      for (const l of parts) if (l.trim()) pushLog(instanceId, l);
    });
    stream.on('end', () => {
      if (buf.trim()) pushLog(instanceId, buf);
    });
  };
  pump(child.stdout);
  pump(child.stderr);

  child.on('error', (err) => {
    st.child = null;
    st.status = 'error';
    st.error = err.message;
    st.diagnosis = { code: 'spawn', title: '客户端启动失败', message: err.message, suggestion: '检查文件路径是否正确、有没有被安全软件拦截。' };
    pushLog(instanceId, `启动失败：${err.message}`);
    emit('tunnel', { id: instanceId, status: 'error', error: err.message });
  });

  child.on('exit', (code) => {
    st.child = null;
    if (st.stopping) {
      // 我们自己主动杀的，退出码非零很正常，不该报错
      st.status = 'stopped';
      st.error = null;
    } else {
      st.status = code === 0 ? 'stopped' : 'error';
      if (code !== 0) st.error = st.lastWarn || `客户端退出，退出码 ${code}`;
    }
    st.stopping = false;
    pushLog(instanceId, `客户端已退出（code=${code}）`);
    emit('tunnel', { id: instanceId, status: st.status, error: st.error });
  });
}

/** 这次尝试产生的日志文本。 */
function attemptOutput(instanceId) {
  const st = rt(instanceId);
  return st.logs.slice(st.attemptFrom || 0).map((l) => l.line).join('\n');
}

/** 等客户端给出「成功」信号，或者等它退出。 */
async function waitForSignal(instanceId, timeoutMs) {
  const st = rt(instanceId);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    if (st.signal) return true;
    if (!st.child) return false; // 已经退出
  }
  return false;
}

/** 跑一次 frp 客户端。 */
async function attemptFrp(instanceId, rec, opts, { tls, waitMs = 18000 } = {}) {
  const st = rt(instanceId);
  const onProgress = (msg) => {
    pushLog(instanceId, msg);
    emit('task', { phase: 'tunnel', message: msg, id: instanceId });
  };

  const exe = await ensureFrpc({ onProgress });
  const cfg = writeFrpConfig(instanceId, {
    serverAddr: opts.serverAddr,
    serverPort: opts.serverPort,
    token: opts.token,
    remotePort: opts.remotePort,
    localPort: rec.port,
    tls,
  });

  st.address = `${opts.serverAddr}:${opts.remotePort}`;
  onProgress(`连接 ${opts.serverAddr}:${opts.serverPort}（${tls ? '加密' : '不加密'}）…`);

  const child = spawn(exe, ['-c', cfg], {
    cwd: TUNNEL_DIR,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  attachChild(instanceId, child, 'frp');

  const ok = await waitForSignal(instanceId, waitMs);
  return { ok, output: attemptOutput(instanceId) };
}

export async function start(instanceId, opts = {}) {
  const rec = getInstance(instanceId);
  if (!rec) throw Object.assign(new Error('实例不存在'), { status: 404 });
  const st = rt(instanceId);
  if (st.child) throw new Error('隧道已经在运行了');

  const provider = byId(opts.provider);
  if (!provider) throw new Error('未知的隧道服务商');

  // ── 服务商自己的客户端：不猜参数格式，原样执行 ──
  if (provider.kind === 'exe') {
    const p = String(opts.exePath || '').trim().replace(/^"|"$/g, '');
    if (!p) throw new Error('请填写客户端程序路径');
    if (!fs.existsSync(p)) throw new Error(`找不到这个文件：${p}`);
    const address = String(opts.address || '').trim();
    if (!address) throw new Error('请填写服务商分配给你的公网地址（形如 cn-xx.natfrp.com:12345）');

    // cwd 设成 exe 所在目录：很多服务商把配置写在同目录的 ini/json 里，
    // 换个工作目录它们就找不到配置了。
    const child = spawn(p, splitArgs(opts.args || ''), {
      cwd: path.dirname(p),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    attachChild(instanceId, child, provider.id);
    st.address = address;

    // 第三方客户端不会输出 frp 那句 "start proxy success"，所以判定标准改成
    // 「活过 5 秒还没退出」—— 真连不上的客户端通常几秒内就报错退出了。
    let ok = false;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      if (st.signal) {
        ok = true;
        break;
      }
      if (!st.child) break; // 已经退出，失败
      if (Date.now() - st.startedAt > 5000) {
        ok = true;
        break;
      }
    }

    if (ok && st.child) {
      st.status = 'running';
      st.diagnosis = null;
      emit('tunnel', { id: instanceId, status: 'running', address });
      return { status: 'running', address, provider: provider.id };
    }

    st.status = 'error';
    st.diagnosis = diagnoseClientError(attemptOutput(instanceId));
    st.diagnosis.detail = pickKeyLines(attemptOutput(instanceId));
    st.error = st.diagnosis.message;
    emit('tunnel', { id: instanceId, status: 'error', error: st.error });
    return { status: 'error', address, error: st.error, diagnosis: st.diagnosis, provider: provider.id };
  }

  // ── playit ──
  if (provider.kind === 'playit') {
    if (!opts.secret) throw new Error('请先填入 playit 的 Secret Key');
    const onProgress = (msg) => pushLog(instanceId, msg);
    const exe = await ensurePlayit({ onProgress });
    const child = spawn(exe, [], {
      cwd: TUNNEL_DIR,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, SECRET_KEY: String(opts.secret) },
    });
    attachChild(instanceId, child, 'playit');
    const ok = await waitForSignal(instanceId, 30000);
    if (ok) {
      st.status = 'running';
      emit('tunnel', { id: instanceId, status: 'running', address: st.address });
      return { status: 'running', address: st.address, provider: 'playit' };
    }
    st.status = 'error';
    st.diagnosis = diagnoseClientError(attemptOutput(instanceId));
    st.error = st.diagnosis.message;
    return { status: 'error', error: st.error, diagnosis: st.diagnosis, provider: 'playit' };
  }

  // ── 标准 frp ──
  if (!opts.serverAddr || !opts.serverPort) throw new Error('请填写服务器地址和端口');
  if (!opts.remotePort) throw new Error('请填写服务商分配给你的远程端口');

  // 上次成功用过不加密的话，这次直接不加密，省掉一轮失败的等待
  const preferTls = rec.tunnel?.tls !== false;

  let attempt = await attemptFrp(instanceId, rec, opts, { tls: preferTls });

  // 节点没开 TLS 是很常见的情况。frpc 的表现是握手被断（session shutdown），
  // 与其让用户去看这个英文错误，不如自动换一种方式再试一次。
  if (!attempt.ok && preferTls && !st.child && /session shutdown/i.test(attempt.output)) {
    pushLog(instanceId, '[面板] 节点没有开加密连接，自动改用不加密方式重试…');
    const rec2 = { ...rec, tunnel: { ...(rec.tunnel || {}), tls: false } };
    upsertInstance(rec2);
    attempt = await attemptFrp(instanceId, rec2, opts, { tls: false });
  }

  if (attempt.ok && st.child) {
    st.status = 'running';
    st.diagnosis = null;
    emit('tunnel', { id: instanceId, status: 'running', address: st.address });
    return { status: 'running', address: st.address, provider: provider.id };
  }

  // 走到这里就是失败了 —— 翻译成人话，别把 frp 的英文原文丢给用户
  const diag = diagnoseClientError(attempt.output);
  diag.detail = pickKeyLines(attempt.output);
  st.status = 'error';
  st.diagnosis = diag;
  st.error = diag.message;
  emit('tunnel', { id: instanceId, status: 'error', error: diag.message });
  return { status: 'error', error: diag.message, diagnosis: diag, provider: provider.id };
}

export function stop(instanceId) {
  const st = rt(instanceId);
  if (!st.child) return false;
  st.stopping = true;
  try {
    st.child.kill();
  } catch {
    /* ignore */
  }
  st.child = null;
  st.status = 'stopped';
  st.error = null;
  emit('tunnel', { id: instanceId, status: 'stopped' });
  return true;
}

export function status(instanceId) {
  const st = rt(instanceId);
  return {
    running: Boolean(st.child) || st.status === 'running',
    status: st.status,
    address: st.address,
    provider: st.provider,
    error: st.error,
    diagnosis: st.diagnosis || null,
    startedAt: st.startedAt,
    logs: st.logs.slice(-120),
  };
}

/** 面板启动时把上次的隧道偏好读回来（比如这个节点要不要 TLS）。 */
export function tunnelPrefs(instanceId) {
  const rec = getInstance(instanceId);
  return { tls: rec?.tunnel?.tls !== false };
}

export function logs(instanceId, limit = 200) {
  return rt(instanceId).logs.slice(-limit);
}

/** 面板退出时把所有隧道收掉。 */
export function stopAll() {
  for (const [id, st] of runtime) {
    if (st.child) {
      try {
        st.child.kill();
      } catch {
        /* ignore */
      }
      st.child = null;
    }
  }
}

export function providerList() {
  return PROVIDERS.map(({ needs, ...rest }) => ({ ...rest, needs }));
}

/** 给 API 用：某个客户端是不是已经下好了。 */
export function findBinaryInTunnel(name) {
  try {
    return findBinary(TUNNEL_DIR, name);
  } catch {
    return null;
  }
}

/** 把命令行字符串切成 argv，支持双引号包裹带空格的路径。 */
function splitArgs(text) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(text)))) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

export function tunnelDir() {
  return TUNNEL_DIR;
}
