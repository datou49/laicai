# 来财 · 边学边练的投资学习 App

> 个人自用的金融学习 PWA：闯关微课 + 严格规则的模拟盘 + 自动复盘。免费、无账号、无后端、无社交。
> 仅供投资教育，不构成任何投资建议。

## 在线使用

**https://datou49.github.io/laicai/**

Android Chrome 打开后点右上角菜单 →「添加到主屏幕」/「安装应用」，即可像 App 一样离线使用。首次打开需联网加载应用与课程（约 2 秒），之后断网也能学习、答题、做历史重演；实时行情与基金净值需要联网。

## 功能

- **学习**：主线闯关（股票规则 → 基金基础 → 美股常识），每关「微课讲解 → 即时检验 → 模拟决策 → 复盘卡片」
- **模拟**：A 股 / 场内 ETF / 场外公募基金 / 美股；按真实规则撮合（T+1、100 股一手、涨跌停、佣金/印花税/过户费、基金 T+1 确认与申赎费）
  - 人民币账户 10 万、美元账户 1 万美元
  - 实时延迟行情跟练 + **历史重演**（2015 股灾 / 2024·9·24 行情 / 2020 美股熔断）
- **复盘**：自动复盘卡片、错题与失败决策间隔重练（1/3/7 天）、成就徽章、连续学习天数
- **我的**：涨跌配色（A 股/基金红涨绿跌，美股绿涨红跌，可设置）、规则说明、数据导出/导入/重置

## 技术

- 无构建静态 PWA：原生 HTML / CSS / JS ES Modules，无第三方依赖
- 数据：东方财富 push2 行情与 K 线（支持 CORS）、天天基金 `pingzhongdata` 基金净值与费率
- 存储：localStorage（本地优先）；Service Worker 离线缓存
- 托管：GitHub Pages（`.github/workflows/pages.yml` 推送 `main` 自动部署）

## Android 安装包（可选）

除了浏览器"添加到主屏幕"，仓库还提供 Android 外壳 APK（WebView 加载线上页面，内容随线上更新）：

- 下载：`https://datou49.github.io/laicai/android/dist/laicai-1.0.0.apk`（或仓库 `android/dist/laicai-1.0.0.apk`）
- 源码：`android/`（`MainActivity.java` + 清单 + 资源）；构建脚本：`scripts/build_android.ps1`
- 需要本机已装 Android SDK（`platforms;android-34`、`build-tools;34.0.0`）与 JDK 17

```powershell
powershell -ExecutionPolicy Bypass -File scripts/build_android.ps1
adb install -r android/dist/laicai-1.0.0.apk
```

## 本地运行

```bash
# 任意静态服务器即可（ES Modules 不能直接用 file:// 打开）
python -m http.server 8080
# 浏览器打开 http://localhost:8080
```

## 测试

```bash
npm test
# 等价于：
node --test tests/sim.test.mjs tests/data.test.mjs tests/content.test.mjs tests/review.test.mjs tests/chart.test.mjs
```

## 重新生成资源

```bash
# 图标（纯 Python 标准库）
python scripts/gen_icons.py
# 重新抓取历史重演数据集（需要外网访问东财接口）
node scripts/fetch_replay.mjs
# 生成 Service Worker 预缓存清单（CI 部署前自动执行）
node scripts/gen_precache.mjs
```

## 目录结构

```
index.html / manifest.webmanifest / sw.js   应用外壳与 PWA
css/                                         设计系统与各页面样式
js/core/                                     store / util / nav
js/data/                                     行情数据适配层 + 精选标的目录
js/sim/                                      模拟撮合引擎 / 规则配置 / 历史重演
js/content/                                  关卡 Markdown 解析与加载
js/ui/                                       学习 / 模拟 / 复盘 / 我的 视图 + 图表
content/                                     关卡课程（Markdown）与重演数据集
scripts/                                     图标、重演数据抓取、SW 预缓存脚本
tests/                                       Node 内置测试
```

## 数据来源说明

行情与基金数据来自公开网络接口（东方财富、天天基金），非官方接口可能变动，全部封装在 `js/data/api.js` 中；数据有延迟，仅用于学习模拟，不构成投资依据。
