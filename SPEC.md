# 「来财」技术规格与协作契约（SPEC）

> 所有子任务以此文件为唯一契约。不要修改不属于你负责范围的文件；不要执行 git 命令。
> 项目为**无构建静态 PWA**：原生 HTML/CSS/JS ES Modules，无 npm 依赖（Node 仅用于跑测试与离线脚本）。
> 中文界面，移动端优先（Android Chrome，宽度 360–480px），桌面浏览器居中显示。

## 0. 目录结构（文件归属）

```
index.html, manifest.webmanifest, sw.js, icons/*        (主控)
package.json, SPEC.md, README.md                         (主控)
css/app.css                                              (主控：设计令牌 + 通用组件)
css/learn.css                                            (ui-learn)
css/sim.css                                              (ui-sim)
css/review.css, css/me.css                               (ui-review-me)
js/app.js                                                (主控：Tab 外壳/路由/错误边界)
js/core/store.js, js/core/util.js, js/core/nav.js        (主控)
js/ui/dom.js                                             (主控：h/toast/openSheet/confirmDialog)
js/sim/config.js, js/sim/engine.js, js/sim/replay.js     (sim-agent)
tests/sim.test.mjs                                      (sim-agent)
js/data/api.js, js/data/catalog.js                       (data-agent)
scripts/fetch_replay.mjs, content/replay/*.json          (data-agent)
tests/data.test.mjs                                     (data-agent)
js/content/parser.js, js/content/loader.js               (content-agent)
content/manifest.json, content/levels/*.md               (content-agent)
tests/content.test.mjs                                  (content-agent)
js/ui/chart.js, js/ui/learn.js                           (ui-learn)
tests/chart.test.mjs (可选)                               (ui-learn)
js/ui/sim.js                                             (ui-sim)
js/ui/review.js, js/ui/me.js                             (ui-review-me)
```

## 1. 全局约定

- 所有 JS 为浏览器原生 ES Modules（`import ... from './x.js'`，路径带 `.js`）。纯逻辑模块（sim/data/content/core）不得在顶层访问 `document`/`window`（`typeof window !== 'undefined'` 保护），以便 `node --test` 直接导入。
- `package.json`: `{ "name": "laicai", "private": true, "type": "module", "scripts": { "test": "node --test tests/" } }`
- 存储统一走 `store`（localStorage，前缀 `laicai:`），键名：
  - `sim`：实时账户引擎状态（`engine.createAccountState()`）
  - `simReplay`：历史重演会话 `{ active, datasetId, cursor, account }`（account 为 `createAccountState()` 的结果，与实时账户隔离）
  - `review`：复盘/进度/成就状态（review 模块自管）
  - `settings`：`{ colorMode: 'auto'|'cn'|'us', dailyGoalMin: 12 }`
  - `cache:*`：数据层缓存
- 颜色约定：`data-updown` 属性挂在 `document.body` 上：`auto`（默认，按市场：CN/FUND 红涨绿跌、US 绿涨红跌）/ `cn`（全部红涨绿跌）/ `us`（全部绿涨红跌）。CSS 变量 `--up`/`--down` 由 app.css 根据 `body[data-updown]` 切换；界面文字类用 `.up`/`.down`/`.flat`。
- 金额单位：人民币 CNY（符号 ¥），美元 USD（符号 $）。百分比函数入参为**比率**（0.0123 → "+1.23%"）。

## 2. 主控提供的基础模块（已实现，直接用，不要改）

### js/core/store.js
```js
store.get(key, fallback = null)      // 读，JSON 解析，失败返回 fallback
store.set(key, value)                // 写并触发订阅回调
store.update(key, fn, fallback = null) // const next = fn(store.get(key, fallback)); set; return next
store.remove(key)
store.on(key, cb) -> unsubscribe     // key 可为 '*' 监听全部；cb(value, key)
store.exportAll() -> object          // 所有 laicai: 键的 JSON
store.importAll(obj)                 // 导入（覆盖）
store.resetAll()                     // 清空所有 laicai: 键
```

### js/core/util.js
```js
round2(n), roundTo(n, digits)        // 四舍五入（half up，避免浮点误差）
fmtMoney(n, { currency = 'CNY', sign = false, digits = 2 } = {})  // "¥100,000.00" / "-$5.00" / "+¥12.00"
fmtNum(n, digits = 2), fmtPct(ratio, { digits = 2, sign = true } = {}) // "+1.23%"
fmtShares(n)                          // 最多 2 位小数，去尾零
todayStr(date = new Date())           // 本地日期 'YYYY-MM-DD'
nowTimeStr(date = new Date())         // 本地时间 'HH:MM'
addDays(dateStr, n)                   // 'YYYY-MM-DD'
daysBetween(a, b)                     // b - a 的天数（整数）
zonedNow(timeZone)                    // -> { date:'YYYY-MM-DD', time:'HH:MM', weekday:0-6 }
escapeHtml(s)
uid(prefix = 'id')
debounce(fn, ms)
clamp(n, min, max)
formatDateTime(ts)                    // 时间戳 -> 'MM-DD HH:mm'
```

