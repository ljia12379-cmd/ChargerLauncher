/**
 * 官方文档内容自检。
 *
 * 只做三件事：解析不了就说明有死链（点一下跳不过去），
 * 别名指向不存在的条目说明映射表过期了，别名没人用说明该删了。
 *
 * 用法：node scripts/docs-check.mjs
 */
import {
  ALL_TOPICS,
  DOC_ALIASES,
  DOC_INDEX,
  DOC_GROUPS,
  TOPICS_BY_GROUP,
  resolveDocRef,
} from '../web/js/docs-content.js';

const problems = [];
const usedAliases = new Set();

// ── 1. related 引用全部可解析 ──
let refs = 0;
for (const topic of ALL_TOPICS) {
  for (const [i, doc] of topic.docs.entries()) {
    if (!doc.q) problems.push(`${topic.id}#${i} 缺少问题文本`);
    if (!Array.isArray(doc.a) || !doc.a.length) problems.push(`${topic.id}#${i} 没有正文`);

    for (const ref of doc.related || []) {
      refs++;
      if (DOC_ALIASES[ref]) usedAliases.add(ref);
      if (!resolveDocRef(ref)) problems.push(`${topic.id}#${i} 「${doc.q}」→ 解析不了 related: ${ref}`);
    }
  }
}

// ── 2. 别名表本身健康 ──
for (const [alias, target] of Object.entries(DOC_ALIASES)) {
  if (!DOC_INDEX.has(target)) problems.push(`别名 ${alias} 指向不存在的条目 ${target}`);
  if (!usedAliases.has(alias)) problems.push(`别名 ${alias} 没有被任何 related 使用（可以删掉）`);
  if (DOC_INDEX.has(alias)) problems.push(`别名 ${alias} 与真实条目 id 重名`);
}

// ── 3. 分组完整 ──
for (const group of DOC_GROUPS) {
  if (!TOPICS_BY_GROUP.some((g) => g.id === group.id)) problems.push(`分组 ${group.label} 下没有任何专题`);
}
for (const topic of ALL_TOPICS) {
  if (!DOC_GROUPS.some((g) => g.id === topic.group)) problems.push(`专题 ${topic.id} 的 group 不存在: ${topic.group}`);
}

const docCount = ALL_TOPICS.reduce((n, t) => n + t.docs.length, 0);

if (problems.length) {
  console.log('文档自检发现问题：\n');
  for (const p of problems) console.log('  ✗ ' + p);
  console.log(`\n${problems.length} 个问题`);
  process.exit(1);
}

console.log('文档自检通过');
console.log(`  专题 ${ALL_TOPICS.length} 个，问答 ${docCount} 条，related 引用 ${refs} 处`);
console.log(`  分组：${TOPICS_BY_GROUP.map((g) => `${g.label}(${g.topics.length})`).join('  ')}`);
