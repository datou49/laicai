/**
 * 内容层测试：parser 解析、loader 加载、manifest 与 7 关字段校验，
 * 以及在依赖就绪时用 sim 引擎实际执行 trade 块校验 expect。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseLevel } from '../js/content/parser.js';
import { loadManifest, loadLevel, loadAllLevels, clearContentCache } from '../js/content/loader.js';
import { todayStr } from '../js/core/util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT_DIR = path.join(ROOT, 'content');
const LEVELS_DIR = path.join(CONTENT_DIR, 'levels');
const REPLAY_DIR = path.join(CONTENT_DIR, 'replay');
const ENGINE_FILE = path.join(ROOT, 'js', 'sim', 'engine.js');

const LEVEL_IDS = ['stock-01', 'stock-02', 'stock-03', 'fund-01', 'fund-02', 'fund-03', 'us-01'];
const TRACK_IDS = ['stock', 'fund', 'us'];
const EXPECT_VALUES = ['filled', 'rejected', 'pending', 'any'];

// 每关交互块数量（SPEC 第 5 节）
const EXPECTED_COUNTS = {
  'stock-01': { quiz: 2, decision: 1, trade: 0 },
  'stock-02': { quiz: 2, decision: 1, trade: 1 },
  'stock-03': { quiz: 3, decision: 1, trade: 2 },
  'fund-01': { quiz: 2, decision: 1, trade: 0 },
  'fund-02': { quiz: 3, decision: 1, trade: 1 },
  'fund-03': { quiz: 2, decision: 1, trade: 1 },
  'us-01': { quiz: 2, decision: 1, trade: 1 },
};

// SPEC 第 3 节固定数据集中本课程引用到的资产
const EXPECTED_TRADE_ASSETS = {
  'cn-2024-924': {
    sh510300: {
      market: 'CN',
      secid: '1.510300',
      code: '510300',
      name: '沪深300ETF',
      type: 'etf',
      board: 'main',
      currency: 'CNY',
      t0: false,
    },
  },
  'us-2020-covid': {
    us_aapl: {
      market: 'US',
      secid: '105.AAPL',
      code: 'AAPL',
      name: '苹果',
      type: 'stock',
      currency: 'USD',
    },
  },
};

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function readLevelFile(id) {
  return fs.readFileSync(path.join(LEVELS_DIR, `${id}.md`), 'utf8');
}

function readManifestFile() {
  return JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, 'manifest.json'), 'utf8'));
}

function listReplayFiles() {
  try {
    return fs.readdirSync(REPLAY_DIR).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
}

const datasetMemory = new Map();
function readDataset(id) {
  if (!datasetMemory.has(id)) {
    const file = path.join(REPLAY_DIR, `${id}.json`);
    if (!fs.existsSync(file)) throw new Error(`缺少历史数据集文件：content/replay/${id}.json`);
    datasetMemory.set(id, JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  return datasetMemory.get(id);
}

/** 用本地文件模拟 fetch，便于测试 loader（不依赖外网） */
function installFetchMock(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (typeof handler === 'function') {
      const custom = await handler(String(url));
      if (custom) return custom;
    }
    const rel = String(url).replace(/^\.\//, '');
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(CONTENT_DIR + path.sep)) return new Response('forbidden', { status: 403 });
    if (!fs.existsSync(file)) return new Response('not found', { status: 404 });
    return new Response(fs.readFileSync(file), { status: 200 });
  };
  return () => {
    globalThis.fetch = original;
  };
}

/** 读取全部关卡（直接读文件，用于字段校验，不受 loader 缓存影响） */
function readAllLevels() {
  return LEVEL_IDS.map((id) => {
    const parsed = parseLevel(readLevelFile(id));
    return { id, ...parsed };
  });
}

function blocksOfType(blocks, type) {
  return blocks.filter((b) => b.type === type);
}

function interactiveBlocks(blocks) {
  return blocks.filter((b) => ['quiz', 'decision', 'trade'].includes(b.type));
}

function assertNonEmptyString(value, label) {
  assert.equal(typeof value, 'string', `${label} 应为字符串`);
  assert.ok(value.trim().length > 0, `${label} 不能为空`);
}

// ---------------------------------------------------------------------------
// parser
// ---------------------------------------------------------------------------