### js/core/nav.js
```js
navigate(tab, params = null)   // tab: 'learn'|'sim'|'review'|'me'
onNavigate(fn)                 // app.js 注册
takeParams(tab)                // 当前 Tab 首次渲染时取走跳转参数（params 对象或 null），取后清空
```

### js/ui/dom.js
```js
h(tag, props = {}, ...children)  // hyperscript；props: class, id, style(字符串/对象), dataset(对象), html(innerHTML), on*(事件)，其余作为 attribute；children 支持 Node/string/array/null
toast(message, type = 'info', ms = 2200)   // type: 'info'|'success'|'error'
openSheet({ title, content, onClose }) -> { close, el }   // 底部弹出层；content 为 Node 或 (close)=>Node
confirmDialog({ title, message, okText='确定', cancelText='取消', danger=false }) -> Promise<boolean>
spinner(label = '加载中…')
emptyState({ icon = '📭', title, desc, action })  // action: { text, onClick } 可选
```

### 视图模块契约
每个 Tab 模块导出：
```js
export async function render(root, ctx) { /* 渲染到 root（会先被清空）；ctx = { rerender(), navigate(tab, params) } */ }
```
- 模块自行 `import` 需要的 core/data/sim/content 模块。
- 需要切换 Tab：`ctx.navigate('sim', { asset: ... })` 或 `import { navigate } from '../core/nav.js'`；目标 Tab 在 `render` 开头用 `takeParams('sim')` 读取。
- 状态变更后调用 `ctx.rerender()` 重绘当前 Tab。
- 所有用户可见文案为中文。所有异步加载要有 loading 与失败提示（不白屏、不抛未捕获异常）。

### js/ui/chart.js（ui-learn 提供）
```js
renderCandleChart(canvas, bars, { width, height, highlightDate } = {})
// bars: [{ d:'YYYY-MM-DD', o, h, l, c, v, pc }]；canvas 自适应父容器宽度（可用 devicePixelRatio）
renderLineChart(canvas, points, { width, height, color } = {})
// points: [{ x: label, y: number }] 或 [number]
```

## 3. 模拟引擎（sim-agent 负责）

### js/sim/config.js
```js
export const DEFAULT_CONFIG = {
  cn: { commissionRate: 0.00025, minCommission: 5, stampDutyRate: 0.0005, transferFeeRate: 0.00001,
        lotSize: 100, priceLimits: { main: 0.10, gem: 0.20, star: 0.20, st: 0.05, bj: 0.30 } },
  us: { commissionRate: 0, minCommission: 0, lotSize: 1 },
  etf: { commissionRate: 0.00025, minCommission: 5, lotSize: 100 },
  fund: { cutoff: '15:00', confirmDays: 1, subRateA: 0.0015, subRateC: 0,
          redeemTiers: [ { maxDays: 7, rate: 0.015 }, { maxDays: 30, rate: 0.0075 },
                         { maxDays: 365, rate: 0.005 }, { maxDays: 730, rate: 0.0025 },
                         { maxDays: Infinity, rate: 0 } ] },
  initialCash: { CNY: 100000, USD: 10000 },
  trading: { cn: { sessions: [['09:30','11:30'],['13:00','15:00']], tz: 'Asia/Shanghai' },
             us: { sessions: [['09:30','16:00']], tz: 'America/New_York' } }
};
export const RULE_EXPLAIN = { ... }  // 可选：规则中文说明字典，供 UI 展示
```

### 资产对象 Asset
```js
{ market: 'CN'|'US'|'FUND', secid: '1.600519' (FUND 无), code: '600519', name: '贵州茅台',
  type: 'stock'|'etf'|'fund'|'index', board: 'main'|'gem'|'star'|'st'|'bj' (CN 股票/ETF),
  currency: 'CNY'|'USD', t0: false (ETF 是否 T+0), shareClass: 'A'|'C' (FUND) }
```

