// 离线精选切片：快照构建时预计算，查询时纯查表、零推理。
// 必须写明「按快照期站内热度与已有外部指标算出的前五」，不是权威榜单。
import { loadBooks, loadMetricsByBook } from './db.js';
import { pickSignal, metricPriority, metricValue } from './metrics.js';

export const SLICE_BASIS = '按快照期站内热度与已有外部指标算出的前五，非权威榜单';

function heat(book) {
  return Number(book.views || 0) * 0.01 + Number(book.likes || 0) * 0.1 + Number(book.comments || 0);
}

export function buildSlices(db, snapshotDate) {
  const books = loadBooks(db, snapshotDate);
  const metricsMap = loadMetricsByBook(db, snapshotDate);
  db.prepare('DELETE FROM slices WHERE snapshot_date = ?').run(snapshotDate);
  const categories = [...new Set(books.map((b) => b.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  const ins = db.prepare(`INSERT INTO slices(slice_id, slice_type, category, tag_group, book_ids, basis, snapshot_date)
                          VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const count = db.prepare('SELECT COUNT(*) AS n FROM books WHERE snapshot_date = ?').get(snapshotDate).n;
  for (const category of categories) {
    const ranked = books.filter((b) => b.category === category).map((b, idx) => {
      const m = metricsMap.get(b.book_id) ?? [];
      const sig = pickSignal(m, 'relevance');
      return {
        book_id: b.book_id, idx,
        hasMetric: sig.group !== 'site',
        groupOrder: ['qidian', 'site', 'external'].indexOf(sig.group),
        metricOrder: sig.metric ? metricPriority(sig.metric.metric_type) : 0,
        metricValue: sig.value ?? 0,
        heat: heat(b),
      };
    });
    ranked.sort((a, b) =>
      Number(b.hasMetric) - Number(a.hasMetric) ||
      a.groupOrder - b.groupOrder ||
      a.metricOrder - b.metricOrder ||
      b.metricValue - a.metricValue ||
      b.heat - a.heat ||
      a.idx - b.idx);
    const ids = ranked.slice(0, 5).map((r) => r.book_id);
    ins.run(`cat:${snapshotDate}:${category}`, 'category', category, '', JSON.stringify(ids), SLICE_BASIS, snapshotDate);
  }
  ins.run(`all:${snapshotDate}`, 'overview', '', '', JSON.stringify([]), SLICE_BASIS, snapshotDate);
  return { categories, count };
}

export function readSlices(db, snapshotDate) {
  return db.prepare('SELECT * FROM slices WHERE snapshot_date = ?').all(snapshotDate).map((s) => ({
    ...s,
    book_ids: JSON.parse(s.book_ids),
  }));
}
