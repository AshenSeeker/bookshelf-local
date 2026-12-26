// 第 4 步轻量网页端到端断言（HTTP + 七页静态资源）。
import assert from 'node:assert/strict';
import { importSnapshot } from '../src/crawl.js';
import { createWebServer } from '../src/web.js';

const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const tmp = mkdtempSync(join(tmpdir(), 'bookshelf-web-'));
const payload = {
  snapshot_date: '2026-12-26',
  books: [
    { book_id: 'g:1', title: '诡异种田记', author: '作者甲', category: '科幻灵异', tags: ['克苏鲁', '种田流'], status: 'ongoing', intro: '在诡异氛围里经营一块田。', word_count: 482000, source_site: 'goread.cc', source_id: '1', source_url: 'https://www.goread.cc/archives/1', views: 123000, likes: 8000, comments: 900 },
    { book_id: 'g:2', title: '江湖夜雨', author: '作者乙', category: '武侠仙侠', tags: ['传统武侠'], status: 'completed', intro: '雨夜里的江湖。', word_count: 1200000, source_site: 'goread.cc', source_id: '2', source_url: 'https://www.goread.cc/archives/2', views: 60000, likes: 4000, comments: 300 },
  ],
  external_metrics: [{ book_id: 'g:1', platform: '起点', metric_type: 'monthly_tickets', raw_value: 26368, raw_text: '26368', fetched_date: '2026-12-26', match_confidence: 1 }],
};
const pkg = join(tmp, 'snapshot.json');
writeFileSync(pkg, JSON.stringify(payload), 'utf8');
const real = createWebServer({ dbPath: join(tmp, 'test.sqlite'), port: 0 });
importSnapshot(real.db, payload, '2026-12-26');
const { url } = await real.listen();
const get = async (p) => (await fetch(url + p)).json();

const state = await get('/api/state');
assert.equal(state.snapshot_date, '2026-12-26');
assert.equal(state.has_books, true);
assert.ok(state.metric_order.indexOf('月票') < state.metric_order.indexOf('榜单'));

const slices = await get('/api/slices');
assert.equal(slices.slices.length, 2);
assert.ok(slices.basis.includes('非权威榜单'));

const search = await get('/api/search?tags_include=克苏鲁&sort=qidian');
assert.equal(search.total, 1);
assert.equal(search.cards[0].external_metrics[0], '起点 月票 26368');
assert.equal(search.parse_method, '内置解析');

const book = await get('/api/book?book_id=g:1');
assert.equal(book.matched, true);
assert.equal(book.metrics.length, 1);
assert.equal(book.no_metric_label, '暂无评分');
const noScore = await get('/api/book?book_id=g:2');
assert.equal(noScore.display_metrics[0], '暂无评分');

const exp = await get('/api/export-query?tags_include=克苏鲁');
assert.equal(exp.tool, 'book_recommend');
assert.deepEqual(exp.arguments.tags_include, ['克苏鲁']);

const html = await (await fetch(url + '/')).text();
assert.ok(html.includes('内容更新截止到'));
assert.ok(html.includes('内置解析'));
const js = await (await fetch(url + '/app.js')).text();
assert.ok(js.includes('onboarding') && js.includes('manage') && js.includes('recommend'));
const css = await (await fetch(url + '/style.css')).text();
assert.ok(css.includes('--gray'));

const rebuild = await (await fetch(url + '/api/slices/rebuild', { method: 'POST' })).json();
assert.equal(rebuild.slices_ready, undefined);
assert.ok(rebuild.categories.length === 2);

real.server.close();
real.db.close();
rmSync(tmp, { recursive: true, force: true });
console.log('OK: 第 4 步轻量网页七页与接口全部通过');
