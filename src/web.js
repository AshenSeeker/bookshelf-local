// 轻量本地网页服务（零依赖）：静态资源 + 只读 API，直接走同一套检索链路。
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  openDb, activeSnapshot, listSnapshots, setMeta, loadBook, loadMetricsByBook,
  refreshSnapshotStats, defaultDataPath,
} from './db.js';
import { search, buildCard, similarBooks, disambiguateByName } from './query.js';
import { parseNaturalLanguage, validateCondition } from './parser.js';
import { readSlices, buildSlices, SLICE_BASIS } from './slices.js';
import { CATEGORIES, TAG_DICT, normalizeCategory } from './dictionary.js';
import { formatMetric, pickDisplayMetrics, NO_METRIC } from './metrics.js';
import { callTool, TOOLS } from './mcp.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function json(res, obj, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj, null, 2));
}

function titleIndex(db, snapshot) {
  const rows = db.prepare('SELECT title, aliases, author FROM books WHERE snapshot_date = ?').all(snapshot);
  const titles = new Set(), authors = new Set();
  for (const r of rows) {
    titles.add(r.title);
    for (const a of JSON.parse(r.aliases || '[]')) titles.add(a);
    if (r.author) authors.add(r.author);
  }
  return { titles, authors };
}

function conditionFromUrl(url, db, snapshot) {
  const p = url.searchParams;
  const mode = p.get('parse_method') || '内置解析';
  let parsed;
  if (p.get('condition')) {
    parsed = { condition: validateCondition(JSON.parse(p.get('condition'))).condition, parseMethod: '手动条件', ignored: [], warnings: [], unrecognized: [] };
  } else if (mode === '手动条件' && p.get('query')) {
    parsed = { condition: validateCondition({ query: p.get('query') }).condition, parseMethod: '手动条件', ignored: [], warnings: [], unrecognized: [] };
  } else {
    parsed = parseNaturalLanguage(p.get('text') || '', titleIndex(db, snapshot));
  }
  const c = { ...parsed.condition };
  for (const k of ['query', 'categories', 'tags_include', 'tags_exclude', 'status', 'word_range', 'require_rating', 'sort', 'limit']) {
    const v = p.get(k);
    if (v === null || v === '') continue;
    if (k === 'limit') c.limit = Number(v);
    else if (k === 'require_rating') c.require_rating = v === 'true' || v === '1';
    else if (['categories', 'tags_include', 'tags_exclude'].includes(k)) c[k] = v.split(',').filter(Boolean);
    else if (k === 'word_range') c.word_range = v.split(',').map((x) => x === '' || x === 'null' ? null : Number(x));
    else c[k] = v;
  }
  const validated = validateCondition(c);
  const parseMethod = p.get('condition') ? '手动条件' : (mode === '手动条件' || mode === '模型解析') ? mode : parsed.parseMethod;
  return { condition: validated.condition, parseMethod, ignored: [...parsed.ignored, ...validated.ignored], warnings: [...(parsed.hints ?? []), ...validated.warnings], unrecognized: parsed.unrecognized };
}