test('parser：frontmatter、标题、段落与行内 Markdown', () => {
  const md = [
    '---',
    'id: demo-01',
    'title: 中文标题',
    'minutes: 10',
    "quoted: '带引号的值'",
    '---',
    '',
    '## 二级 **标题**',
    '',
    '一段 **粗体**、*斜体*、`代码`，还有 [链接](https://example.com)。',
    '',
  ].join('\n');
  const { frontmatter, blocks } = parseLevel(md);
  assert.equal(frontmatter.id, 'demo-01');
  assert.equal(frontmatter.title, '中文标题');
  assert.equal(frontmatter.quoted, '带引号的值');
  assert.deepEqual(blocks[0], { type: 'heading', level: 2, text: '二级 标题' });
  assert.equal(blocks[1].type, 'paragraph');
  assert.match(blocks[1].html, /<strong>粗体<\/strong>/);
  assert.match(blocks[1].html, /<em>斜体<\/em>/);
  assert.match(blocks[1].html, /<code>代码<\/code>/);
  assert.match(blocks[1].html, /<a href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer">链接<\/a>/);
});

test('parser：HTML 转义与危险链接（防 XSS）', () => {
  const { blocks } = parseLevel('5 < 10 & 20 > 1\n\n<script>alert(1)</script>\n\n[点我](javascript:alert)');
  assert.equal(blocks[0].type, 'paragraph');
  assert.match(blocks[0].html, /&lt;/);
  assert.match(blocks[0].html, /&amp;/);
  assert.ok(!blocks[0].html.includes('<script'));
  assert.equal(blocks[1].html, '&lt;script&gt;alert(1)&lt;/script&gt;');
  // javascript: 协议被拒绝，只保留文字
  assert.equal(blocks[2].html, '点我');
  assert.ok(!blocks[2].html.includes('href='));
});

test('parser：无序/有序列表、引用、GFM 表格、分隔线', () => {
  const md = [
    '# 标题',
    '',
    '- 第一项',
    '- 第二项 **加粗**',
    '',
    '1. 甲',
    '2. 乙',
    '',
    '> 引用 **重点**',
    '',
    '| 名称 | 数量 |',
    '| --- | :---: |',
    '| 苹果 | **5** |',
    '| 香蕉 | 3 |',
    '',
    '---',
    '',
  ].join('\n');
  const { blocks } = parseLevel(md);
  const types = blocks.map((b) => b.type);
  assert.deepEqual(types, ['heading', 'list', 'list', 'quote', 'table', 'hr']);

  const [ul, ol] = blocks.filter((b) => b.type === 'list');
  assert.equal(ul.ordered, false);
  assert.deepEqual(ul.items, ['第一项', '第二项 <strong>加粗</strong>']);
  assert.equal(ol.ordered, true);
  assert.deepEqual(ol.items, ['甲', '乙']);

  assert.equal(blocks[3].type, 'quote');
  // quote.html 为完整 HTML（含 <blockquote>），UI 直接插入
  assert.equal(blocks[3].html, '<blockquote><p>引用 <strong>重点</strong></p></blockquote>');

  // 表格单元格为纯文本（行内标记被剥离），由 UI 统一转义
  assert.deepEqual(blocks[4].headers, ['名称', '数量']);
  assert.deepEqual(blocks[4].rows, [
    ['苹果', '5'],
    ['香蕉', '3'],
  ]);
});

test('parser：callout 内容按 Markdown 解析', () => {
  const md = [':::callout 本关目标', '先看 **重点**。', '', '- 甲', '- 乙', ':::'].join('\n');
  const { blocks } = parseLevel(md);
  assert.equal(blocks.length, 1);
  const block = blocks[0];
  assert.equal(block.type, 'callout');
  assert.equal(block.title, '本关目标');
  assert.match(block.html, /<p>先看 <strong>重点<\/strong>。<\/p>/);
  assert.match(block.html, /<ul><li>甲<\/li><li>乙<\/li><\/ul>/);
});

test('parser：quiz / decision / trade JSON 块', () => {
  const quiz = {
    id: 'q1',
    question: '选两个',
    options: ['a', 'b', 'c'],
    answer: [0, 2],
    multiple: true,
    explain: '因为 a、c 正确',
    points: ['知识点A'],
  };
  const decision = {
    id: 'd1',
    title: '怎么选',
    prompt: '场景',
    options: ['错', '对'],
    best: 1,
    explain: '解释',
    points: ['知识点B'],
  };
  const trade = {
    id: 't1',
    title: '买一手',
    prompt: '下单',
    kind: 'order',
    mode: 'replay',
    dataset: 'cn-2024-924',
    date: '2024-09-27',
    asset: {
      market: 'CN',
      secid: '1.510300',
      code: '510300',
      name: '沪深300ETF',
      type: 'etf',
      board: 'main',
      currency: 'CNY',
      t0: false,
    },
    side: 'buy',
    orderType: 'market',
    qty: 100,
    expect: 'filled',
    explain: '成交',
    points: ['知识点C'],
  };
  const fund = {
    id: 't2',
    title: '申购',
    prompt: '申购基金',
    kind: 'fund',
    action: 'subscribe',
    fund: { code: '000001', name: '华夏成长混合', shareClass: 'A' },
    amount: 1000,
    expect: 'pending',
    explain: '待确认',
  };
  const md = [
    ':::quiz',
    JSON.stringify(quiz, null, 2),
    ':::',
    ':::decision',
    JSON.stringify(decision),
    ':::',
    ':::trade',
    JSON.stringify(trade, null, 2),
    ':::',
    ':::trade',
    JSON.stringify(fund),
    ':::',
  ].join('\n');
  const { blocks } = parseLevel(md);
  assert.deepEqual(
    blocks.map((b) => b.type),
    ['quiz', 'decision', 'trade', 'trade'],
  );
  assert.deepEqual(blocks[0].data, quiz);
  assert.deepEqual(blocks[1].data, decision);
  assert.deepEqual(blocks[2].data, trade);
  assert.deepEqual(blocks[3].data, fund);
});

test('parser：未知块、JSON 解析失败、未闭合围栏均抛出带行号的错误', () => {
  assert.throws(() => parseLevel(':::foo\n内容\n:::'), /未知的自定义块类型.*第 1 行/);
  assert.throws(() => parseLevel(':::quiz\n{ "id": "x", }\n:::'), /JSON 解析失败（第 1 行）/);
  assert.throws(() => parseLevel(':::callout 标题\n没有结束'), /缺少结束标记 :::.*第 1 行/);
  assert.throws(
    () => parseLevel(':::trade\n{"id":"x","title":"t","prompt":"p","kind":"order","expect":"filled","explain":"e"}\n:::'),
    /缺少字段 "dataset".*第 1 行/,
  );
  assert.throws(() => parseLevel(':::quiz\n{"id":"x","question":"q","options":["a"],"answer":0,"explain":"e"}\n:::'), /至少包含 2 个选项/);
  assert.throws(() => parseLevel('---\nid: x\n'), /frontmatter 未闭合/);
  assert.throws(() => parseLevel(':::\n'), /意外的 ":::"/);
});

test('parser：CRLF 行尾与空输入', () => {
  const { frontmatter, blocks } = parseLevel('---\r\nid: crlf\r\n---\r\n\r\n# 标题\r\n\r\n正文\r\n');
  assert.equal(frontmatter.id, 'crlf');
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'paragraph');
  assert.deepEqual(parseLevel(''), { frontmatter: {}, blocks: [] });
});