### js/sim/engine.js（纯函数，输入 state 不被原地修改或返回新 state；统一返回新对象）
```js
createAccountState(config = DEFAULT_CONFIG)
// -> { version:1, accounts: { CNY:{ currency:'CNY', cash, positions:{ [code]: { code, secid, name, market, type, qty, availableQty, avgCost, lastBuyDate } } },
//      USD:{...} },
//      fundHoldings: { [code]: { code, name, shareClass, lots:[{ shares, nav, buyDate }] } },
//      fundOrders: [ { id, code, name, shareClass, action:'subscribe'|'redeem', amount?, shares?, fee, nav, navDate, tradeDate, confirmDate, status:'pending'|'done', proceeds?, createdAt } ],
//      orders: [ { id, market, secid, code, name, type, board, side, orderType, qty, limitPrice, status:'filled'|'pending'|'cancelled'|'rejected', createdAt, filledAt, fillPrice, amount, fees:{commission,stampDuty,transferFee,total}, ruleNotes:[], message } ],
//      trades: [ 已成交记录（同上订单字段 + realizedPnl） ], realizedPnl: 0 }
```
- `placeOrder(state, input, ctx, config = DEFAULT_CONFIG)`：
  - `input`: `{ market:'CN'|'US', secid, code, name, type:'stock'|'etf', board, t0?, side:'buy'|'sell', orderType:'market'|'limit', qty, limitPrice? }`
  - `ctx`: `{ date:'YYYY-MM-DD', time:'HH:MM', inSession:boolean, quote:{ price, prevClose } }`（`ctx.date/time` 为**市场当地时间**）
  - 返回 `{ state, result: { ok, status:'filled'|'pending'|'rejected', order, trade?, message, ruleNotes } }`
  - 规则：
    - 数量：CN 股票/ETF 必须为 100 的整数倍且 >0；US 为正整数；不满足 → rejected（含中文原因）。
    - 价格限制（仅 CN 股票）：涨跌停价 = round2(prevClose × (1 ± limit))，limit 取 `priceLimits[board]`（board 缺省 main）。市价单：现价 ≥ 涨停价且买入 → rejected“涨停无法买入”；现价 ≤ 跌停价且卖出 → rejected“跌停无法卖出”。限价单：委托价超出涨跌停范围 → rejected。
    - 限价单：买入限价 ≥ 现价（或卖出限价 ≤ 现价）→ 立即以现价成交（价格改善）；否则进入 `pending`（待成交）。市价单：交易时段内立即以 `quote.price` 成交；非交易时段（`ctx.inSession === false`）→ `pending`（提示“非交易时段，订单将在下一交易时段处理”）。
    - T+1（CN 股票；ETF 且 `t0 !== true`）：买入当日 `availableQty` 不增加；卖出要求 `availableQty >= qty`，否则 rejected（原因含“T+1”）。ETF `t0 === true` 买入即增加 `availableQty`。US 股票 T+1 但简化为：买入后 `availableQty` 次日增加（同样 T+1 逻辑），资金卖出后即时可用。
    - 资金：买入需 `cash >= amount + fees`，否则 rejected；卖出需持仓足够。
    - 费用（成交时计算，四舍五入到分）：
      - CN 股票：买入 commission=max(amount×0.00025, 5)，transferFee=amount×0.00001；卖出再加 stampDuty=amount×0.0005。total=三者之和。
      - ETF：commission=max(amount×0.00025, 5)；无印花税、无过户费。
      - US：commission=0。
    - 持仓成本：`avgCost = (原成本×原数量 + 成交额 + 买入费用) / 新数量`；卖出按 `avgCost` 计算 `realizedPnl = (成交价 - avgCost)×qty - 卖出费用`，累加到 `state.realizedPnl`。
    - `ruleNotes`：中文解释每条生效规则（如“T+1：今日买入的股票下一个交易日才能卖出”“佣金：成交额×0.025%，最低 5 元 → 本次 ¥5.00”“卖出印花税 0.05% → ¥x”等）。
  - `processPendingOrders(state, ctxList, config)`：`ctxList`: `[{ code, date, time, inSession, quote:{price, prevClose} }]`；对每笔 `pending` 订单：若 T+1 解冻日已到则解冻持仓（见 `rollover`）；限价单满足条件或市价单处于交易时段则成交，否则保持 pending。返回 `{ state, results: [...] }`。
  - `rollover(state, market, date, config)`：把该市场持仓中 `lastBuyDate < date` 的数量解冻（`availableQty = qty`），并把 `lastBuyDate` 更新为最近一次买入日；返回新 state。（卖出后 `availableQty` 相应减少。）
  - `cancelOrder(state, orderId)` → `{ state, result }`。
  - 场外基金（均返回 `{ state, result:{ ok, order, message, ruleNotes } }`）：
    - `subscribeFund(state, input, ctx, config)`：`input={ code, name, shareClass:'A'|'C', amount }`，`ctx={ today:'YYYY-MM-DD', time:'HH:MM', nav, navDate }`。15:00 前（含）当日为交易日（周一至周五）则 `tradeDate=today`，否则 `nextTradingDay(today)`；`confirmDate = nextTradingDay(tradeDate)`。申购费：A 类 `amount×subRateA`，C 类 0（从申购金额中扣除）；份额 `round2((amount - fee)/nav)`；立即从 CNY 现金扣除 `amount`；生成 pending 基金订单。
    - `redeemFund(state, input, ctx, config)`：`input={ code, shares }`。按 FIFO 从 lots 扣减份额（允许部分赎回），按每批持有天数 `daysBetween(lot.buyDate, tradeDate)` 落入 `redeemTiers` 计算赎回费；`proceeds = shares×nav - fee`；生成 pending 订单（记录 `proceeds`、`confirmDate`）；`tradeDate` 规则同上。
    - `settleFundOrders(state, today, config)`：对 `status==='pending' && confirmDate <= today` 的订单结算：申购 → 增加持仓 lot `{ shares, nav, buyDate: tradeDate }`；赎回 → 现金增加 `proceeds`。状态改 `done`。
  - `nextTradingDay(dateStr)`：下一个周一至周五（不考虑法定节假日）。
  - `isMarketOpen(market, date, time)`：根据 `DEFAULT_CONFIG.trading` 判断；`market`: 'CN'|'US'。也导出 `marketNowContext(market, now = new Date())` → `{ date, time, inSession, tz }`（用 `util.zonedNow`）。
  - `getPortfolio(state, quotes, config)` 估值：`quotes = { [code]: { price } }`，基金 `quotes['FUND:'+code] = { nav }`。返回：
    ```js
    { CNY: { cash, marketValue, fundValue, totalAssets, unrealizedPnl, realizedPnl, positions:[{...pos, price, marketValue, unrealizedPnl, pnlPct}], funds:[{ code, name, shares, nav, marketValue, cost, unrealizedPnl }] },
      USD: {...}, totalCnyEquivalent? (不需要) }
    ```
    缺价格的持仓按 `avgCost`/最近 `nav` 估值（基金无 nav 时用成本）。

