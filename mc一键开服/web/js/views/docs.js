/**
 * 官方文档页。
 *
 * 三条设计约束：
 * 1. **不整页重绘** —— 搜索框有焦点，重绘一次焦点就丢了。所有交互只改本页 DOM，
 *    地址栏用 history.replaceState 同步，不触发 hashchange。
 * 2. **不用 innerHTML** —— 正文里那点标记（**粗体** / `代码` / [链接](url)）
 *    自己走一遍 tokenizer 建节点，跟面板其它地方一样天然防注入。
 * 3. **正文懒构建** —— 70 条问答一次全建出来要多几千个节点，所以卡片正文
 *    第一次展开时才建。
 */
import { el, icon, fmtNumber } from '../ui.js';
import {
  ALL_TOPICS,
  DOC_INDEX,
  TOPIC_BY_ID,
  TOPICS_BY_GROUP,
  resolveDocRef,
} from '../docs-content.js';

/* ── 行内标记 ───────────────────────────────────────────────────── */

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;

function inlineNodes(text) {
  const out = [];
  const parts = String(text).split(INLINE);

  for (const part of parts) {
    if (!part) continue;

    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      out.push(el('b', {}, part.slice(2, -2)));
      continue;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      out.push(el('code', {}, part.slice(1, -1)));
      continue;
    }
    if (part.startsWith('[')) {
      const close = part.indexOf('](');
      const label = part.slice(1, close);
      const href = part.slice(close + 2, -1);
      // 只放行 http(s)，其它一律当普通文字，避免出现 javascript: 这种地址
      if (/^https?:\/\//i.test(href)) {
        out.push(el('a', { href, target: '_blank', rel: 'noreferrer noopener' }, label));
        continue;
      }
    }
    out.push(document.createTextNode(part));
  }
  return out;
}

function appendInline(host, content) {
  if (content === null || content === undefined || content === false) return host;

  if (Array.isArray(content)) {
    for (const item of content) appendInline(host, item);
    return host;
  }
  if (content instanceof Node) {
    host.appendChild(content);
    return host;
  }
  if (typeof content === 'object') {
    const { table, code, list, note, kind } = content;

    if (code !== undefined) {
      host.appendChild(el('div', { class: 'doc__code' }, code));
    } else if (table) {
      host.appendChild(tableNode(table));
    } else if (list) {
      const tag = content.ordered ? 'ol' : 'ul';
      const node = el(tag);
      for (const li of list) appendInline(node.appendChild(el('li')), li);
      host.appendChild(node);
    } else if (note !== undefined) {
      const tone = kind || 'info';
      const glyph = tone === 'err' || tone === 'warn' ? 'warn' : tone === 'ok' ? 'check' : 'info';
      host.appendChild(
        el(
          'div',
          { class: `doc__note doc__note--${tone}` },
          icon(glyph, 14),
          el('div', {}, ...inlineNodes(note)),
        ),
      );
    }
    return host;
  }

  host.appendChild(el('p', {}, ...inlineNodes(content)));
  return host;
}

function tableNode({ head, rows }) {
  const table = el('table', { class: 'doc__table' });
  if (head?.length) {
    const tr = el('tr');
    for (const h of head) tr.appendChild(el('th', {}, ...inlineNodes(h)));
    table.appendChild(el('thead', {}, tr));
  }
  const body = el('tbody');
  for (const row of rows || []) {
    const tr = el('tr');
    for (const cell of row) appendInline(tr.appendChild(el('td')), cell);
    body.appendChild(tr);
  }
  table.appendChild(body);
  return table;
}

/* ── 搜索 ───────────────────────────────────────────────────────── */

/** 一条问答的可搜索文本（问题 + 别名 + 正文）。 */
function searchText(topic, doc) {
  if (doc.__search) return doc.__search;
  const parts = [topic.title, doc.q, ...(doc.tags || [])];

  const walk = (c) => {
    if (typeof c === 'string') return parts.push(c);
    if (Array.isArray(c)) return c.forEach(walk);
    if (c && typeof c === 'object') {
      if (c.code) parts.push(c.code);
      if (c.note) parts.push(c.note);
      if (c.list) c.list.forEach(walk);
      if (c.table) {
        (c.table.head || []).forEach(walk);
        (c.table.rows || []).forEach(walk);
      }
    }
  };
  (doc.a || []).forEach(walk);

  doc.__search = parts.join(' ').toLowerCase();
  return doc.__search;
}