// ---------------------------------------------------------------------------
// loader
// ---------------------------------------------------------------------------

test('loader：加载 manifest、单关与全部关卡', async () => {
  const restore = installFetchMock();
  try {
    clearContentCache();
    const manifest = await loadManifest();
    assert.equal(manifest.version, 1);
    assert.equal(manifest.tracks.length, 3);
    assert.equal(manifest.levels.length, 7);

    const level = await loadLevel('stock-03');
    assert.equal(level.id, 'stock-03');
    assert.equal(level.title, 'A 股交易规则');
    assert.equal(level.meta.id, 'stock-03');
    assert.equal(level.frontmatter.id, 'stock-03');
    assert.ok(Array.isArray(level.blocks) && level.blocks.length > 0);
    assert.ok(blocksOfType(level.blocks, 'trade').length === 2);

    const all = await loadAllLevels();
    assert.deepEqual(
      all.map((l) => l.id),
      LEVEL_IDS,
    );
  } finally {
    restore();
    clearContentCache();
  }
});

test('loader：未知关卡与 HTTP 失败抛出中文错误', async () => {
  const restore = installFetchMock(async (url) => (url.includes('manifest.json') ? new Response('x', { status: 500 }) : null));
  try {
    clearContentCache();
    await assert.rejects(loadManifest(), /课程目录加载失败（HTTP 500）/);
  } finally {
    restore();
  }

  const restore2 = installFetchMock();
  try {
    clearContentCache();
    await assert.rejects(loadLevel('not-exist'), /找不到关卡：not-exist/);
  } finally {
    restore2();
    clearContentCache();
  }
});