### js/sim/replay.js
```js
export async function loadReplayDataset(id)      // fetch(`./content/replay/${id}.json`)，内存缓存；返回 dataset
export function getReplayDates(dataset)          // 升序日期数组（来自主资产/指数 bars）
export function getReplayBars(dataset, assetKey, upToDate) // 截止某日（含）的 bars 数组
export function getReplayQuote(dataset, assetKey, date)    // -> { price: close, prevClose: pc, open, high, low, close, date } 或 null（非交易日）
export function getReplayEvents(dataset, upToDate)         // events 截止某日（含）
export function findAsset(dataset, keyOrCode)              // 按 key 或 code 找资产对象
```
### 历史重演数据集 schema（content/replay/{id}.json）
```json
{
  "id": "cn-2024-924", "title": "2024 年 9·24 行情", "market": "CN", "currency": "CNY",
  "description": "...", "startDate": "2024-09-02", "endDate": "2024-11-01",
  "assets": [ { "key": "sh510300", "market": "CN", "secid": "1.510300", "code": "510300", "name": "沪深300ETF", "type": "etf", "board": "main", "currency": "CNY", "t0": false }, ... ],
  "bars": { "sh510300": [ { "d": "2024-09-02", "o": 3.30, "h": 3.35, "l": 3.28, "c": 3.32, "v": 123456, "pc": 3.28 }, ... ] },
  "events": [ { "date": "2024-09-24", "title": "一揽子增量政策发布", "text": "..." } ]
}
```
固定数据集 ID 与资产 key（content-agent 写课程时引用，data-agent 生成数据时对齐）：
- `cn-2015-crash`（2015-05-04 ~ 2015-09-30）：`sh600519` 贵州茅台(stock/main)、`sz000001` 平安银行(stock/main)、`sh510300` 沪深300ETF(etf/main)、`sh000001` 上证指数(index)
- `cn-2024-924`（2024-09-02 ~ 2024-11-01）：`sh510300` 沪深300ETF(etf/main)、`sh600519` 贵州茅台(stock/main)、`sz300750` 宁德时代(stock/gem)、`sh000001` 上证指数(index)
- `us-2020-covid`（2020-01-02 ~ 2020-06-30）：`us_aapl` 苹果(stock, secid 105.AAPL, market US)、`us_msft` 微软(stock, 105.MSFT)、`us_spy` 标普500ETF(etf, 尝试 107.SPY，失败则省略)