function searchDocs(query) {
  const q = query.trim().toLowerCase();
  if (!q) return null;

  const words = q.split(/\s+/).filter(Boolean);
  const hits = [];

  for (const topic of ALL_TOPICS) {
    for (const [index, doc] of topic.docs.entries()) {
      const hay = searchText(topic, doc);
      // 每个词都要命中：多词查询本质上就是「与」
      if (!words.every((w) => hay.includes(w))) continue;

      const inQ = doc.q.toLowerCase().includes(q);
      const inTag = (doc.tags || []).some((t) => t.toLowerCase().includes(q));
      hits.push({ topic, doc, index, score: (inQ ? 3 : 0) + (inTag ? 2 : 0) + 1 });
    }
  }

  hits.sort((a, b) => b.score - a.score || a.topic.title.localeCompare(b.topic.title, 'zh-CN'));
  return hits;
}

/** 命中的上下文片段，命中的词包在 <mark> 里。 */
function snippetNode(text, words) {
  const lower = text.toLowerCase();
  let at = -1;
  for (const w of words) {
    const i = lower.indexOf(w);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return el('div', { class: 'docshot__hit' }, text.slice(0, 120) + (text.length > 120 ? '…' : ''));

  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + 110);
  const window_ = text.slice(start, end);
  const node = el('div', { class: 'docshot__hit' });

  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  for (const part of window_.split(re)) {
    if (!part) continue;
    const isHit = words.some((w) => part.toLowerCase() === w);
    node.appendChild(isHit ? el('mark', {}, part) : document.createTextNode(part));
  }
  if (start > 0) node.insertBefore(document.createTextNode('…'), node.firstChild);
  if (end < text.length) node.appendChild(document.createTextNode('…'));
  return node;
}

/* ── 卡片 ───────────────────────────────────────────────────────── */

const docDomId = (topicId, index) => `${topicId}--d${index}`;
const docHash = (topicId, index) => `d${index}`;

function buildCard(topic, doc, index) {
  const domId = docDomId(topic.id, index);
  const body = el('div', { class: 'doc__body' });
  let built = false;

  const card = el(
    'div',
    { class: 'doc', id: domId, 'data-doc': domId },
    el(
      'button',
      {
        class: 'doc__head',
        type: 'button',
        'aria-expanded': 'false',
        'aria-controls': domId + '-body',
        onclick: () => toggle(),
      },
      el('span', { class: 'doc__q' }, doc.q),
      el('span', { class: 'doc__chev' }, icon('chevron', 14)),
    ),
    body,
  );
  body.id = domId + '-body';

  function ensureBuilt() {
    if (built) return;
    built = true;
    (doc.a || []).forEach((block) => appendInline(body, block));

    if (doc.note) {
      const tone = doc.note.kind || 'info';
      const glyph = tone === 'err' || tone === 'warn' ? 'warn' : tone === 'ok' ? 'check' : 'info';
      body.appendChild(
        el(
          'div',
          { class: `doc__note doc__note--${tone}` },
          icon(glyph, 14),
          el('div', {}, ...inlineNodes(doc.note.text)),
        ),
      );
    }

    const links = (doc.related || [])
      .map((ref) => {
        const target = resolveDocRef(ref);
        const entry = target && DOC_INDEX.get(target);
        if (!entry) return null;
        return el(
          'button',
          {
            class: 'doc__rel',
            type: 'button',
            title: entry.doc.q,
            onclick: (e) => {
              e.preventDefault();
              e.stopPropagation();
              goToDoc(entry.topic.id, entry.index);
            },
          },
          icon('chevron', 11),
          `相关：${entry.topic.title}`,
        );
      })
      .filter(Boolean);

    if (links.length) body.appendChild(el('div', { class: 'doc__links' }, ...links));
  }

  function toggle(force) {
    const open = force === undefined ? !card.classList.contains('doc--open') : Boolean(force);
    if (open) ensureBuilt();
    card.classList.toggle('doc--open', open);
    card.querySelector('.doc__head').setAttribute('aria-expanded', String(open));

    if (open) {
      history.replaceState(null, '', `#/docs/${topic.id}/${docHash(topic.id, index)}`);
    } else if (location.hash.startsWith(`#/docs/${topic.id}/`)) {
      history.replaceState(null, '', `#/docs/${topic.id}`);
    }
    return open;
  }

  // 展开过的卡片会在切换主题时保留状态，不需要额外处理
  card.__open = (force) => toggle(force);
  card.__built = ensureBuilt;
  return card;
}

