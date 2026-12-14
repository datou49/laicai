/**
 * 课程 Markdown 解析器（纯函数，不访问 DOM）
 *
 * parseLevel(markdown) -> { frontmatter, blocks }
 *
 * 支持的块：
 * - frontmatter：文件开头 `---` 包裹的 `key: value`
 * - `#` ~ `######` 标题 -> { type:'heading', level, text }
 * - 段落（行内 **粗体**、*斜体*、`代码`、[文本](链接)）-> { type:'paragraph', html }
 * - 无序 / 有序列表 -> { type:'list', ordered, items }（items 为行内 HTML 字符串）
 * - `>` 引用 -> { type:'quote', html }（html 为含 <blockquote> 的完整片段）
 * - GFM 管道表格 -> { type:'table', headers, rows }（单元格为纯文本，由 UI 负责转义）
 * - `---` / `***` / `___` 分隔线 -> { type:'hr' }
 * - `:::callout 标题` … `:::` -> { type:'callout', title, html }（内容为 Markdown 文本）
 * - `:::quiz` / `:::decision` / `:::trade`（内容为 JSON）-> { type, data }
 *
 * 所有原文先做 HTML 转义再转换行内 Markdown，防止 XSS；未知块或 JSON 解析失败抛出带行号的错误。
 */
import { escapeHtml } from '../core/util.js';

const CUSTOM_TYPES = new Set(['callout', 'quiz', 'decision', 'trade']);
const EXPECT_VALUES = new Set(['filled', 'rejected', 'pending', 'any']);

const RE_FENCE = /^:::([A-Za-z][\w-]*)(?:\s+(.*))?$/;
const RE_HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const RE_HR = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const RE_UL = /^\s{0,3}[-*+]\s+(.+)$/;
const RE_OL = /^\s{0,3}\d+[.)]\s+(.+)$/;
const RE_UL_RAW = /^\s{0,3}[-*+]\s+/;
const RE_OL_RAW = /^\s{0,3}\d+[.)]\s+/;
const RE_QUOTE = /^\s{0,3}>\s?(.*)$/;

/** 构造带行号的错误 */
function fail(message, line) {
  const err = new Error(line ? `${message}（第 ${line} 行）` : message);
  err.line = line || null;
  return err;
}

/** 解析 frontmatter，返回 { frontmatter, nextIndex } */
function parseFrontmatter(lines) {
  if (!lines.length || lines[0].trim() !== '---') return { frontmatter: {}, nextIndex: 0 };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) throw fail('frontmatter 未闭合，缺少结束的 ---', 1);

  const frontmatter = {};
  for (let i = 1; i < end; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('#')) continue;
    const m = t.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!m) throw fail(`frontmatter 格式错误："${t}"`, i + 1);
    let val = m[2].trim();
    if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
      val = val.slice(1, -1);
    }
    frontmatter[m[1]] = val;
  }
  return { frontmatter, nextIndex: end + 1 };
}

/** 链接协议白名单，拒绝 javascript: 等危险协议 */
function safeUrl(raw) {
  const u = String(raw || '').trim();
  if (!u) return null;
  if (/^(?:https?:\/\/|mailto:)/i.test(u)) return u;
  if (/^(?:#|\/|\.\.?\/)/.test(u)) return u;
  // 其它带协议头的（如 javascript:、data:）一律拒绝
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return null;
  return u; // 相对路径
}

/**
 * 行内 Markdown -> 安全 HTML（已转义原文）
 * 支持 `代码`、[文本](链接)、**粗体**、*斜体*，换行转为 <br>
 */
export function renderInline(text) {
  const tokens = [];
  const stash = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000${idx}\u0000`;
  };

  let s = escapeHtml(String(text ?? ''));

  // 1. 行内代码（最先保护，内部不再解析 Markdown）
  s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${code}</code>`));

  // 2. 链接 [文本](链接)
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const safe = safeUrl(url);
    if (!safe) return label;
    const external = /^https?:\/\//i.test(safe);
    const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : '';
    return stash(`<a href="${safe}"${attrs}>${label}</a>`);
  });

  // 3. 粗体 **text**
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');

  // 4. 斜体 *text*
  s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');

  // 5. 还原占位符（允许链接文本里嵌套代码等）
  for (let k = 0; k <= tokens.length && s.includes('\u0000'); k++) {
    s = s.replace(/\u0000(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] ?? '');
  }

  return s.replace(/\n/g, '<br>');
}