## 4. 数据层（data-agent 负责）

### js/data/catalog.js
```js
export const ASSETS = [ /* 精选标的，Asset 结构；FUND 条目含 shareClass */ ];
export const REPLAY_IDS = ['cn-2015-crash', 'cn-2024-924', 'us-2020-covid'];
export function findAsset(codeOrSecid)   // 模糊：匹配 code 或 secid
export function searchAssets(keyword, limit = 20)
```
要求：A 股 12+ 只（含主板/创业板/科创板）、ETF 6+ 只（含 t0:true 的黄金/跨境/国债 ETF）、场外基金 8+ 只（A/C 类标注，代码名称须经 pingzhongdata 实测校验）、美股 8+ 只。每个条目字段齐全（market/secid/code/name/type/board/currency/t0）。

### js/data/api.js
```js
export async function getQuotes(assets)     // -> { [code]: { code, name, price, prevClose, changePct, time, currency } }
   // 东财 push2 ulist.np/get 批量（secids=1.600519,105.AAPL,...），字段 f12,f13,f14,f2,f18,f3,f124,f152；price=f2/100（注意 f152 小数位，按返回 decimal 处理）；失败降级到 localStorage 缓存
export async function getKline(asset, { count = 120, adjust = 'qfq' } = {})
   // -> [{ d, o, h, l, c, v, pc }]，东财 push2his kline/get；失败降级缓存
export async function getFundProfile(code)
   // 通过 <script> 注入 `https://fund.eastmoney.com/pingzhongdata/${code}.js?rt=${Date.now()}`，读取全局变量：
   // fS_name, fund_Rate(现申购费率%), fund_sourceRate, Data_netWorthTrend([{x:ms,y:nav,equityReturn}]) 等
   // -> { code, name, nav, navDate, navTrend:[{ date:'YYYY-MM-DD', nav }]（最近 250 个点）, subRate, sourceRate }
   // 需要 document；缓存 6 小时
export async function loadReplay(id)        // fetch(`./content/replay/${id}.json`)（带缓存），供 UI 直接用（replay.js 也会用）
export function clearCache(prefix = 'cache:')
```
- 所有网络请求带超时（AbortController 8s）与中文错误信息；缓存存 `store` 的 `cache:*` 键（含 `{ t, data }`），TTL：报价 60s、K 线 10 分钟、基金资料 6 小时、重演数据永久。
- 东财接口已实测：`https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519&fields=f43,f57,f58,f60,f170` 返回 `{data:{f43:153980(价格×100),f57,f58,f60,f170(涨跌幅×100)}}`；批量用 `https://push2.eastmoney.com/api/qt/ulist.np/get?secids=1.600519,105.AAPL&fields=f12,f13,f14,f2,f18,f3,f124,f152`（请实测确认字段缩放，ulist 中 f2 通常已带小数位，需按 f152 判断）；K 线 `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.600519&klt=101&fqt=1&beg=0&end=20500101&lmt=120&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61`（klines 每项 "日期,开,收,高,低,量,额,振幅,涨跌幅,涨跌额,换手"）。全部支持 CORS。
- 测试 `tests/data.test.mjs`：mock fetch 校验解析/缓存/降级，不依赖外网。

### scripts/fetch_replay.mjs（data-agent 运行并生成 content/replay/*.json）
- 用 Node 内置 fetch 从东财拉取三个数据集的日 K（`klt=101`, 股票/ETF `fqt=1` 前复权，指数 `fqt=0`），生成符合 schema 的 JSON（含 `pc`=前一交易日收盘，首日 `pc` 取 `preKPrice` 或首日开盘近似并在描述注明）。
- `events` 写 3–6 条真实历史事件（日期+标题+一两句客观描述）。
- 运行 `node scripts/fetch_replay.mjs` 产出文件并验证 JSON 合法、日期范围正确、每个资产 bars 非空。

## 5. 内容层（content-agent 负责）