// ---------------------------------------------------------------------------
// manifest 与关卡字段
// ---------------------------------------------------------------------------

test('manifest：版本、track 与 7 关顺序、字段完整', () => {
  const manifest = readManifestFile();
  assert.equal(manifest.version, 1);
  assert.ok(Array.isArray(manifest.tracks));
  assert.deepEqual(
    manifest.tracks.map((t) => t.id),
    TRACK_IDS,
  );
  for (const track of manifest.tracks) {
    assertNonEmptyString(track.id, 'track.id');
    assertNonEmptyString(track.title, 'track.title');
    assertNonEmptyString(track.subtitle, 'track.subtitle');
    assertNonEmptyString(track.icon, 'track.icon');
  }

  assert.ok(Array.isArray(manifest.levels));
  assert.equal(manifest.levels.length, 7);
  assert.deepEqual(
    manifest.levels.map((l) => l.id),
    LEVEL_IDS,
  );
  assert.deepEqual(
    manifest.levels.map((l) => l.track),
    ['stock', 'stock', 'stock', 'fund', 'fund', 'fund', 'us'],
  );
  assert.deepEqual(
    manifest.levels.map((l) => l.order),
    [1, 2, 3, 4, 5, 6, 7],
  );

  const trackIds = new Set(manifest.tracks.map((t) => t.id));
  const levelIds = new Set();
  for (const level of manifest.levels) {
    assertNonEmptyString(level.id, 'level.id');
    assert.ok(!levelIds.has(level.id), `关卡 id 重复：${level.id}`);
    levelIds.add(level.id);
    assert.equal(level.file, `levels/${level.id}.md`);
    assertNonEmptyString(level.title, `${level.id}.title`);
    assertNonEmptyString(level.subtitle, `${level.id}.subtitle`);
    assert.ok(trackIds.has(level.track), `${level.id} 的 track 不存在`);
    assert.ok(Number.isInteger(level.minutes) && level.minutes > 0, `${level.id}.minutes 无效`);
    assert.ok(['CN', 'US', 'FUND'].includes(level.market), `${level.id}.market 无效`);
    assert.ok(fs.existsSync(path.join(CONTENT_DIR, level.file)), `缺少关卡文件 ${level.file}`);
  }
});

test('关卡：frontmatter 与 manifest 一致，开头为「本关目标」callout', () => {
  const manifest = readManifestFile();
  const all = readAllLevels();
  for (const level of all) {
    const meta = manifest.levels.find((l) => l.id === level.id);
    assert.ok(meta, `manifest 缺少 ${level.id}`);
    assert.equal(level.frontmatter.id, meta.id);
    assert.equal(level.frontmatter.title, meta.title);
    assert.equal(level.frontmatter.track, meta.track);
    assert.equal(level.frontmatter.minutes, String(meta.minutes));

    assert.ok(level.blocks.length > 0, `${level.id} 没有内容块`);
    assert.equal(level.blocks[0].type, 'callout', `${level.id} 开头应为 callout`);
    assert.equal(level.blocks[0].title, '本关目标');
    assert.ok(level.blocks[0].html.trim().length > 0, `${level.id} 本关目标 callout 为空`);
  }
});