/** 去掉行内 Markdown 标记，得到纯文本（用于标题 text） */
function stripInline(text) {
  return String(text ?? '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/\*([^*\n]+?)\*/g, '$1')
    .trim();
}

/** 判断表格分隔行（如 | --- | :---: |） */
function isTableSeparator(line) {
  const t = String(line || '').trim();
  if (!t.includes('|') || !t.includes('-')) return false;
  return /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/.test(t);
}

/** 拆分表格行（支持 \| 转义） */
function splitTableRow(line) {
  let s = String(line || '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/** 是否为会打断段落的块起始行 */
function startsBlock(lines, idx) {
  const t = lines[idx].text;
  if (!t.trim()) return true;
  if (/^\s{0,3}(?:#{1,6}\s|>|:::)/.test(t)) return true;
  if (RE_HR.test(t)) return true;
  if (RE_UL_RAW.test(t) || RE_OL_RAW.test(t)) return true;
  if (t.includes('|') && idx + 1 < lines.length && isTableSeparator(lines[idx + 1].text)) return true;
  return false;
}

/** 校验 JSON 自定义块的基础结构 */
function validateBlockData(type, data, line) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw fail(`:::${type} 块的内容必须是 JSON 对象`, line);
  }
  const needStr = (key) => {
    if (typeof data[key] !== 'string' || !data[key].trim()) {
      throw fail(`:::${type} 块缺少字段 "${key}"`, line);
    }
  };

  needStr('id');
  if (type === 'quiz') {
    needStr('question');
    needStr('explain');
    if (!Array.isArray(data.options) || data.options.length < 2) {
      throw fail(':::quiz 块 options 必须至少包含 2 个选项', line);
    }
    const okIndex = (x) => Number.isInteger(x) && x >= 0 && x < data.options.length;
    if (Array.isArray(data.answer)) {
      if (!data.answer.length || !data.answer.every(okIndex)) {
        throw fail(':::quiz 块 answer 下标越界或为空数组', line);
      }
    } else if (!okIndex(data.answer)) {
      throw fail(':::quiz 块 answer 必须为有效选项下标（0 起）或下标数组', line);
    }
  } else if (type === 'decision') {
    needStr('title');
    needStr('prompt');
    needStr('explain');
    if (!Array.isArray(data.options) || data.options.length < 2) {
      throw fail(':::decision 块 options 必须至少包含 2 个选项', line);
    }
    if (!Number.isInteger(data.best) || data.best < 0 || data.best >= data.options.length) {
      throw fail(':::decision 块 best 必须为有效选项下标（0 起）', line);
    }
  } else if (type === 'trade') {
    needStr('title');
    needStr('prompt');
    needStr('explain');
    if (data.kind !== 'order' && data.kind !== 'fund') {
      throw fail(':::trade 块 kind 必须为 "order" 或 "fund"', line);
    }
    if (!EXPECT_VALUES.has(data.expect)) {
      throw fail(':::trade 块 expect 必须为 filled/rejected/pending/any 之一', line);
    }
    if (data.kind === 'order') {
      needStr('dataset');
      needStr('date');
      if (!data.asset || typeof data.asset !== 'object' || Array.isArray(data.asset)) {
        throw fail(':::trade 块缺少 asset 对象', line);
      }
      if (data.side !== 'buy' && data.side !== 'sell') {
        throw fail(':::trade 块 side 必须为 "buy" 或 "sell"', line);
      }
      if (data.orderType !== 'market' && data.orderType !== 'limit') {
        throw fail(':::trade 块 orderType 必须为 "market" 或 "limit"', line);
      }
      if (!Number.isFinite(data.qty) || data.qty <= 0) {
        throw fail(':::trade 块 qty 必须为正数', line);
      }
    } else {
      needStr('action');
      if (!data.fund || typeof data.fund !== 'object' || Array.isArray(data.fund)) {
        throw fail(':::trade 块缺少 fund 对象', line);
      }
      if (!Number.isFinite(data.amount) || data.amount <= 0) {
        throw fail(':::trade 块 amount 必须为正数', line);
      }
    }
  }
}

/** 把 AST 块序列化为 HTML 字符串（用于 callout / quote 内部 Markdown 文本） */
function blocksToHtml(blocks) {
  return blocks
    .map((b) => {
      switch (b.type) {
        case 'heading':
          return `<h${b.level}>${escapeHtml(b.text)}</h${b.level}>`;
        case 'paragraph':
          return `<p>${b.html}</p>`;
        case 'list': {
          const tag = b.ordered ? 'ol' : 'ul';
          return `<${tag}>${b.items.map((it) => `<li>${it}</li>`).join('')}</${tag}>`;
        }
        case 'quote':
          return b.html;
        case 'table': {
          const head = `<thead><tr>${b.headers.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>`;
          const body = `<tbody>${b.rows
            .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
            .join('')}</tbody>`;
          return `<table>${head}${body}</table>`;
        }
        case 'hr':
          return '<hr>';
        default:
          return '';
      }
    })
    .join('');
}

/**
 * 解析块列表
 * @param {{text:string,no:number}[]} lines 带原始行号的行
 * @param {{allowCustom?:boolean}} opts
 */
function parseBlockList(lines, { allowCustom = true } = {}) {
  const blocks = [];
  const n = lines.length;
  let i = 0;

  while (i < n) {
    const raw = lines[i].text;
    const no = lines[i].no;
    const trimmed = raw.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // ---------- 自定义围栏块 ----------
    const fence = trimmed.match(RE_FENCE);
    if (fence) {
      const type = fence[1].toLowerCase();
      const title = (fence[2] || '').trim();
      if (!allowCustom) throw fail(`此处不支持嵌套自定义块 :::${type}`, no);
      if (!CUSTOM_TYPES.has(type)) throw fail(`未知的自定义块类型 ":::${type}"`, no);

      let j = i + 1;
      const inner = [];
      let closed = false;
      while (j < n) {
        if (lines[j].text.trim() === ':::') {
          closed = true;
          break;
        }
        inner.push(lines[j]);
        j++;
      }
      if (!closed) throw fail(`:::${type} 块缺少结束标记 :::`, no);

      if (type === 'callout') {
        const innerBlocks = parseBlockList(inner, { allowCustom: false });
        blocks.push({ type: 'callout', title, html: blocksToHtml(innerBlocks) });
      } else {
        const jsonText = inner.map((x) => x.text).join('\n').trim();
        if (!jsonText) throw fail(`:::${type} 块内容为空，应为 JSON`, no);
        let data;
        try {
          data = JSON.parse(jsonText);
        } catch (e) {
          const err = new Error(`:::${type} 块的 JSON 解析失败（第 ${no} 行）：${e.message}`);
          err.line = no;
          throw err;
        }
        validateBlockData(type, data, no);
        blocks.push({ type, data });
      }
      i = j + 1;
      continue;
    }
    if (trimmed === ':::') throw fail('意外的 ":::" 结束标记，没有对应的开始块', no);
    if (/^:::/.test(trimmed)) throw fail(`无法识别的自定义块："${trimmed}"`, no);

    // ---------- 标题 ----------
    const hm = raw.match(RE_HEADING);
    if (hm) {
      blocks.push({ type: 'heading', level: hm[1].length, text: stripInline(hm[2]) });
      i++;
      continue;
    }

    // ---------- 分隔线 ----------
    if (RE_HR.test(raw)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // ---------- 引用 ----------
    if (/^\s{0,3}>/.test(raw)) {
      const inner = [];
      while (i < n && /^\s{0,3}>/.test(lines[i].text)) {
        const m = lines[i].text.match(RE_QUOTE);
        inner.push({ text: m ? m[1] : '', no: lines[i].no });
        i++;
      }
      const innerBlocks = parseBlockList(inner, { allowCustom: false });
      blocks.push({ type: 'quote', html: `<blockquote>${blocksToHtml(innerBlocks)}</blockquote>` });
      continue;
    }

    // ---------- 表格 ----------
    if (raw.includes('|') && i + 1 < n && isTableSeparator(lines[i + 1].text)) {
      const headers = splitTableRow(raw).map((c) => stripInline(c));
      const rows = [];
      i += 2;
      while (i < n) {
        const t = lines[i].text;
        if (!t.trim() || !t.includes('|')) break;
        const cells = splitTableRow(t).map((c) => stripInline(c));
        while (cells.length < headers.length) cells.push('');
        rows.push(cells.slice(0, headers.length));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // ---------- 列表 ----------
    const ulm = raw.match(RE_UL);
    const olm = raw.match(RE_OL);
    if (ulm || olm) {
      const ordered = !ulm;
      const items = [];
      while (i < n) {
        const t = lines[i].text;
        const m = ordered ? t.match(RE_OL) : t.match(RE_UL);
        if (m) {
          items.push(m[1]);
          i++;
          continue;
        }
        // 缩进续行归入上一项
        if (
          items.length &&
          t.trim() &&
          /^\s{2,}/.test(t) &&
          !/^\s{0,3}(?:[-*+]\s|\d+[.)]\s|>|#{1,6}\s|:::)/.test(t) &&
          !RE_HR.test(t)
        ) {
          items[items.length - 1] += '\n' + t.trim();
          i++;
          continue;
        }
        break;
      }
      blocks.push({ type: 'list', ordered, items: items.map((it) => renderInline(it)) });
      continue;
    }

    // ---------- 段落 ----------
    const para = [trimmed];
    i++;
    while (i < n && !startsBlock(lines, i)) {
      para.push(lines[i].text.trim());
      i++;
    }
    blocks.push({ type: 'paragraph', html: renderInline(para.join('\n')) });
  }

  return blocks;
}

/**
 * 解析一关 Markdown 课程
 * @param {string} markdown
 * @returns {{ frontmatter: Record<string,string>, blocks: object[] }}
 */
export function parseLevel(markdown) {
  if (typeof markdown !== 'string') throw new TypeError('parseLevel 需要传入 Markdown 字符串');
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rawLines = normalized.split('\n');
  const { frontmatter, nextIndex } = parseFrontmatter(rawLines);
  const lines = [];
  for (let i = nextIndex; i < rawLines.length; i++) lines.push({ text: rawLines[i], no: i + 1 });
  const blocks = parseBlockList(lines, { allowCustom: true });
  return { frontmatter, blocks };
}

export default parseLevel;