### js/content/parser.js
```js
export function parseLevel(markdown) -> { frontmatter: {...}, blocks: [...] }
```
- frontmatter：`---` 包裹的 `key: value`（值可含中文）。
- 支持的 Markdown 块：`# ## ###` 标题、段落（行内 **粗体**、*斜体*、`代码`、[文本](链接)）、无序/有序列表、`>` 引用、表格（GFM 管道表）、`---` 分隔线。
- 自定义块（围栏内为 JSON 或 Markdown 文本）：
  - `:::callout 标题` … `:::` → `{ type:'callout', title, html }`
  - `:::quiz` JSON → `{ type:'quiz', data }`，data：`{ id, question, options:[...], answer: number|number[], multiple?:boolean, explain, points?:[string] }`
  - `:::decision` JSON → `{ type:'decision', data }`，data：`{ id, title, prompt, options:[...], best: number, explain, points?:[string] }`
  - `:::trade` JSON → `{ type:'trade', data }`，data 两种：
    - `{ id, title, prompt, kind:'order', mode:'replay', dataset:'cn-2024-924', date:'2024-09-27', asset:{...Asset}, side:'buy'|'sell', orderType:'market'|'limit', qty:100, limitPrice?:number, expect:'filled'|'rejected'|'pending'|'any', explain }`
    - `{ id, title, prompt, kind:'fund', action:'subscribe', fund:{ code, name, shareClass:'A'|'C' }, amount:1000, expect:'pending'|'any', explain }`
- 未知块或 JSON 解析失败要抛出带位置信息的错误（测试覆盖）。

### js/content/loader.js
```js
export async function loadManifest()          // fetch('./content/manifest.json') -> manifest
export async function loadLevel(id)           // fetch 对应 md -> parseLevel 结果 + meta
export async function loadAllLevels()         // 全部（可选）
```
manifest schema：
```json
{ "version": 1, "tracks": [ { "id": "stock", "title": "股票规则", "subtitle": "...", "icon": "📈" }, ... ],
  "levels": [ { "id": "stock-01", "file": "levels/stock-01.md", "title": "...", "subtitle": "...", "track": "stock", "order": 1, "minutes": 10, "market": "CN" }, ... ] }
```

### content/levels/*.md（首批 7 关样板，AI 初稿，中文，面向零基础，准确、口语化、每关 600–1200 字）
1. `stock-01` 股票到底是什么（股票/股东/股价涨跌来源/市盈率初识；quiz×2 + decision×1）
2. `stock-02` 看懂 K 线和涨跌（K 线四价/红绿/成交量/涨跌幅；quiz×2 + decision×1 + trade×1：在 `cn-2024-924` 用 100 股沪深300ETF 试一笔买入，expect:'filled'）
3. `stock-03` A 股交易规则（T+1、100 股一手、涨跌停、交易时间、集合竞价、手续费构成；quiz×3 + decision×1 + trade×2：① 在 `cn-2024-924` 买入 100 股 `sh510300`（expect filled）；② 同日再尝试卖出这 100 股 → 触发 T+1 被拒（expect:'rejected'，注意 learn UI 需要支持连续 trade 块共享同一临时账户，见下））
   - **注意**：为让第 ② 笔卖出触发 T+1，trade 块 data 支持可选字段 `"account":"lesson"`，learn UI 在同一关内维护一个临时账户（`createAccountState()`），连续 trade 块共用；若第 ① 笔为 pending 则第 ② 笔不成立——`cn-2024-924` 中 2024-09-27 为交易日，`sh510300` 当天正常成交。content-agent 需用 data-agent 生成的 replay 数据核对所选日期确实有行情、价格在 100 元以下、100 股所需资金 ≤ 10 万。
4. `fund-01` 基金是什么（基金公司/基金经理/份额/净值/场外 vs 场内；quiz×2 + decision×1）
5. `fund-02` 场外基金怎么买怎么卖（净值、T+1 确认、申购赎回费、A/C 类区别、定投；quiz×3 + decision×1 + trade×1：`kind:'fund'` 申购 1000 元 000001 华夏成长混合 A，expect:'pending'）
6. `fund-03` 指数基金与 ETF（指数、被动 vs 主动、ETF 场内交易、跟踪误差、费率；quiz×2 + decision×1 + trade×1：`cn-2024-924` 买入 100 份 `sh510300` expect:'filled'）
7. `us-01` 美股入门（美股与 A 股规则差异：T+1 简化、1 股起买、无涨跌停、绿涨红跌、美元账户、时区；quiz×2 + decision×1 + trade×1：`us-2020-covid` 买入 5 股 `us_aapl` expect:'filled'）
- 每关开头用 `:::callout 本关目标`；quiz/decision 的 `points` 填知识点标签（用于复盘卡片）。
- 课程主线顺序：stock-01 → stock-02 → stock-03 → fund-01 → fund-02 → fund-03 → us-01（manifest 的 levels 按此顺序，track 分别为 stock/fund/us）。
- 合规：不荐股、不预测涨跌、不承诺收益，适当提示风险。
- `tests/content.test.mjs`：解析全部关卡、校验字段完整性、trade 块引用的 dataset/asset/date 在 content/replay 数据中存在且 expect 与引擎实际执行结果一致（可 import engine + replay 数据做校验；若 replay 数据尚未生成则跳过并提示）。