test('关卡：交互块数量、id 唯一、quiz/decision/trade 字段完整', () => {
  const all = readAllLevels();
  const allIds = new Set();
  let totalQuiz = 0;
  let totalDecision = 0;
  let totalTrade = 0;

  for (const level of all) {
    const counts = { quiz: 0, decision: 0, trade: 0 };
    for (const block of interactiveBlocks(level.blocks)) {
      counts[block.type] += 1;
      const data = block.data;
      assertNonEmptyString(data.id, `${level.id} 交互块 id`);
      assert.ok(!allIds.has(data.id), `交互块 id 重复：${data.id}`);
      allIds.add(data.id);

      if (block.type === 'quiz') {
        totalQuiz += 1;
        assertNonEmptyString(data.question, `${data.id}.question`);
        assert.ok(Array.isArray(data.options) && data.options.length >= 2, `${data.id}.options 无效`);
        for (const opt of data.options) assertNonEmptyString(opt, `${data.id}.options 项`);
        assertNonEmptyString(data.explain, `${data.id}.explain`);
        assert.ok(Array.isArray(data.points) && data.points.length > 0, `${data.id}.points 不能为空`);
        for (const p of data.points) assertNonEmptyString(p, `${data.id}.points 项`);

        if (Array.isArray(data.answer)) {
          assert.ok(data.answer.length > 0, `${data.id}.answer 不能为空`);
          assert.equal(data.multiple, true, `${data.id} 多选答案应标注 multiple:true`);
          assert.equal(new Set(data.answer).size, data.answer.length, `${data.id}.answer 有重复下标`);
          for (const idx of data.answer) {
            assert.ok(Number.isInteger(idx) && idx >= 0 && idx < data.options.length, `${data.id}.answer 下标越界`);
          }
        } else {
          assert.ok(
            Number.isInteger(data.answer) && data.answer >= 0 && data.answer < data.options.length,
            `${data.id}.answer 下标无效`,
          );
        }
      } else if (block.type === 'decision') {
        totalDecision += 1;
        assertNonEmptyString(data.title, `${data.id}.title`);
        assertNonEmptyString(data.prompt, `${data.id}.prompt`);
        assertNonEmptyString(data.explain, `${data.id}.explain`);
        assert.ok(Array.isArray(data.options) && data.options.length >= 2, `${data.id}.options 无效`);
        for (const opt of data.options) assertNonEmptyString(opt, `${data.id}.options 项`);
        assert.ok(
          Number.isInteger(data.best) && data.best >= 0 && data.best < data.options.length,
          `${data.id}.best 下标无效`,
        );
        assert.ok(Array.isArray(data.points) && data.points.length > 0, `${data.id}.points 不能为空`);
        for (const p of data.points) assertNonEmptyString(p, `${data.id}.points 项`);
      } else {
        totalTrade += 1;
        assertNonEmptyString(data.title, `${data.id}.title`);
        assertNonEmptyString(data.prompt, `${data.id}.prompt`);
        assertNonEmptyString(data.explain, `${data.id}.explain`);
        assert.ok(EXPECT_VALUES.includes(data.expect), `${data.id}.expect 无效`);

        if (data.kind === 'order') {
          assertNonEmptyString(data.dataset, `${data.id}.dataset`);
          assert.match(data.date, /^\d{4}-\d{2}-\d{2}$/, `${data.id}.date 格式错误`);
          assert.ok(['buy', 'sell'].includes(data.side), `${data.id}.side 无效`);
          assert.ok(['market', 'limit'].includes(data.orderType), `${data.id}.orderType 无效`);
          assert.ok(Number.isInteger(data.qty) && data.qty > 0, `${data.id}.qty 无效`);
          if (data.orderType === 'limit') {
            assert.ok(Number.isFinite(data.limitPrice) && data.limitPrice > 0, `${data.id}.limitPrice 无效`);
          }
          const asset = data.asset;
          assert.ok(asset && typeof asset === 'object', `${data.id}.asset 缺失`);
          for (const key of ['market', 'secid', 'code', 'name', 'type', 'currency']) {
            assertNonEmptyString(asset[key], `${data.id}.asset.${key}`);
          }
          assert.ok(['CN', 'US'].includes(asset.market), `${data.id}.asset.market 无效`);
          assert.ok(['stock', 'etf', 'index'].includes(asset.type), `${data.id}.asset.type 无效`);
          assert.equal(typeof asset.t0, 'boolean', `${data.id}.asset.t0 应为布尔值`);
          if (asset.market === 'CN') {
            assert.ok(['main', 'gem', 'star', 'st', 'bj'].includes(asset.board), `${data.id}.asset.board 无效`);
            assert.equal(asset.currency, 'CNY');
          } else {
            assert.ok(asset.board === undefined || asset.board === null, `${data.id} 美股 asset 不应有 board`);
            assert.equal(asset.currency, 'USD');
          }
        } else {
          assert.equal(data.kind, 'fund');
          assertNonEmptyString(data.action, `${data.id}.action`);
          assert.ok(data.fund && typeof data.fund === 'object', `${data.id}.fund 缺失`);
          assertNonEmptyString(data.fund.code, `${data.id}.fund.code`);
          assertNonEmptyString(data.fund.name, `${data.id}.fund.name`);
          assert.ok(['A', 'C'].includes(data.fund.shareClass), `${data.id}.fund.shareClass 无效`);
          assert.ok(Number.isFinite(data.amount) && data.amount > 0, `${data.id}.amount 无效`);
        }
      }
    }
    assert.deepEqual(counts, EXPECTED_COUNTS[level.id], `${level.id} 交互块数量不符合 SPEC`);
  }

  assert.equal(allIds.size, totalQuiz + totalDecision + totalTrade);
  assert.equal(totalQuiz, 16);
  assert.equal(totalDecision, 7);
  assert.equal(totalTrade, 6);
});

