// 小样本夹具 + 端到端断言（离线，不联网）
import assert from 'node:assert/strict';
import { openDb, upsertBook, upsertMetric, refreshSnapshotStats, setMeta, activeSnapshot } from '../src/db.js';
import { parseNaturalLanguage, validateCondition } from '../src/parser.js';
import { search, similarBooks, disambiguateByName } from '../src/query.js';
import { pickDisplayMetrics, wilsonLowerBound, formatMetric, NO_METRIC } from '../src/metrics.js';
import { buildSlices } from '../src/slices.js';

const SNAP = '2026-12-26';
const books = [
  {
    book_id: 'b1', title: '十日终焉', aliases: ['十日终焉之我', 'shizhong'],
    author: '杀虫队队员', category: '悬疑', tags: ['无限流', '推理', '末日求生', '求生'],
    status: 'completed', intro: '齐夏被拉入一个死亡游戏，需要破解规则活下去。',
    word_count: 3201000, source_site: '番茄', source_url: 'https://fanqienovel.com/page/7143038691944959011',
    views: 9800000, likes: 120000, comments: 30000,
  },
  {
    book_id: 'b2', title: '诡异氛围下的种田日常', aliases: [],
    author: '某作者', category: '科幻', tags: ['克苏鲁', '种田流', '轻松'],
    status: 'ongoing', intro: '在诡异氛围里经营一块田，慢慢揭开旧日秘密。',
    word_count: 480000, source_site: 'goread.cc', source_url: 'https://www.goread.cc/archives/1001',
    views: 120000, likes: 8000, comments: 900,
  },
  {
    book_id: 'b3', title: '武道！', aliases: [],
    author: '高楼大厦', category: '玄幻', tags: ['穿越', '系统流'],
    status: 'ongoing', intro: '穿越异世，靠系统一步步变强。',
    word_count: 2070300, source_site: '起点', source_url: 'https://www.qidian.com/book/1049534879/',
    views: 5600000, likes: 90000, comments: 12000,
  },
  {
    book_id: 'b4', title: '无系统的江湖', aliases: [],
    author: '老周', category: '武侠', tags: ['江湖', '无系统', '无金手指'],
    status: 'completed', intro: '没有系统也没有金手指，凭本事在江湖立足。',
    word_count: 900000, source_site: '起点', source_url: 'https://www.qidian.com/book/2000000001/',
    views: 300000, likes: 12000, comments: 2000,
  },
  {
    book_id: 'b5', title: '小城晚风', aliases: [],
    author: '阿明', category: '都市', tags: ['日常', '慢热'],
    status: 'ongoing', intro: '小城里缓慢发生的日常故事。',
    word_count: 150000, source_site: 'goread.cc', source_url: 'https://www.goread.cc/archives/1002',
    views: 8000, likes: 300, comments: 40,
  },
];

const metrics = [
  { book_id: 'b3', platform: '起点', metric_type: 'monthly_tickets', raw_value: 26368, raw_text: '26368', metric_url: 'https://www.qidian.com/book/1049534879/' },
  { book_id: 'b3', platform: '起点', metric_type: 'rank', raw_value: 11, raw_text: '11', rank_name: '男生月票榜' },
  { book_id: 'b3', platform: '起点', metric_type: 'recommend_tickets', raw_value: 237300, raw_text: '23.73万' },
  { book_id: 'b4', platform: '起点', metric_type: 'score', raw_value: 9.8, raw_text: '9.8', full_score: 10, rater_count: 3 },
  { book_id: 'b1', platform: '番茄', metric_type: 'readers', raw_value: 311000, raw_text: '31.1万' },
  { book_id: 'b1', platform: '番茄', metric_type: 'score', raw_value: 9.6, raw_text: '9.6', full_score: 10, rater_count: 123000 },
];

function buildFixture() {
  const db = openDb(':memory:');
  for (const b of books) upsertBook(db, b, SNAP);
  for (const m of metrics) upsertMetric(db, { ...m, fetched_date: SNAP }, SNAP);
  refreshSnapshotStats(db, SNAP, 'mixed');
  setMeta(db, 'active_snapshot', SNAP);
  buildSlices(db, SNAP);
  refreshSnapshotStats(db, SNAP, 'mixed');
  return db;
}

const db = buildFixture();
assert.equal(activeSnapshot(db), SNAP);

// 1. 条件对象校验
const v = validateCondition({ tags_include: ['克苏鲁', '不存在的标签'], tags_exclude: ['系统流'], status: 'completed', limit: 500 });
assert.deepEqual(v.condition.tags_include, ['克苏鲁']);
assert.deepEqual(v.condition.tags_exclude, ['系统流']);
assert.equal(v.condition.limit, 100);
assert.match(v.warnings.join(' '), /库里没这个标签，已忽略/);