## 6. 复盘模块（ui-review-me 负责，同时负责 me.js）

状态存 `store` 键 `review`：
```js
{ decisions: [ { id, levelId, blockId, kind:'quiz'|'decision'|'trade', title, prompt, userAnswer, correct, outcome, explain, points:[], createdAt } ],
  retryQueue: [ { id, decisionId, levelId, blockId, dueDate:'YYYY-MM-DD', stage:0 } ],   // 间隔 1、3、7 天
  progress: { [levelId]: { completed:false, stepsDone:0, totalSteps, stars:0, correct:0, wrong:0, completedAt:null } },
  streak: { count:0, lastDate:null },
  daily: { 'YYYY-MM-DD': { minutes:0, steps:0 } },
  achievements: { [badgeId]: 'YYYY-MM-DD' } }
```
`js/ui/review.js` 内实现并导出（learn 模块也会 import 记录函数，**函数签名必须与此一致**）：
```js
export function getReviewState()
export function recordQuiz({ levelId, blockId, title, prompt, userAnswer, correct, explain, points })
export function recordDecision({ levelId, blockId, title, prompt, userAnswer, correct, outcome, explain, points })
export function recordTrade({ levelId, blockId, title, prompt, summary, correct, outcome, explain, points })
   // outcome: 'filled'|'pending'|'rejected'|'info'；correct: true|false|null
   // 内部：追加 decisions；wrong（correct===false）或 trade 亏损/被拒 → 加入 retryQueue（dueDate=today+1）；更新 progress.correct/wrong；更新 daily.steps；更新 streak（当天首次学习）
export function setLevelProgress(levelId, patch)     // 合并更新 progress[levelId]
export function completeLevel(levelId, { totalSteps })  // 计算 stars：correct/(correct+wrong) ≥0.9→3，≥0.6→2，否则 1；更新 streak/daily/achievements；返回 { stars, newAchievements }
export function getDueRetries(today = todayStr())
export function answerRetry(retryId, correct)        // 答对 stage+1（间隔 1→3→7 天），答错 stage 重置 0 dueDate=tomorrow；stage≥3 移出队列
export function getAchievements()                    // -> [{ id, title, desc, icon, unlocked, date }]（8+ 个徽章：初次闯关、连续 3 天、连续 7 天、第一笔模拟交易、完成股票线、完成基金线、首次复盘、模拟盈利等）
export function getStats()
export function getStreakInfo(today = todayStr())    // 连续天数（若昨天/今天未学习则 streak 实际断开显示 0）
```
`render(root, ctx)`（复盘 Tab）：顶部统计卡（连续学习、已通关卡数、决策正确率、模拟交易笔数）、待重练队列（今日到期，点“重练”弹窗展示原题与解析并调用 answerRetry）、决策记录列表（筛选：全部/错题/待重练；显示关卡、题目、你的选择、对错、时间、解析折叠）、成就徽章墙（已解锁高亮，未解锁灰色+条件）。
`js/ui/me.js`（我的 Tab）：应用信息（来财 v1.0.0、免责声明“仅供投资教育，不构成投资建议”）、涨跌配色设置（自动/红涨绿跌/绿涨红跌，写 settings.colorMode 并更新 `document.body.dataset.updown`）、每日目标分钟数、规则说明（折叠展示 `DEFAULT_CONFIG` 关键费率/规则 + 基金/美股要点）、数据管理（清空行情缓存、重置模拟账户需确认、导出数据 JSON 下载、导入 JSON、重置全部需确认）、内容版本。

## 7. 界面模块细节

