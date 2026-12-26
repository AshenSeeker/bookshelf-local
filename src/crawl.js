// 抓取与导入 CLI。
// 用法：
//   node src/crawl.js --site goread.cc --max-pages 3 --snapshot 2026-12-26
//   node src/crawl.js --site qidian --max-pages 3
//   node src/crawl.js --site fanqie --max-pages 2
//   node src/crawl.js --import books.json [--snapshot ...]
//   node src/crawl.js --load-snapshot snapshot.json [--snapshot ...]
// 页面结构不匹配 / 检测到字体混淆时直接停下，不写脏数据。
import { openDb, upsertBook, upsertMetric, refreshSnapshotStats, setMeta, activeSnapshot, defaultDataPath } from './db.js';
import { getAdapter, listAdapters } from './adapters/index.js';
import { createFetcher } from './http.js';
import { buildSlices } from './slices.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? true) : fallback;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

export function importBooks(db, items, snapshotDate) {
  let books = 0;
  let metrics = 0;
  for (const raw of items) {
    const b = raw.book ?? raw;
    const bookId = b.book_id || `${b.source_site || 'import'}:${b.source_id || b.title}`;
    upsertBook(db, {
      ...b,
      book_id: bookId,
      tags: (b.tags ?? []).map((t) => typeof t === 'string' ? t : String(t)),
    }, snapshotDate);
    books++;
    for (const m of raw.metrics ?? []) {
      upsertMetric(db, { ...m, book_id: m.book_id || bookId }, snapshotDate);
      metrics++;
    }
  }
  buildSlices(db, snapshotDate);
  refreshSnapshotStats(db, snapshotDate, 'import');
  setMeta(db, 'active_snapshot', snapshotDate);
  return { books, metrics };
}

export async function crawlSite(db, { site, maxPages = 3, snapshotDate = today(), rateMs = 1200, cacheDir = 'data/cache', fetchImpl } = {}) {
  const adapter = getAdapter(site);
  const fetcher = createFetcher({ rateLimitMs: rateMs, cacheDir, fetchImpl });
  const listUrls = typeof adapter.listUrls === 'function'
    ? adapter.listUrls()
    : (adapter.RANK_URLS ?? []).map((r) => ({ ...r, category: '' }));
  let books = 0;
  let metrics = 0;
  const warnings = [];
  const seen = new Set();

  for (const target of listUrls.slice(0, maxPages)) {
    let list;
    try {
      const res = await fetcher.get(target.url);
      if (typeof adapter.parseRankPage === 'function') {
        list = adapter.parseRankPage(res.body, { rankName: target.rankName, fetchedDate: snapshotDate });
      } else {
        list = adapter.parseList(res.body, { category: target.category, orderby: target.orderby });
      }
    } catch (e) {
      warnings.push(`${target.url}: ${e.message}`);
      continue;
    }
    for (const item of list) {
      if (seen.has(item.source_id)) continue;
      seen.add(item.source_id);
      let detail = null;
      try {
        const res = await fetcher.get(item.source_url);
        detail = adapter.parseDetail(res.body, {
          sourceUrl: item.source_url,
          sourceId: item.source_id,
          fetchedDate: snapshotDate,
        });
      } catch (e) {
        // 详情页抓取失败也停在当前项，不写半截数据；记录后继续下一本
        warnings.push(`${item.source_url}: ${e.message}`);
        continue;
      }
      // 列表位次代理：仅当详情页没有绝对浏览量时采用
      if (!detail.views && item.views) detail.views = item.views;
      upsertBook(db, detail, snapshotDate);
      books++;
      const allMetrics = [...(detail.metrics ?? []), ...(item.metrics ?? [])];
      for (const m of allMetrics) {
        upsertMetric(db, { ...m, book_id: detail.book_id, fetched_date: m.fetched_date || snapshotDate }, snapshotDate);
        metrics++;
      }
    }
  }
  buildSlices(db, snapshotDate);
  refreshSnapshotStats(db, snapshotDate, adapter.site);
  setMeta(db, 'active_snapshot', snapshotDate);
  return { site: adapter.site, snapshot_date: snapshotDate, books, metrics, warnings, fetchStats: fetcher.stats };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dbPath = arg('db', defaultDataPath());
  const db = openDb(dbPath);
  const snapshotDate = arg('snapshot', today());
  const site = arg('site');
  const doImport = arg('import');
  const loadSnapshot = arg('load-snapshot');
  if (!site && !doImport && !loadSnapshot) {
    console.log('可用适配器：');
    for (const a of listAdapters()) console.log(`  ${a.id} — ${a.name}：${a.notes}`);
    console.log('\n用法：--site <id> | --import <books.json> | --load-snapshot <snapshot.json> [--snapshot YYYY-MM-DD]');
  } else if (doImport) {
    const { readFileSync } = await import('node:fs');
    const items = JSON.parse(readFileSync(doImport, 'utf8'));
    const r = Array.isArray(items) ? importBooks(db, items, snapshotDate) : importSnapshot(db, items, snapshotDate);
    console.log(JSON.stringify({ snapshot_date: snapshotDate, ...r }, null, 2));
  } else if (loadSnapshot) {
    const { readFileSync } = await import('node:fs');
    const data = JSON.parse(readFileSync(loadSnapshot, 'utf8'));
    const r = importSnapshot(db, data, data.snapshot_date || snapshotDate);
    console.log(JSON.stringify({ snapshot_date: data.snapshot_date || snapshotDate, ...r }, null, 2));
  } else {
    const r = await crawlSite(db, {
      site,
      maxPages: Number(arg('max-pages', 3)),
      snapshotDate,
      rateMs: Number(arg('rate-ms', 1200)),
    });
    console.log(JSON.stringify(r, null, 2));
    if (r.books === 0) {
      console.error('没抓到任何书，快照未切换。按「有问题及时停」停下，请先检查上面的 warnings。');
      process.exitCode = 1;
    }
  }
}

export function importSnapshot(db, data, snapshotDate) {
  if (!data || !Array.isArray(data.books)) throw new Error('快照包需要 books 数组');
  const metricsByBook = new Map();
  for (const m of data.external_metrics ?? []) {
    if (!m.book_id) continue;
    if (!metricsByBook.has(m.book_id)) metricsByBook.set(m.book_id, []);
    metricsByBook.get(m.book_id).push(m);
  }
  const items = data.books.map((b) => ({
    book: b,
    metrics: [...(b.metrics ?? []), ...(metricsByBook.get(b.book_id) ?? [])],
  }));
  return importBooks(db, items, snapshotDate);
}