test('关卡：trade 块引用 SPEC 固定数据集、资产与日期', () => {
  const all = readAllLevels();
  const trades = all.flatMap((level) =>
    blocksOfType(level.blocks, 'trade').map((b) => ({ levelId: level.id, data: b.data })),
  );
  assert.equal(trades.length, 6);

  const orderTrades = trades.filter((t) => t.data.kind === 'order');
  assert.equal(orderTrades.length, 5);

  for (const { levelId, data } of orderTrades) {
    assert.ok(['cn-2024-924', 'us-2020-covid'].includes(data.dataset), `${levelId}/${data.id} dataset 不在固定数据集内`);
    const allowed = EXPECTED_TRADE_ASSETS[data.dataset];
    assert.ok(allowed, `${data.dataset} 未在测试中登记`);

    const expected = Object.values(allowed).find((a) => a.secid === data.asset.secid);
    assert.ok(expected, `${data.asset.secid} 不属于 ${data.dataset} 的固定资产`);
    for (const key of ['market', 'secid', 'code', 'name', 'type', 'currency']) {
      assert.equal(data.asset[key], expected[key], `${data.id}.asset.${key} 与固定数据集不一致`);
    }
    if (expected.board) assert.equal(data.asset.board, expected.board);
    if (data.asset.market === 'US') assert.ok(data.asset.board === undefined || data.asset.board === null);
    if ('t0' in expected) assert.equal(data.asset.t0, expected.t0);

    if (data.dataset === 'cn-2024-924') {
      assert.ok(['2024-09-27', '2024-10-08'].includes(data.date), `${data.id} 选择了数据集外的非交易日`);
    } else {
      assert.match(data.date, /^2020-0[34]-\d{2}$/, `${data.id} 美股交易日期应在 2020-03/04 内`);
    }
  }

  // 指定场景：stock-03 两笔 trade 先买后卖、共用 lesson 临时账户
  const stock03 = all.find((l) => l.id === 'stock-03');
  const [buy, sell] = blocksOfType(stock03.blocks, 'trade').map((b) => b.data);
  assert.equal(buy.kind, 'order');
  assert.equal(sell.kind, 'order');
  assert.equal(buy.account, 'lesson');
  assert.equal(sell.account, 'lesson');
  assert.equal(buy.side, 'buy');
  assert.equal(sell.side, 'sell');
  assert.equal(buy.qty, 100);
  assert.equal(sell.qty, 100);
  assert.equal(buy.expect, 'filled');
  assert.equal(sell.expect, 'rejected');
  assert.equal(buy.dataset, sell.dataset);
  assert.equal(buy.date, sell.date);
  assert.deepEqual(buy.asset, sell.asset);

  // fund-02：1000 元申购 000001 华夏成长混合 A
  const fund02 = all.find((l) => l.id === 'fund-02');
  const fundTrade = blocksOfType(fund02.blocks, 'trade')[0].data;
  assert.equal(fundTrade.kind, 'fund');
  assert.equal(fundTrade.action, 'subscribe');
  assert.equal(fundTrade.fund.code, '000001');
  assert.equal(fundTrade.fund.name, '华夏成长混合');
  assert.equal(fundTrade.fund.shareClass, 'A');
  assert.equal(fundTrade.amount, 1000);
  assert.equal(fundTrade.expect, 'pending');

  // fund-03：100 份沪深300ETF
  const fund03 = all.find((l) => l.id === 'fund-03');
  const etfTrade = blocksOfType(fund03.blocks, 'trade')[0].data;
  assert.equal(etfTrade.kind, 'order');
  assert.equal(etfTrade.asset.code, '510300');
  assert.equal(etfTrade.qty, 100);
  assert.equal(etfTrade.side, 'buy');
  assert.equal(etfTrade.expect, 'filled');

  // us-01：5 股苹果
  const us01 = all.find((l) => l.id === 'us-01');
  const usTrade = blocksOfType(us01.blocks, 'trade')[0].data;
  assert.equal(usTrade.asset.secid, '105.AAPL');
  assert.equal(usTrade.qty, 5);
  assert.equal(usTrade.side, 'buy');
  assert.equal(usTrade.expect, 'filled');
});

