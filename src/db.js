// 数据层：SQLite（node:sqlite，零外部依赖）。
// 书目与外部指标两张表分开；不补外部指标不影响作品存在。
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const METRIC_ORDER = [
  'monthly_tickets',
  'rank',
  'favorites',
  'fans',
  'readers',
  'score',
  'recommend_tickets',
];

export const METRIC_LABELS = {
  monthly_tickets: '月票',
  rank: '榜单',
  favorites: '收藏',
  fans: '粉丝',
  readers: '在读',
  score: '评分',
  recommend_tickets: '推荐票',
};

export function openDb(path = 'data/bookshelf.sqlite') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      snapshot_date TEXT PRIMARY KEY,
      source_site TEXT NOT NULL,
      book_count INTEGER NOT NULL DEFAULT 0,
      metric_coverage REAL NOT NULL DEFAULT 0,
      slices_ready INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    -- 不存正文，intro 只存简介。
    CREATE TABLE IF NOT EXISTS books (
      book_id TEXT NOT NULL,
      snapshot_date TEXT NOT NULL,
      title TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '[]',
      author TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'unknown',
      intro TEXT NOT NULL DEFAULT '',
      word_count INTEGER NOT NULL DEFAULT 0,
      source_site TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      source_id TEXT NOT NULL DEFAULT '',
      views REAL NOT NULL DEFAULT 0,
      likes REAL NOT NULL DEFAULT 0,
      comments REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (snapshot_date, book_id)
    );

    CREATE INDEX IF NOT EXISTS idx_books_snapshot ON books(snapshot_date);
    CREATE INDEX IF NOT EXISTS idx_books_author ON books(snapshot_date, author);

    -- 归一化后的标签倒排，集合运算用。
    CREATE TABLE IF NOT EXISTS book_tags (
      snapshot_date TEXT NOT NULL,
      tag_id TEXT NOT NULL,
      book_id TEXT NOT NULL,
      PRIMARY KEY (snapshot_date, tag_id, book_id)
    );
    CREATE INDEX IF NOT EXISTS idx_book_tags_book ON book_tags(snapshot_date, book_id);

    -- 书名/别名/作者/简介倒排：trigram 支持中文子串召回（≥3 字），1–2 字走 LIKE。
    CREATE VIRTUAL TABLE IF NOT EXISTS book_fts USING fts5(
      book_id UNINDEXED,
      snapshot_date UNINDEXED,
      title,
      aliases,
      author,
      intro,
      tokenize = 'trigram'
    );

    CREATE TABLE IF NOT EXISTS external_metrics (
      metric_id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL,
      snapshot_date TEXT NOT NULL,
      platform TEXT NOT NULL,
      metric_type TEXT NOT NULL,
      raw_value REAL,
      raw_text TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT '',
      full_score REAL,
      rater_count INTEGER,
      rank_name TEXT NOT NULL DEFAULT '',
      metric_url TEXT NOT NULL DEFAULT '',
      fetched_date TEXT NOT NULL DEFAULT '',
      match_confidence REAL NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_metrics_book ON external_metrics(snapshot_date, book_id);
    CREATE INDEX IF NOT EXISTS idx_metrics_platform ON external_metrics(snapshot_date, platform, metric_type);

    CREATE TABLE IF NOT EXISTS slices (
      slice_id TEXT PRIMARY KEY,
      slice_type TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '',
      tag_group TEXT NOT NULL DEFAULT '',
      book_ids TEXT NOT NULL DEFAULT '[]',
      basis TEXT NOT NULL,
      snapshot_date TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_slices_snapshot ON slices(snapshot_date);
  `);
}

export function getMeta(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

export function activeSnapshot(db) {
  const m = getMeta(db, 'active_snapshot');
  if (m) return m;
  const row = db.prepare('SELECT snapshot_date FROM snapshots ORDER BY snapshot_date DESC LIMIT 1').get();
  return row ? row.snapshot_date : null;
}

export function parseJson(value, fallback = []) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function upsertBook(db, book, snapshotDate) {
  const b = {
    book_id: String(book.book_id ?? book.source_id ?? book.title),
    title: String(book.title ?? '').trim(),
    aliases: JSON.stringify(book.aliases ?? []),
    author: String(book.author ?? ''),
    category: String(book.category ?? ''),
    tags: JSON.stringify(book.tags ?? []),
    status: String(book.status ?? 'unknown'),
    intro: String(book.intro ?? ''),
    word_count: Number(book.word_count ?? 0) || 0,
    source_site: String(book.source_site ?? ''),
    source_url: String(book.source_url ?? ''),
    source_id: String(book.source_id ?? ''),
    views: Number(book.views ?? 0) || 0,
    likes: Number(book.likes ?? 0) || 0,
    comments: Number(book.comments ?? 0) || 0,
  };
  db.prepare(`
    INSERT INTO books (
      book_id, snapshot_date, title, aliases, author, category, tags, status,
      intro, word_count, source_site, source_url, source_id, views, likes, comments
    ) VALUES (
      @book_id, @snapshot_date, @title, @aliases, @author, @category, @tags, @status,
      @intro, @word_count, @source_site, @source_url, @source_id, @views, @likes, @comments
    )
    ON CONFLICT(snapshot_date, book_id) DO UPDATE SET
      title = excluded.title, aliases = excluded.aliases, author = excluded.author,
      category = excluded.category, tags = excluded.tags, status = excluded.status,
      intro = excluded.intro, word_count = excluded.word_count,
      source_site = excluded.source_site, source_url = excluded.source_url,
      source_id = excluded.source_id, views = excluded.views,
      likes = excluded.likes, comments = excluded.comments
  `).run({ ...b, snapshot_date: snapshotDate });

  // 重建该书的 FTS 与标签倒排
  db.prepare('DELETE FROM book_fts WHERE book_id = ? AND snapshot_date = ?').run(b.book_id, snapshotDate);
  db.prepare(`INSERT INTO book_fts(book_id, snapshot_date, title, aliases, author, intro)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(b.book_id, snapshotDate, b.title, b.aliases, b.author, b.intro);
  db.prepare('DELETE FROM book_tags WHERE book_id = ? AND snapshot_date = ?').run(b.book_id, snapshotDate);
  const tags = new Set(book.tags ?? []);
  const ins = db.prepare('INSERT OR IGNORE INTO book_tags(snapshot_date, tag_id, book_id) VALUES (?, ?, ?)');
  for (const t of tags) if (t) ins.run(snapshotDate, String(t), b.book_id);
  return b.book_id;
}

export function upsertMetric(db, metric, snapshotDate) {
  const m = {
    metric_id: String(metric.metric_id ?? `${metric.book_id}|${metric.platform}|${metric.metric_type}|${metric.rank_name ?? ''}`),
    book_id: String(metric.book_id),
    snapshot_date: snapshotDate,
    platform: String(metric.platform ?? ''),
    metric_type: String(metric.metric_type ?? ''),
    raw_value: metric.raw_value == null ? null : Number(metric.raw_value),
    raw_text: String(metric.raw_text ?? (metric.raw_value == null ? '' : String(metric.raw_value))),
    unit: String(metric.unit ?? ''),
    full_score: metric.full_score == null ? null : Number(metric.full_score),
    rater_count: metric.rater_count == null ? null : Number(metric.rater_count),
    rank_name: String(metric.rank_name ?? ''),
    metric_url: String(metric.metric_url ?? ''),
    fetched_date: String(metric.fetched_date ?? snapshotDate),
    match_confidence: metric.match_confidence == null ? 1 : Number(metric.match_confidence),
  };
  db.prepare(`
    INSERT INTO external_metrics (
      metric_id, book_id, snapshot_date, platform, metric_type, raw_value, raw_text,
      unit, full_score, rater_count, rank_name, metric_url, fetched_date, match_confidence
    ) VALUES (
      @metric_id, @book_id, @snapshot_date, @platform, @metric_type, @raw_value, @raw_text,
      @unit, @full_score, @rater_count, @rank_name, @metric_url, @fetched_date, @match_confidence
    )
    ON CONFLICT(metric_id) DO UPDATE SET
      raw_value = excluded.raw_value, raw_text = excluded.raw_text,
      unit = excluded.unit, full_score = excluded.full_score,
      rater_count = excluded.rater_count, rank_name = excluded.rank_name,
      metric_url = excluded.metric_url, fetched_date = excluded.fetched_date,
      match_confidence = excluded.match_confidence
  `).run(m);
  return m.metric_id;
}

export function loadBooks(db, snapshotDate) {
  const rows = db.prepare('SELECT * FROM books WHERE snapshot_date = ?').all(snapshotDate);
  return rows.map((r) => ({
    ...r,
    aliases: parseJson(r.aliases),
    tags: parseJson(r.tags),
  }));
}

export function loadBook(db, bookId, snapshotDate) {
  const r = db.prepare('SELECT * FROM books WHERE snapshot_date = ? AND book_id = ?').get(snapshotDate, bookId);
  if (!r) return null;
  return { ...r, aliases: parseJson(r.aliases), tags: parseJson(r.tags) };
}

export function loadMetricsByBook(db, snapshotDate) {
  const rows = db.prepare('SELECT * FROM external_metrics WHERE snapshot_date = ?').all(snapshotDate);
  const map = new Map();
  for (const m of rows) {
    if (!map.has(m.book_id)) map.set(m.book_id, []);
    map.get(m.book_id).push(m);
  }
  return map;
}

export function refreshSnapshotStats(db, snapshotDate, sourceSite) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM books WHERE snapshot_date = ?').get(snapshotDate).n;
  const covered = db.prepare('SELECT COUNT(DISTINCT book_id) AS n FROM external_metrics WHERE snapshot_date = ?').get(snapshotDate).n;
  const coverage = count ? covered / count : 0;
  const slicesReady = db.prepare('SELECT COUNT(*) AS n FROM slices WHERE snapshot_date = ?').get(snapshotDate).n > 0 ? 1 : 0;
  db.prepare(`
    INSERT INTO snapshots(snapshot_date, source_site, book_count, metric_coverage, slices_ready, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(snapshot_date) DO UPDATE SET
      source_site = excluded.source_site, book_count = excluded.book_count,
      metric_coverage = excluded.metric_coverage, slices_ready = excluded.slices_ready
  `).run(snapshotDate, sourceSite || 'mixed', count, coverage, slicesReady, new Date().toISOString());
  return { snapshot_date: snapshotDate, book_count: count, metric_coverage: coverage, slices_ready: Boolean(slicesReady) };
}

export function listSnapshots(db) {
  return db.prepare('SELECT * FROM snapshots ORDER BY snapshot_date DESC').all()
    .map((s) => ({ ...s, slices_ready: Boolean(s.slices_ready) }));
}

export function deleteSnapshot(db, snapshotDate) {
  for (const table of ['books', 'book_tags', 'book_fts', 'external_metrics', 'slices']) {
    db.prepare(`DELETE FROM ${table} WHERE snapshot_date = ?`).run(snapshotDate);
  }
  db.prepare('DELETE FROM snapshots WHERE snapshot_date = ?').run(snapshotDate);
  if (activeSnapshot(db) === snapshotDate) {
    const next = db.prepare('SELECT snapshot_date FROM snapshots ORDER BY snapshot_date DESC LIMIT 1').get();
    setMeta(db, 'active_snapshot', next ? next.snapshot_date : '');
  }
}

export function defaultDataPath() {
  return join(process.cwd(), 'data', 'bookshelf.sqlite');
}
