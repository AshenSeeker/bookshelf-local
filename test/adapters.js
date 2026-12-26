// 适配器离线夹具断言：结构解析、字体混淆检测、缓存与限速。
import assert from 'node:assert/strict';
import * as goread from '../src/adapters/goread.js';
import * as qidian from '../src/adapters/qidian.js';
import * as fanqie from '../src/adapters/fanqie.js';
import { createFetcher } from '../src/http.js';
import { openDb, activeSnapshot } from '../src/db.js';
import { importBooks } from '../src/crawl.js';

const pad = '<!-- ' + 'x'.repeat(300) + ' -->';
const goreadList = `<html><body>${pad}
  <a href="https://www.goread.cc/archives/1001">诡异种田记</a>
  <a href="https://www.goread.cc/archives/1002">江湖夜雨</a>
</body></html>`;
const goreadDetail = `<html><head>${pad}
  <meta name="keywords" content="克苏鲁味,连载,玄幻·科幻">
  <title>《诡异种田记》连载 (1-82章) 某作者-过目游</title></head><body>
  <div class="novel-header"><h1>《诡异种田记》连载（1-82章） 作者：某作者</h1></div>
  <div class="novel-intro"><h2>内容简介</h2><p>在诡异氛围里经营一块田。</p></div>
  <div class="novel-preview"><h2>第一章预览</h2><p>正文禁止存储</p></div>
  <div class="article-tags">
    <a title="查看更多分类文章" href="https://goread.cc/xuanhuankehuan">玄幻·科幻</a>
    <a href="https://goread.cc/archives/tag/kesulu"># 克苏鲁味</a>
    <a href="https://goread.cc/archives/tag/zhongtian"># 种田</a>
    <a href="https://goread.cc/archives/tag/jingjiao"># 精校</a>
  </div>
</body></html>`;
const gList = goread.parseList(goreadList, { category: '科幻灵异', orderby: 'views' });
assert.equal(gList.length, 2);
assert.equal(gList[0].views, 99999);
const gDetail = goread.parseDetail(goreadDetail, { sourceUrl: gList[0].source_url, sourceId: gList[0].source_id });
assert.equal(gDetail.title, '诡异种田记');
assert.equal(gDetail.author, '某作者');
assert.equal(gDetail.status, 'ongoing');
assert.equal(gDetail.category, '玄幻·科幻');
assert.ok(gDetail.tags.includes('克苏鲁'));
assert.ok(gDetail.tags.includes('种田流'));
assert.ok(!gDetail.intro.includes('正文禁止存储'));
assert.deepEqual(gDetail._version_markers, ['精校']);

const qidianDetail = `<html><head><title>武道！</title>${pad}
  <meta name="description" content="穿越异世靠系统变强。"></head><body>
  作者：高楼大厦 类别：玄幻 状态：连载中 字数：207.03万字 总推荐：23.73万 本月票：26368 月票排名：第11
  <a href="https://www.qidian.com/tag/穿越">穿越</a>
  <a href="https://www.qidian.com/tag/系统流">系统流</a>
</body></html>`;
const q = qidian.parseDetail(qidianDetail, { sourceUrl: 'https://www.qidian.com/book/1049534879/', sourceId: '1049534879', fetchedDate: '2026-12-26' });
assert.equal(q.title, '武道！');
assert.equal(q.word_count, 2070300);
assert.deepEqual(q.tags, ['穿越', '系统流']);
assert.equal(q.metrics.find((m) => m.metric_type === 'monthly_tickets').raw_value, 26368);
assert.equal(q.metrics.find((m) => m.metric_type === 'rank').rank_name, '男生月票榜');

const fanqieDetail = `<html><head><title>十日终焉</title>${pad}
  <meta name="description" content="齐夏被拉入死亡游戏。"></head><body>
  作者：杀虫队队员 状态：已完结 字数：320.1万字 标签：悬疑 脑洞 推理 无限流 求生 末日求生
</body></html>`;
const f = fanqie.parseDetail(fanqieDetail, { sourceUrl: 'https://fanqienovel.com/page/7143038691944959011', sourceId: '7143038691944959011', fetchedDate: '2026-12-26' });
assert.equal(f.status, 'completed');
assert.ok(f.tags.includes('无限流'));
assert.ok(f.tags.includes('末日求生'));
assert.equal(f.word_count, 3201000);

// 字体混淆必须停下，不写脏数据
const obfuscated = `<html><body>${pad}<a href="https://fanqienovel.com/page/1">探郎，！</a></body></html>`;
assert.throws(() => fanqie.parseList(obfuscated), /字体混淆/);

// 缓存 + 限速
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const tmpCache = mkdtempSync(join(tmpdir(), 'bookshelf-cache-'));
let calls = 0;
const fetcher = createFetcher({ cacheDir: tmpCache, rateLimitMs: 0, fetchImpl: async () => { calls++; return { status: 200, text: async () => '<html>ok</html>' }; } });
const r1 = await fetcher.get('https://example.invalid/a');
const r2 = await fetcher.get('https://example.invalid/a');
assert.equal(r1.fromCache, false);
assert.equal(r2.fromCache, true);
assert.equal(calls, 1);
rmSync(tmpCache, { recursive: true, force: true });

// 快照包导入
const db = openDb(':memory:');
const imported = importBooks(db, [
  { book: gDetail, metrics: [] },
  { book: q, metrics: q.metrics },
  { book: f, metrics: f.metrics },
], '2026-12-26');
assert.equal(imported.books, 3);
assert.equal(activeSnapshot(db), '2026-12-26');

console.log('OK: 第 2 步适配器与抓取底层断言全部通过');