// ---------------------------------------------------------------------------
// 与 data-agent / sim-agent 的集成校验（依赖未就绪时跳过）
// ---------------------------------------------------------------------------

test('集成：trade 引用的历史数据集、资产与当日行情存在', (t) => {
  if (!listReplayFiles().length) {
    t.skip('content/replay/*.json 尚未生成（data-agent 并行开发中），跳过历史数据校验');
    return;
  }

  const all = readAllLevels();
  const orderTrades = all.flatMap((level) =>
    blocksOfType(level.blocks, 'trade')
      .map((b) => b.data)
      .filter((d) => d.kind === 'order'),
  );
  const datasets = new Set(orderTrades.map((d) => d.dataset));

  for (const datasetId of datasets) {
    assert.ok(fs.existsSync(path.join(REPLAY_DIR, `${datasetId}.json`)), `缺少历史数据集文件：content/replay/${datasetId}.json`);
    const dataset = readDataset(datasetId);
    assert.equal(dataset.id, datasetId);
    assert.ok(Array.isArray(dataset.assets) && dataset.assets.length > 0, `${datasetId}.assets 为空`);
    assert.ok(dataset.bars && typeof dataset.bars === 'object', `${datasetId}.bars 缺失`);
    assert.ok(Array.isArray(dataset.events), `${datasetId}.events 缺失`);

    for (const trade of orderTrades.filter((d) => d.dataset === datasetId)) {
      const asset = dataset.assets.find(
        (a) => a && (a.secid === trade.asset.secid || a.code === trade.asset.code),
      );
      assert.ok(asset, `${datasetId} 中找不到资产 ${trade.asset.secid}`);
      assert.ok(asset.key, `${datasetId}/${asset.code} 缺少 key`);
      assert.ok(asset.key in EXPECTED_TRADE_ASSETS[datasetId], `资产 key ${asset.key} 不在 SPEC 固定列表内`);
      for (const key of ['market', 'secid', 'code', 'name', 'type', 'currency']) {
        assert.equal(asset[key], trade.asset[key], `${datasetId}/${asset.key}.${key} 与课程引用不一致`);
      }
      if ('t0' in trade.asset) assert.equal(Boolean(asset.t0), Boolean(trade.asset.t0));

      const bars = dataset.bars[asset.key];
      assert.ok(Array.isArray(bars) && bars.length > 0, `${datasetId}/${asset.key} 没有行情 bars`);
      const bar = bars.find((b) => b && b.d === trade.date);
      assert.ok(bar, `${datasetId}/${asset.key} 在 ${trade.date} 没有行情（可能不是交易日）`);
      for (const key of ['o', 'h', 'l', 'c', 'pc']) {
        assert.ok(Number.isFinite(bar[key]), `${datasetId}/${asset.key} ${trade.date} 缺少 ${key}`);
      }

      // 买入所需资金必须在课程设定的模拟资金内
      if (trade.side === 'buy') {
        const budget = trade.asset.currency === 'USD' ? 10000 : 100000;
        assert.ok(
          trade.qty * bar.c <= budget,
          `${trade.id} 买入金额 ${trade.qty * bar.c} 超过 ${budget} ${trade.asset.currency} 模拟资金`,
        );
      }
    }
  }
});

