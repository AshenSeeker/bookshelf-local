// MCP 五工具离线断言 + stdio 握手。
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { openDb } from '../src/db.js';
import { importBooks } from '../src/crawl.js';
import { callTool, startMcpServer, TOOLS } from '../src/mcp.js';

function book(id, title, author, category, tags, metrics = []) {
  return {
    book: {
      book_id: id, title, author, category, tags, status: 'ongoing',
      intro: `${title} 的故事`, word_count: 500000, source_site: 'goread.cc',
      source_id: id.split(':')[1], source_url: `https://www.goread.cc/archives/${id.split(':')[1]}`,
      views: 10000 - metrics.length * 100, likes: 500, comments: 50,
    },
    metrics,
  };
}

const db = openDb(':memory:');
importBooks(db, [
  book('goread.cc:1', '诡异种田记', '作者甲', '科幻灵异', ['克苏鲁', '种田流'], [
    { book_id: 'goread.cc:1', platform: '起点', metric_type: 'monthly_tickets', raw_value: 26368, raw_text: '26368', fetched_date: '2026-12-26', match_confidence: 1 },
    { book_id: 'goread.cc:1', platform: '起点', metric_type: 'rank', raw_value: 11, raw_text: '11', rank_name: '男生月票榜', fetched_date: '2026-12-26', match_confidence: 1 },
  ]),
  book('goread.cc:2', '江湖夜雨', '作者乙', '武侠仙侠', ['传统武侠'], []),
  book('goread.cc:3', '诡异种田记', '作者丙', '科幻灵异', ['克苏鲁'], []),
], '2026-12-26');

const parse = (r) => JSON.parse(r.content[0].text);
assert.equal(TOOLS.length, 5);
assert.deepEqual(TOOLS.map((t) => t.name), ['book_top', 'book_recommend', 'book_similar', 'book_scores', 'book_snapshot']);

const snap = parse(callTool(db, 'book_snapshot', {}));
assert.equal(snap.book_count, 3);
assert.ok(snap.metric_display_order.includes('月票'));

const top = parse(callTool(db, 'book_top', { category: '科幻灵异' }));
assert.equal(top.slices.length, 1);
assert.equal(top.slices[0].books.length, 2);
assert.ok(top.slices[0].basis.includes('非权威榜单'));

const rec = parse(callTool(db, 'book_recommend', { tags_include: ['克苏鲁'], sort: 'qidian' }));
assert.equal(rec.total, 2);
assert.equal(rec.cards[0].book_id, 'goread.cc:1');
assert.ok(rec.cards[0].external_metrics[0].includes('月票') || rec.cards[0].external_metrics[0].includes('男生月票榜'));

const nl = parse(callTool(db, 'book_recommend', { text: '不要系统流，克苏鲁' }));
assert.ok(nl.condition.tags_exclude.includes('系统流'));
assert.ok(nl.condition.tags_include.includes('克苏鲁'));
assert.equal(nl.relaxations.length, 0);

const sim = parse(callTool(db, 'book_similar', { title: '诡异种田记', author: '作者甲' }));
assert.equal(sim.matched, true);
assert.equal(sim.book.book_id, 'goread.cc:1');
assert.equal(sim.similar.length, 2);

const amb = parse(callTool(db, 'book_scores', { title: '诡异种田记' }));
assert.equal(amb.matched, false);
assert.equal(amb.candidates.length, 2);
assert.ok(amb.message.includes('候选'));

const scores = parse(callTool(db, 'book_scores', { title: '诡异种田记', author: '作者甲' }));
assert.equal(scores.matched, true);
assert.equal(scores.details.length, 2);
assert.equal(scores.no_metric_label, '暂无评分');
assert.ok(scores.display_metrics[0].includes('月票') || scores.display_metrics[0].includes('男生月票榜'));

// stdio JSON-RPC 握手
const input = new PassThrough();
const output = new PassThrough();
let out = '';
output.on('data', (d) => { out += d.toString(); });
const srv = startMcpServer({ dbPath: ':memory:', input, output });
input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
await new Promise((r) => setTimeout(r, 80));
const lines = out.trim().split('\n').map((l) => JSON.parse(l));
assert.equal(lines.length, 2);
assert.equal(lines[0].result.capabilities.tools !== undefined, true);
assert.equal(lines[1].result.tools.length, 5);
srv.close();
db.close();
console.log('OK: 第 3 步 MCP 五工具与 stdio 握手全部通过');