export function createWebServer({ dbPath = defaultDataPath(), port = 0, host = '127.0.0.1' } = {}) {
  const db = openDb(dbPath);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    try {
      if (url.pathname.startsWith('/api/')) {
        const snapshot = url.searchParams.get('snapshot_date') || activeSnapshot(db);
        if (url.pathname === '/api/state') {
          const snaps = listSnapshots(db);
          return json(res, {
            snapshot_date: snapshot || '',
            snapshots: snaps,
            has_books: Boolean(snapshot),
            categories: CATEGORIES,
            tag_dict: TAG_DICT,
            metric_order: ['月票', '榜单', '收藏/粉丝', '在读人数', '评分', '推荐票'],
            no_metric_label: NO_METRIC,
            slice_basis: SLICE_BASIS,
            mcp_tools: TOOLS.map((t) => t.name),
          });
        }
        if (!snapshot) return json(res, { error: '库为空，请先引导建库' }, 400);

        if (url.pathname === '/api/slices') {
          const cat = url.searchParams.get('category') || '';
          const snapshots = loadMetricsByBook(db, snapshot);
          const books = db.prepare('SELECT * FROM books WHERE snapshot_date = ?').all(snapshot);
          const byId = new Map(books.map((b) => [b.book_id, b]));
          const slices = readSlices(db, snapshot)
            .filter((s) => s.slice_type === 'category' && (!cat || s.category === normalizeCategory(cat) || s.category === cat))
            .map((s) => ({
              category: s.category, basis: s.basis,
              books: s.book_ids.map((id) => {
                const b = byId.get(id);
                return b ? buildCard({ ...b, _metrics: snapshots.get(id) ?? [], _snapshot_date: snapshot }) : null;
              }).filter(Boolean),
            }));
          return json(res, { snapshot_date: snapshot, basis: SLICE_BASIS, slices });
        }

        if (url.pathname === '/api/search') {
          const { condition, parseMethod, ignored, warnings, unrecognized } = conditionFromUrl(url, db, snapshot);
          const r = search(db, condition, snapshot);
          return json(res, {
            snapshot_date: r.snapshot_date, parse_method: parseMethod,
            condition: r.condition, original_condition: r.original_condition,
            total: r.total, relaxations: r.relaxations, suggestions: r.suggestions,
            ignored, warnings, unrecognized,
            cards: r.cards.map((c) => ({ ...c, metric_candidates: c.metric_candidates.map((m) => ({ ...m, display: formatMetric(m) })) })),
          });
        }

        if (url.pathname === '/api/book') {
          const id = url.searchParams.get('book_id');
          const title = url.searchParams.get('title') || '';
          const author = url.searchParams.get('author') || '';
          const dis = id ? { matched: loadBook(db, id, snapshot), candidates: [], confidence: 1, ambiguous: false } : disambiguateByName(db, title, author, snapshot);
          if (!dis.matched) return json(res, { snapshot_date: snapshot, matched: false, candidates: dis.candidates, message: '书名未精确命中，请从候选里选定或补充作者' });
          const metrics = loadMetricsByBook(db, snapshot).get(dis.matched.book_id) ?? [];
          const display = pickDisplayMetrics(metrics);
          return json(res, {
            snapshot_date: snapshot, matched: true, parse_method: '内置解析',
            book: dis.matched,
            confidence: dis.confidence, ambiguous: dis.ambiguous,
            display_metrics: display.texts, no_metric_label: NO_METRIC,
            metrics: metrics.map((m) => ({ ...m, display: formatMetric(m) })),
            similar: similarBooks(db, dis.matched.book_id, snapshot, 5),
          });
        }

        if (url.pathname === '/api/export-query') {
          const { condition, parseMethod } = conditionFromUrl(url, db, snapshot);
          return json(res, {
            parse_method: parseMethod, snapshot_date: snapshot,
            tool: 'book_recommend', arguments: { ...condition, snapshot_date: snapshot },
          });
        }

        if (url.pathname === '/api/snapshot/activate' && req.method === 'POST') {
          const body = JSON.parse(await new Promise((r) => { let s = ''; req.on('data', (c) => s += c); req.on('end', () => r(s)); }));
          if (!listSnapshots(db).some((s) => s.snapshot_date === body.snapshot_date)) return json(res, { error: '快照不存在' }, 400);
          setMeta(db, 'active_snapshot', body.snapshot_date);
          return json(res, { snapshot_date: body.snapshot_date });
        }

        if (url.pathname === '/api/slices/rebuild' && req.method === 'POST') {
          const s = buildSlices(db, snapshot);
          refreshSnapshotStats(db, snapshot, null);
          return json(res, { snapshot_date: snapshot, ...s, basis: SLICE_BASIS });
        }

        if (url.pathname === '/api/mcp-call' && req.method === 'POST') {
          const body = JSON.parse(await new Promise((r) => { let s = ''; req.on('data', (c) => s += c); req.on('end', () => r(s)); }));
          const out = callTool(db, body.name, body.arguments ?? {});
          const text = out.content?.[0]?.text;
          return json(res, text ? JSON.parse(text) : out);
        }

        return json(res, { error: `未知接口 ${url.pathname}` }, 404);
      }

      const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
      const file = join(PUBLIC, rel);
      if (!file.startsWith(PUBLIC) || !existsSync(file)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Not found');
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(readFileSync(file));
    } catch (e) {
      json(res, { error: e.message }, 500);
    }
  });
  return { server, db, listen: () => new Promise((r) => server.listen(port, host, () => r({ host, port: server.address().port, url: `http://${host}:${server.address().port}` }))) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2]) || 8765;
  const app = createWebServer({ dbPath: process.argv[3] || defaultDataPath(), port });
  app.listen().then(({ url }) => console.log(`bookshelf web: ${url}`));
}