test('集成：用 sim 引擎按块顺序执行 trade 并校验 expect', async (t) => {
  if (!fs.existsSync(ENGINE_FILE)) {
    t.skip('js/sim/engine.js 尚未生成（sim-agent 并行开发中），跳过引擎集成校验');
    return;
  }
  if (!listReplayFiles().length) {
    t.skip('content/replay/*.json 尚未生成（data-agent 并行开发中），跳过引擎集成校验');
    return;
  }

  let engine;
  try {
    engine = await import(pathToFileURL(ENGINE_FILE).href);
  } catch (e) {
    t.skip(`js/sim/engine.js 暂不可导入：${e.message}`);
    return;
  }
  if (typeof engine.createAccountState !== 'function' || typeof engine.placeOrder !== 'function' || typeof engine.subscribeFund !== 'function') {
    t.skip('js/sim/engine.js 尚未导出 createAccountState / placeOrder / subscribeFund');
    return;
  }

  const all = readAllLevels();
  let executedOrders = 0;
  let executedFunds = 0;

  for (const level of all) {
    // 同一关共享一个临时账户，按块顺序执行
    let state = engine.createAccountState();
    const trades = blocksOfType(level.blocks, 'trade').map((b) => b.data);

    for (const trade of trades) {
      if (trade.kind === 'order') {
        const dataset = readDataset(trade.dataset);
        const asset = dataset.assets.find(
          (a) => a && (a.secid === trade.asset.secid || a.code === trade.asset.code),
        );
        assert.ok(asset, `${trade.id} 的资产在 ${trade.dataset} 中不存在`);
        const bar = dataset.bars[asset.key].find((b) => b && b.d === trade.date);
        assert.ok(bar, `${trade.id} 在 ${trade.date} 没有行情`);

        const input = {
          market: asset.market,
          secid: asset.secid,
          code: asset.code,
          name: asset.name,
          type: asset.type,
          board: asset.board,
          t0: asset.t0,
          side: trade.side,
          orderType: trade.orderType,
          qty: trade.qty,
        };
        if (trade.orderType === 'limit') input.limitPrice = trade.limitPrice;

        const ctx = {
          date: trade.date,
          time: '10:00',
          inSession: true,
          quote: { price: bar.c, prevClose: bar.pc },
        };
        const res = engine.placeOrder(state, input, ctx);
        assert.ok(res && res.state, `${trade.id} placeOrder 未返回 state`);
        state = res.state;
        const status = res.result && (res.result.status || (res.result.order && res.result.order.status));
        assert.ok(status, `${trade.id} placeOrder 未返回 status`);
        if (trade.expect !== 'any') {
          assert.equal(status, trade.expect, `${level.id}/${trade.id} 实际 ${status}，期望 ${trade.expect}；${res.result.message || ''}`);
        } else {
          assert.ok(['filled', 'pending', 'rejected'].includes(status), `${trade.id} 返回未知状态 ${status}`);
        }
        executedOrders += 1;
      } else {
        const nav = 1.5;
        const ctx = {
          today: todayStr(),
          time: '10:00',
          nav,
          navDate: todayStr(),
        };
        const res = engine.subscribeFund(
          state,
          {
            code: trade.fund.code,
            name: trade.fund.name,
            shareClass: trade.fund.shareClass,
            amount: trade.amount,
          },
          ctx,
        );
        assert.ok(res && res.state, `${trade.id} subscribeFund 未返回 state`);
        state = res.state;
        const result = res.result || {};
        assert.equal(result.ok, true, `${trade.id} 申购应成功：${result.message || ''}`);
        const status = result.order ? result.order.status : result.status;
        assert.equal(status, 'pending', `${trade.id} 基金申购状态应为 pending`);
        if (trade.expect !== 'any') {
          assert.equal(status, trade.expect, `${trade.id} 基金申购实际 ${status}，期望 ${trade.expect}`);
        }
        executedFunds += 1;
      }
    }
  }

  assert.equal(executedOrders, 5);
  assert.equal(executedFunds, 1);
  t.diagnostic(`引擎集成校验通过：${executedOrders} 笔场内委托，${executedFunds} 笔基金申购`);
});
