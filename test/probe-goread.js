// 真实站点最小活体探测：只发 2 个请求（1 列表 + 1 详情），抓完直接本地检索验证。
// 用法：node test/probe-goread.js
import { createFetcher } from '../src/http.js';
import * as goread from '../src/adapters/goread.js';
import { openDb } from '../src/db.js';
import { importBooks } from '../src/crawl.js';
import { search } from '../src/query.js';

const fetcher = createFetcher({ rateLimitMs: 1500, timeoutMs: 20000, retries: 1, cacheDir: 'data/cache', verbose: true });
const listUrl = goread.listUrls()[0].url;
let listHtml;
try {
  listHtml = (await fetcher.get(listUrl)).body;
} catch (e) {
  console.log(`列表页抓取失败：${e.message}`);
  process.exit(1);
}
const list = goread.parseList(listHtml, { category: '', orderby: 'views' });
console.log(`列表页解析出 ${list.length} 个 /archives/ 链接，前 3 个：`);
for (const x of list.slice(0, 3)) console.log(`  ${x.source_id} ${x.title} ${x.source_url}`);
if (!list.length) { console.log('列表页没有可用书目，停下'); process.exit(1); }

const first = list[0];
let detail;
try {
  detail = goread.parseDetail((await fetcher.get(first.source_url)).body, {
    sourceUrl: first.source_url, sourceId: first.source_id,
  });
} catch (e) {
  console.log(`详情页抓取失败：${e.message}`);
  process.exit(1);
}
detail.views = first.views;
console.log('\n详情解析结果：');
console.log(JSON.stringify({ ...detail, intro: [...(detail.intro || '')].slice(0, 60).join('') }, null, 2));

const db = openDb(':memory:');
importBooks(db, [{ book: detail, metrics: detail.metrics ?? [] }], '2026-12-26');
const r = search(db, { query: detail.title.slice(0, 4) }, '2026-12-26');
console.log(`\n本地检索「${detail.title.slice(0, 4)}」命中 ${r.total} 本：`);
for (const c of r.cards) console.log(`  ${c.title} | ${c.author} | ${c.category} | ${c.external_metrics.join(' / ')} | ${c.hit_reasons.join('、')}`);
db.close();
