# bookshelf-local · 本地书目检索

开源协议：[MIT](LICENSE)。内置抓取适配器与站点规则仅供个人书目索引参考，请遵守目标站服务条款。

**空白工具，只做框架**：书目数据由使用者自行抓取或导入，不分发全库快照，不存正文。核心是元数据与简介索引、外部指标、硬过滤与两层排序、MCP 服务与轻量网页界面。

## 运行

需要 Node >= 24（本机在 `E:\dsh\resources\runtime\primary-runtime\dependencies\node\bin\node.exe`，自带 `node:sqlite`，零外部依赖）。

```bash
node src/crawl.js                          # 查看可用适配器
node src/crawl.js --site goread.cc --max-pages 3
node src/crawl.js --site qidian --max-pages 3
node src/crawl.js --site fanqie --max-pages 2
node src/crawl.js --import books.json
node src/crawl.js --load-snapshot snapshot.json
node src/web.js 8765                       # 网页界面 http://127.0.0.1:8765
node src/mcp.js data/bookshelf.sqlite      # MCP stdio 服务
node test/run.js && node test/adapters.js && node test/mcp.js && node test/web.js
```

## 导入自己的书目

- `node src/crawl.js --import books.json`：书目数组，每项可以是书对象或 `{ book, metrics }`。必需字段只有 `title`，其余（作者、大类、标签、状态、简介、字数、来源站、来源页 URL、站内热度）都有默认值；外部指标走 `metrics`。
- `node src/crawl.js --load-snapshot snapshot.json`：按 `{ snapshot_date, books, external_metrics }` 整包导入，适合快照搬迁。
- 网页端目前没有上传导入入口，只有快照切换与切片重建。
- 接自己的网站当抓取源：需在 `src/adapters/` 写 JS 适配器并在 `src/adapters/index.js` 注册；还没有填 URL + 选择器即用的配置化书源。

## 结构

- `src/db.js` SQLite 快照库：`books` / `external_metrics` 两表分开，FTS5 trigram 索引，标签倒排与精选切片。
- `src/dictionary.js` 大类与标签词典、状态词与版本标记分离（「精校」不是状态）。
- `src/parser.js` 内置自然语言解析器，输出与 MCP 共用的条件对象；未知标签明确提示忽略。
- `src/metrics.js` 展示顺序 `月票 > 榜单 > 收藏/粉丝 > 在读人数 > 评分 > 推荐票`；首选平台最多两条，全缺写「暂无评分」。
- `src/query.js` 硬过滤 → 分层排序（起点指标 > 站内热度 > 其他外部指标）→ 逐级放宽并明示；结果卡 9 项固定顺序。
- `src/adapters/` 三个内置示例适配器：`goread.cc` 已做真实页面抓取与检索验证；`qidian` / `fanqie` 仅过离线夹具（番茄列表页有自定义字体混淆，实抓会停下并明示，不写乱码）。工具本身不依赖它们。
- `src/http.js` 按域名单并发限速、磁盘缓存、重试，失败不写脏缓存。
- `src/mcp.js` 五工具：`book_top` / `book_recommend` / `book_similar` / `book_scores` / `book_snapshot`。
- `src/web.js` + `public/` 七页轻量网页：引导 / 首页 / 分类标签 / 结果 / 详情 / 推荐 / 书库管理。

三份规格：`pages-and-fields.md`、`query-schema.md`、`search-and-ranking.md`。改设计要同步更新规格。