// 2. 内置解析器：同义映射、否定、状态、字数、版本标记
const p = parseNaturalLanguage('诡异氛围+种田+不要系统流 全本 50万字以内 精校');
assert.deepEqual(p.condition.tags_include, ['克苏鲁', '种田流']);
assert.deepEqual(p.condition.tags_exclude, ['系统流']);
assert.equal(p.condition.status, 'completed');
assert.deepEqual(p.condition.word_range, [0, 500000]);
assert.ok(p.hints.some((h) => h.includes('精校')));

const direct = parseNaturalLanguage('《十日终焉》', { titles: new Set(['十日终焉']), authors: new Set() });
assert.equal(direct.condition.query, '十日终焉');
assert.equal(direct.condition.tags_include.length, 0);

// 3. 硬过滤不被算法盖掉
const hard = search(db, parseNaturalLanguage('不要系统流 悬疑').condition, SNAP);
assert.ok(hard.cards.every((c) => !c.tags.includes('系统流') || c.title === '十日终焉'));
const completed = search(db, { status: 'completed' }, SNAP);
assert.equal(completed.total, 2);
assert.ok(completed.cards.every((c) => c.status === 'completed'));

// 4. 固定顺序与格式化（月票 > 榜单 > 收藏/粉丝 > 在读人数 > 评分 > 推荐票）
const b3 = pickDisplayMetrics(metrics.filter((m) => m.book_id === 'b3'));
assert.deepEqual(b3.texts, ['起点 月票 26368', '起点 男生月票榜 No.11']);
const b1 = pickDisplayMetrics(metrics.filter((m) => m.book_id === 'b1'));
assert.deepEqual(b1.texts, ['番茄 在读 31.1万', '番茄 9.6 / 10 · 12.3 万人']);
assert.deepEqual(pickDisplayMetrics([]).texts, [NO_METRIC]);
assert.equal(formatMetric({ ...metrics[0], fetched_date: SNAP }, { withDate: true }).includes(SNAP), true);

// 5. 威尔逊下限压低低人数高分
assert.ok(wilsonLowerBound(9.8, 3) < wilsonLowerBound(9.6, 123000));

// 6. 分层排序：层内起点指标 > 站内热度 > 其他外部指标
const sorted = search(db, { sort: 'qidian' }, SNAP);
assert.equal(sorted.cards[0].book_id, 'b3'); // 起点月票
const { rankRows } = await import('../src/query.js');
const { loadBooks, loadMetricsByBook } = await import('../src/db.js');
const ranked = rankRows(loadBooks(db, SNAP), { sort: 'relevance', query: '', categories: [], tags_include: [], tags_exclude: [], status: 'any', word_range: [], require_rating: false, limit: 20 }, loadMetricsByBook(db, SNAP), SNAP);
assert.equal(ranked[0].book_id, 'b3', '起点指标档应在站内热度档之前');

// 7. 结果卡 9 项固定顺序 + 缺省占位
const card = sorted.cards.find((c) => c.book_id === 'b5');
assert.deepEqual(Object.keys(card).slice(0, 9), [
  'book_id', 'title', 'author', 'status', 'category', 'tags', 'intro', 'external_metrics', 'hit_reasons',
]);
assert.equal(card.external_metrics[0], NO_METRIC);
assert.deepEqual(card.tags, ['日常', '慢热']);
const { buildCard } = await import('../src/query.js');
assert.deepEqual(buildCard({ book_id: 'x', title: 'x', tags: [], intro: '', author: '', status: 'unknown', category: '', external_metrics: [], hit_reasons: [], source_url: '' }).tags, ['无标签']);

// 8. 逐级放宽必须明示
const relaxed = search(db, { tags_include: ['克苏鲁'], tags_exclude: ['种田流'], status: 'completed' }, SNAP);
assert.ok(relaxed.relaxations.length > 0);
assert.match(relaxed.relaxations[0].description, /后有/);

// 9. 相似作品带理由 / 同名消歧
const sim = similarBooks(db, 'b2', SNAP, 3);
assert.ok(sim.length > 0 && sim[0].hit_reasons[0].length > 0);
const dis = disambiguateByName(db, '十日终焉', '', SNAP);
assert.equal(dis.matched.book_id, 'b1');

// 10. 离线精选切片
const slices = db.prepare('SELECT * FROM slices WHERE snapshot_date = ?').all(SNAP);
assert.ok(slices.length > 1);
assert.ok(slices[0].basis.includes('非权威榜单'));

console.log('OK: 第 1 步核心断言全部通过');
