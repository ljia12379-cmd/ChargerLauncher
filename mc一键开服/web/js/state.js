import { api } from './api.js';
import { toast, toastError } from './ui.js';
import { bus } from './events.js';

export const state = {
  ready: false,
  system: null,
  types: [],
  instances: [],
  settings: null,
  route: { name: 'dashboard', id: null, tab: 'console' },
  connections: { sse: false },
  downloads: new Map(),
  logs: new Map(),
};

const listeners = new Set();

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify(reason = 'change') {
  for (const fn of listeners) {
    try {
      fn(reason, state);
    } catch (err) {
      console.error('render listener failed', err);
    }
  }
}

/* ── 初始化 ─────────────────────────────────────────────────────── */

export async function bootstrap() {
  const [system, types, instances, settings] = await Promise.all([
    api.system().catch(() => null),
    api.types().catch(() => ({ types: [] })),
    api.instances().catch(() => ({ instances: [] })),
    api.settings().catch(() => null),
  ]);
  state.system = system;
  state.types = types.types || [];
  state.instances = instances.instances || [];
  state.settings = settings;
  state.ready = true;
  notify('boot');
}

export async function refreshInstances() {
  const { instances } = await api.instances();
  state.instances = instances;
  notify('instances');
}

export function instanceById(id) {
  return state.instances.find((i) => i.id === id) || null;
}

/* ── 实时事件流 ─────────────────────────────────────────────────── */

export function connectEvents() {
  let source;
  const open = () => {
    source = new EventSource('/api/events');

    source.onopen = () => {
      state.connections.sse = true;
      notify('sse');
    };

    source.onmessage = (ev) => {
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      handleEvent(data);
    };

    source.onerror = () => {
      state.connections.sse = false;
      notify('sse');
      source.close();
      setTimeout(open, 2500);
    };
  };
  open();

  // 运行时长/统计每秒刷新一次
  setInterval(() => {
    if (state.instances.some((i) => i.status === 'running' || i.status === 'starting')) notify('tick');
  }, 1000);
}

function handleEvent(e) {
  bus.emit(e);
  switch (e.type) {
    case 'hello':
      state.instances = e.instances || state.instances;
      state.connections.sse = true;
      notify('instances');
      break;

    case 'instances':
      refreshInstances().catch(() => {});
      break;

    case 'instance': {
      const inst = state.instances.find((i) => i.id === e.id);
      if (inst) {
        inst.status = e.status || inst.status;
        if (e.error) inst.lastError = e.error;
        if (e.exitCode !== undefined) inst.exitCode = e.exitCode;
        if (e.status === 'running') inst.startedAt = inst.startedAt || Date.now();
        if (e.status === 'stopped' || e.status === 'error') inst.startedAt = null;
      }
      notify('instance');
      if (e.status === 'running') toast(`${inst?.name || e.id} 已就绪，可以进服了`, { kind: 'ok', title: '服务器启动成功' });
      if (e.status === 'error' && e.error) toast(e.error, { kind: 'err', title: `${inst?.name || e.id} 启动失败` });
      break;
    }

    case 'players': {
      const inst = state.instances.find((i) => i.id === e.id);
      if (inst) inst.players = e.players || [];
      notify('players');
      break;
    }

    case 'log': {
      const arr = state.logs.get(e.id) || [];
      arr.push({ line: e.line, stream: e.stream, at: e.at });
      if (arr.length > 3000) arr.splice(0, arr.length - 3000);
      state.logs.set(e.id, arr);
      notify('log:' + e.id);
      break;
    }

    case 'progress': {
      state.downloads.set(e.channel, e);
      notify('progress');
      if (e.done) setTimeout(() => state.downloads.delete(e.channel), 1200);
      break;
    }

    case 'task':
      notify('task');
      break;

    default:
      break;
  }
}

/* ── 动作封装 ───────────────────────────────────────────────────── */

export async function withBusy(btn, fn, busyLabel = '处理中…') {
  const original = btn.textContent;
  btn.disabled = true;
  if (busyLabel) btn.textContent = busyLabel;
  try {
    return await fn();
  } catch (err) {
    toastError(err);
    return null;
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

export async function startInstance(id) {
  try {
    await api.start(id);
    toast('正在启动，请留意控制台输出', { kind: 'info', title: '已发送启动指令' });
  } catch (err) {
    toastError(err, '启动失败');
  }
}

export async function stopInstance(id, force = false) {
  try {
    await api.stop(id, force);
    toast(force ? '已强制结束进程' : '正在保存世界并关闭…', { kind: 'info' });
  } catch (err) {
    toastError(err, '停止失败');
  }
}