### js/ui/learn.js（ui-learn 负责）
- 顶部：问候语 + 今日目标进度（来自 review 的 daily + settings.dailyGoalMin）+ 连胜天数。
- 主线路径：按 manifest 的 tracks 分组展示关卡节点（已完成 ✓/星级、当前可点、后续也可点不强制锁定），显示标题、副标题、分钟数、星星。全部关卡可自由进入（不强制顺序，但“推荐下一关”高亮）。
- 关卡播放器（覆盖在 learn Tab 内的全屏子视图，带返回按钮 + 顶部进度条）：
  - 遍历 blocks 渲染：heading/paragraph/list/quote/table/hr → HTML；callout → 卡片；quiz → 选项按钮，提交后立即反馈对错+解析，调用 `recordQuiz`（每题只记一次）；decision → 选项按钮（选择后展示解析，调用 `recordDecision`，correct = 选项===best）；trade → 展示 prompt + 行情小图（replay 数据 `renderCandleChart`）+ 简化下单条（side/orderType/qty 可预填自 data，用户可点“提交模拟下单”）；`kind:'order'`：加载 replay 数据、取对应日期报价，用 `engine.placeOrder` 在关内临时账户（同一关共享，`createAccountState()`）执行，`kind:'fund'`：`api.getFundProfile(code)` 取最新净值，用 `engine.subscribeFund` 执行（临时账户 `{ today: todayStr(), time: nowTimeStr(), nav, navDate }`）。展示结果状态（已成交/待成交/被拒绝）、成交明细、`ruleNotes`、`explain`，调用 `recordTrade`。`correct = (expect==='any' || result.status===expect)`。
  - 所有交互步骤完成后底部出现“完成本关”→ `completeLevel` → 展示结算（星级、本关正确率、获得的新徽章）→ 返回路径。
  - 离开关卡再进入保留已完成步骤（可简单依赖 review 里已记录的 blockId 判断，或每次重做；不强制持久化滚动位置）。
- 与 sim 的联动：路径页顶部可放“去模拟盘练手”入口 `ctx.navigate('sim')`。
- 视觉：路径节点用圆点+连线、卡片式、克制红金点缀。所有样式写 `css/learn.css`（前缀 `.learn-` / `.level-` 避免冲突）。

### js/ui/sim.js（ui-sim 负责）
- 实时账户（`store` 键 `sim`，`engine.createAccountState()` 初始化；每次操作 `engine.settleFundOrders(state, todayStr())` 并保存）：
  - 账户卡：人民币账户 / 美元账户切换；总资产、可用现金、持仓市值、浮动盈亏、已实现盈亏。
  - 持仓列表（股票/ETF：名称、数量、可用数量、成本、现价、市值、盈亏；场外基金：名称、份额、净值、市值、盈亏），实时报价通过 `api.getQuotes` 获取（持仓 + 自选），失败时用成本价并提示“行情暂不可用”。
  - 交易面板（底部 sheet 或内嵌）：选择标的（来自 `catalog.js` 的 `ASSETS`，按市场过滤 + 关键字搜索）、买入/卖出、市价/限价、数量（快捷 100/200/500 股；基金：申购金额/赎回份额、A/C 类由标的决定）、显示预估费用与规则提示，提交调用 `engine.placeOrder`（ctx 用 `engine.marketNowContext(market)` + 实时报价）或 `engine.subscribeFund/redeemFund`（最新净值），展示 `result.message` + `ruleNotes`（toast + 结果卡片），保存并 `ctx.rerender()`。支持 `takeParams('sim')` 传入 `{ asset }` 预选标的。
  - 委托/成交记录：显示 pending 订单（可撤单）与最近成交。
  - 可挂 `setInterval` 刷新报价（离开 Tab 时清理：可在 root 上监听 `laicai:unmount` 或直接每次 render 时清理旧 timer——建议 app.js 在切换前调用旧模块 `export function unmount()` 若存在；**主控已支持调用 unmount()**）。
- 历史重演模式（`store` 键 `simReplay`）：入口按钮“进入历史重演”→ 选择数据集（`catalog.REPLAY_IDS`，标题从数据集读取或写死映射）→ 初始化 `{ active:true, datasetId, cursor:0, account:createAccountState() }`；顶部横幅显示“历史重演：{title} · {date}”，控制条：上一天/下一天/重置/退出；K 线图（`renderCandleChart` 取该资产截止当日 bars，高亮当日）+ 当日事件卡片（`getReplayEvents`）；报价用 `getReplayQuote`；下单 ctx 用 `{ date, time:'10:00', inSession:true, quote }`；基金在重演中不可用（隐藏基金入口）。退出重演返回实时账户。样式写 `css/sim.css`（前缀 `.sim-`）。

### 视觉基线（css/app.css 已提供）
浅色暖纸背景、白色卡片、圆角 16px、品牌红 `--brand`、金 `--gold`；标题 20–24px 加粗，正文 14–15px；底部 4 Tab 固定（学习/模拟/复盘/我的），安全区适配 `env(safe-area-inset-bottom)`。

## 8. 验收标准（全员）
- `npm test`（即 `node --test tests/`）全部通过。
- 模块可被浏览器直接加载：无构建、无第三方依赖、无 TypeScript、无 JSX。
- 不引入外部字体/CDN 资源（离线可用；图标用内联 SVG/emoji）。
- 代码注释简洁中文；关键纯函数有 JSDoc。