function goToDoc(topicId, index) {
  const card = document.getElementById(docDomId(topicId, index));
  if (!card) return;
  card.__built?.();
  card.__open(true);
  scrollTo(card);
  flash(card);
}

function scrollTo(node, offset = 16) {
  const main = document.querySelector('.main');
  if (!main || !node) return;
  const top = node.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - offset;
  main.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}

let flashTimer = null;
function flash(node) {
  node.style.transition = 'box-shadow .2s ease';
  const prev = node.style.boxShadow;
  node.style.boxShadow = '0 0 0 3px var(--link-bg-soft), var(--e3)';
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    node.style.boxShadow = prev;
  }, 1400);
}

/* ── 页面 ───────────────────────────────────────────────────────── */

export function renderDocs(root, route = {}) {
  /* 顶栏 */
  const searchInput = el('input', {
    class: 'input',
    type: 'search',
    placeholder: '搜问题、报错原文、指令…（Ctrl + K）',
    'aria-label': '搜索文档',
    autocomplete: 'off',
  });
  const hitCount = el('span', { class: 'badge badge--mono', hidden: true });

  const docTotal = ALL_TOPICS.reduce((n, t) => n + t.docs.length, 0);

  const head = el(
    'div',
    { class: 'dochead' },
    el('div', { class: 'hero__mesh', 'aria-hidden': 'true' }),
    el('div', { class: 'dochead__inner' },
      el('span', { class: 'eyebrow' }, '官方文档'),
      el('h1', { class: 'dochead__title' }, '几乎所有问题，这里都有答案'),
      el(
        'div',
        { class: 'dochead__lead' },
        `面板的完整使用说明：开服、Java 版本、配置、插件、联机、备份、报错排查，一共 ${docTotal} 条问答。`,
        '内容随面板一起离线保存，断网也能查。',
      ),
      el(
        'div',
        { class: 'dochead__tools' },
        el(
          'div',
          { class: 'docsearch' },
          icon('search', 15),
          searchInput,
          el('span', { class: 'docsearch__kbd' }, 'Ctrl K'),
        ),
        hitCount,
      ),
    ),
  );

  /* 左侧分类 */
  const navItems = [];
  const nav = el('div', { class: 'docsnav', 'aria-label': '文档分类' });
  for (const group of TOPICS_BY_GROUP) {
    nav.appendChild(el('div', { class: 'docsnav__group' }, group.label));
    for (const topic of group.topics) {
      const btn = el(
        'button',
        {
          class: 'docsnav__item',
          type: 'button',
          'aria-current': 'false',
          onclick: () => {
            api.filter(null);
            const sec = document.getElementById('sec-' + topic.id);
            if (sec) scrollTo(sec, 8);
          },
        },
        icon(topic.icon || 'book', 14),
        el('span', { class: 'truncate' }, topic.title),
        el('span', { class: 'docsnav__count' }, String(topic.docs.length)),
      );
      navItems.push({ topicId: topic.id, btn });
      nav.appendChild(btn);
    }
  }

  /* 正文：按专题分节 */
  const stream = el('div', { class: 'docsecs' });
  const sectionNodes = new Map();

  for (const topic of ALL_TOPICS) {
    const list = el('div', { class: 'doclist' });
    topic.docs.forEach((doc, i) => list.appendChild(buildCard(topic, doc, i)));

    const section = el(
      'section',
      { class: 'docsec', id: 'sec-' + topic.id },
      el('h2', { class: 'docsec__title' }, icon(topic.icon || 'book', 18), topic.title),
      topic.desc ? el('p', { class: 'docsec__desc' }, topic.desc) : null,
      list,
    );
    sectionNodes.set(topic.id, section);
    stream.appendChild(section);
  }

  /* 搜索结果容器 */
  const results = el('div', { class: 'docshots' });

  const content = el('div', {}, stream, results);

  const toTop = el(
    'button',
    {
      class: 'doctop',
      type: 'button',
      title: '回到顶部',
      'aria-label': '回到顶部',
      onclick: () => document.querySelector('.main')?.scrollTo({ top: 0, behavior: 'smooth' }),
    },
    icon('back', 15),
  );

  root.append(
    el('div', { class: 'docs' }, head, el('div', { class: 'docbody' }, nav, content)),
    toTop,
  );

  /* ── 交互 ─────────────────────────────────────────────────────── */

  const api = {
    filter(hits) {
      const searching = hits !== null;
      stream.hidden = searching;
      results.hidden = !searching;
      results.replaceChildren();

      if (!searching) {
        hitCount.hidden = true;
        return;
      }

      hitCount.hidden = false;
      hitCount.textContent = `${hits.length} 条结果`;

      if (!hits.length) {
        results.appendChild(
          el(
            'div',
            { class: 'empty' },
            el('div', { class: 'empty__art' }, icon('search', 22)),
            el('div', { class: 'empty__title' }, '没搜到'),
            el('div', { class: 'empty__desc' }, '换个说法试试 —— 也可以直接搜报错原文，比如 can\'t keep up、IllegalAccessError、token in login。'),
          ),
        );
        return;
      }

      const words = searchInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      for (const hit of hits) {
        const domId = docDomId(hit.topic.id, hit.index);
        results.appendChild(
          el(
            'button',
            {
              class: 'docshot',
              type: 'button',
              onclick: () => {
                // 退出搜索再跳，否则目标被搜索页遮着
                searchInput.value = '';
                api.filter(null);
                goToDoc(hit.topic.id, hit.index);
              },
            },
            el('div', { class: 'docshot__crumb' }, `${hit.topic.title} · 第 ${hit.index + 1} 条`),
            el('div', { class: 'docshot__title' }, hit.doc.q),
            snippetNode(searchText(hit.topic, hit.doc), words),
          ),
        );
      }
    },

    setActive(topicId) {
      for (const item of navItems) {
        item.btn.setAttribute('aria-current', String(item.topicId === topicId));
      }
    },
  };

  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => api.filter(searchDocs(searchInput.value)), 90);
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      searchInput.value = '';
      api.filter(null);
      searchInput.blur();
      return;
    }
    // 回车直接进第一条结果
    if (e.key === 'Enter') {
      const first = results.querySelector('.docshot');
      if (first) first.click();
    }
  });

  // Ctrl/Cmd + K 聚焦搜索框
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  };
  document.addEventListener('keydown', onKey);

  // 右侧分类高亮跟着滚动走
  const main = document.querySelector('.main');
  let raf = null;
  const onScroll = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = null;
      if (!main) return;
      const at = main.getBoundingClientRect().top + 80;
      let current = ALL_TOPICS[0]?.id;
      for (const [id, node] of sectionNodes) {
        if (node.getBoundingClientRect().top <= at) current = id;
      }
      if (current) api.setActive(current);
    });
  };
  main?.addEventListener('scroll', onScroll, { passive: true });

  /* ── 深链：#/docs/<topic>/<dN> ─────────────────────────────────── */

  const topic = route.topic && TOPIC_BY_ID.get(route.topic);
  if (topic) {
    api.setActive(topic.id);
    const index = route.item ? Number(String(route.item).replace(/^d/, '')) : NaN;
    if (Number.isInteger(index) && index >= 0 && index < topic.docs.length) {
      requestAnimationFrame(() => requestAnimationFrame(() => goToDoc(topic.id, index)));
    } else {
      requestAnimationFrame(() => {
        const sec = sectionNodes.get(topic.id);
        if (sec) scrollTo(sec, 0);
      });
    }
  } else {
    api.setActive(ALL_TOPICS[0]?.id);
  }

  /* 清理：视图切走时摘掉全局监听 */
  return () => {
    document.removeEventListener('keydown', onKey);
    main?.removeEventListener('scroll', onScroll);
    if (raf) cancelAnimationFrame(raf);
    clearTimeout(searchTimer);
    clearTimeout(flashTimer);
    api.filter(null);
  };
}
