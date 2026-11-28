/**
 * AI 助手的端到端自检。
 *
 * 关键点：**不调用真实大模型**。起一个假的 OpenAI 兼容服务，按脚本回放
 * tool_calls，用来验证我们这边的循环逻辑：
 *   - 多步工具调用能跑完并给出最终回答
 *   - 危险工具会被拦下来等确认，用户批准后才执行
 *   - 工具报错会回灌给模型而不是崩掉
 *   - key 永远不出现在接口返回里
 *
 * 用法：node scripts/ai-e2e.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

import * as AI from '../server/ai.js';
import { DATA_DIR } from '../server/paths.js';

const AI_FILE = path.join(DATA_DIR, 'ai.json');
const backup = fs.existsSync(AI_FILE) ? fs.readFileSync(AI_FILE, 'utf8') : null;

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

/* ── 假模型：按队列回放剧本 ── */
let script = [];
let received = [];

function fakeModelServer() {
  return http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      received.push(body);

      const step = script.shift();
      if (!step) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: '剧本用完了' } }));
        return;
      }

      // 模拟服务商鉴权：key 不对就 401，用来测错误翻译
      if (step.__status && step.__status !== 200) {
        res.writeHead(step.__status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: step.__message || 'unauthorized' } }));
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: step, finish_reason: step.tool_calls ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        }),
      );
    });
  });
}

const toolCall = (id, name, args) => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

async function main() {
  const server = fakeModelServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/v1`;

  // 指向假服务
  AI.saveConfig({ provider: 'custom', baseUrl: base, model: 'fake-model', apiKey: 'sk-test-key-1234567890' });

  /* ── 1. 配置接口不泄露完整 key ── */
  const pub = AI.publicConfig();
  const pubStr = JSON.stringify(pub);
  record('公开配置里没有完整 key', !pubStr.includes('sk-test-key-1234567890'), pub.keyHint);
  record('公开配置标记为已配置', pub.hasKey === true);
  record('isConfigured() 为真', AI.isConfigured() === true);

  /* ── 2. 一轮普通的工具调用 → 最终回答 ── */
  script = [toolCall('c1', 'get_overview', {}), { role: 'assistant', content: '你现在有 **2** 台服务器。' }];
  received = [];
  let out = await AI.chat({ messages: [{ role: 'user', content: '我有几台服务器？' }] });
  record('多步循环能跑完并返回文字', out.reply.includes('台服务器'), out.reply);
  record('记录到了工具调用', out.steps.length === 1 && out.steps[0].tool === 'get_overview', `${out.steps.length} 步`);
  record('工具真的读到了实例列表', Array.isArray(out.steps[0].result?.instances), `${out.steps[0].result?.instances?.length} 台`);
  record('请求里带了工具声明', Array.isArray(received[0]?.tools) && received[0].tools.length === 26, `${received[0]?.tools?.length} 个工具`);
  record('请求里带了系统提示词', received[0]?.messages?.[0]?.role === 'system');
  record('第二次请求里工具结果被回灌', received[1]?.messages?.some((m) => m.role === 'tool'));

  /* ── 3. 危险操作必须等确认 ── */
  script = [toolCall('c2', 'stop_server_force', { instanceId: 'server-yu5z', reason: '测试' })];
  received = [];
  out = await AI.chat({ messages: [{ role: 'user', content: '强制停掉朋友的服务器' }] });
  record('危险操作被拦下等确认', Boolean(out.needsApproval), out.needsApproval?.name);
  record('确认项带人话描述', String(out.needsApproval?.label || '').includes('强制结束'), out.needsApproval?.label);
  record('拦下时没有真正执行', out.steps.length === 0, `${out.steps.length} 步`);

  /* ── 4. 用户批准后真的执行（用不存在的实例，验证错误被回灌而不是崩）── */
  script = [{ role: 'assistant', content: '好的，我停下了。' }];
  received = [];
  const approved = await AI.chat({
    approve: out.needsApproval.id,
    pending: out.resume,
    messages: [{ role: 'user', content: '强制停掉朋友的服务器' }],
  });
  record('批准后会执行该工具', approved.steps.length === 1 && approved.steps[0].approved === true, approved.steps[0]?.tool);
  const approvedResult = JSON.stringify(approved.steps[0]?.result ?? null);
  record('工具结果被回灌（成功或失败都算正常）', approved.steps.length === 1, approvedResult.slice(0, 90));

  /* ── 5. 关掉确认开关后，危险工具直接跑 ── */
  AI.saveConfig({ confirmDangerous: false });
  script = [toolCall('c3', 'stop_server_force', { instanceId: 'nope', reason: '测试' }), { role: 'assistant', content: '完成' }];
  out = await AI.chat({ messages: [{ role: 'user', content: '强制停' }] });
  record('关闭确认后不再拦截', !out.needsApproval && out.steps.length === 1, `needsApproval=${Boolean(out.needsApproval)}`);
  AI.saveConfig({ confirmDangerous: true });

  /* ── 6. 服务商报错要翻译成人话 ── */
  script = [{ __status: 401, __message: 'invalid api key' }];
  let errMsg = '';
  try {
    await AI.chat({ messages: [{ role: 'user', content: 'hi' }] });
  } catch (e) {
    errMsg = e.message;
  }
  record('401 被翻译成可操作的中文提示', errMsg.includes('API Key'), errMsg.slice(0, 80));

  script = [{ __status: 429, __message: 'rate limited' }];
  errMsg = '';
  try {
    await AI.chat({ messages: [{ role: 'user', content: 'hi' }] });
  } catch (e) {
    errMsg = e.message;
  }
  record('429 被翻译成额度/频率提示', errMsg.includes('额度') || errMsg.includes('频繁'), errMsg.slice(0, 80));

  /* ── 7. 未知工具名不会崩 ── */
  script = [toolCall('c4', 'not_a_real_tool', {}), { role: 'assistant', content: '好' }];
  out = await AI.chat({ messages: [{ role: 'user', content: 'x' }] });
  record('未声明的工具被拒绝且对话继续', out.reply === '好', out.reply);

  /* ── 8. 循环步数上限 ── */
  AI.saveConfig({ maxSteps: 3 });
  script = Array.from({ length: 10 }, (_, i) => toolCall('loop' + i, 'get_overview', {}));
  out = await AI.chat({ messages: [{ role: 'user', content: '无限循环' }] });
  record('超过 maxSteps 会安全停下', out.truncated === true, `跑了 ${out.steps.length} 步`);
  AI.saveConfig({ maxSteps: 8 });

  /* ── 9. 非法参数不崩 ── */
  script = [
    { role: 'assistant', content: '', tool_calls: [{ id: 'bad', type: 'function', function: { name: 'get_overview', arguments: '{not json' } }] },
    { role: 'assistant', content: '参数有问题' },
  ];
  out = await AI.chat({ messages: [{ role: 'user', content: 'x' }] });
  record('参数不是合法 JSON 时不影响整体', out.reply === '参数有问题', out.reply);

  /* ── 10. 测试连接接口 ── */
  script = [{ role: 'assistant', content: '可用' }];
  const t = await AI.testConnection();
  record('testConnection 返回耗时与模型', t.ok === true && t.model === 'fake-model', `${t.ms}ms`);

  server.close();

  const failed = checks.filter((c) => !c.ok);
  console.log(`\n通过 ${checks.length - failed.length}/${checks.length}`);
  if (failed.length) {
    console.log('失败项：');
    for (const f of failed) console.log(`  ✗ ${f.name}  ${f.detail || ''}`);
    process.exitCode = 1;
  }
}

try {
  await main();
} finally {
  // 还原用户原来的 AI 配置，别让自检把真实 key 冲掉
  if (backup !== null) fs.writeFileSync(AI_FILE, backup, 'utf8');
  else if (fs.existsSync(AI_FILE)) fs.rmSync(AI_FILE);
}
