// 本地 MCP 服务（stdio / JSON-RPC 2.0，零依赖）。
// 工具共 5 个，与 UI 共用同一份条件对象与检索链路。
// 描述中明确：快照日期语义、暂无评分规则、外部指标类型与时效、匹配依据、同名消歧返回候选。
import { openDb, activeSnapshot, listSnapshots, loadBook, loadBooks, loadMetricsByBook, getMeta, defaultDataPath } from './db.js';
import { search, buildCard, similarBooks, disambiguateByName } from './query.js';
import { readSlices, SLICE_BASIS } from './slices.js';
import { formatMetric, pickDisplayMetrics, NO_METRIC } from './metrics.js';
import { CATEGORIES, TAG_DICT, normalize } from './dictionary.js';
import { parseNaturalLanguage } from './parser.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMON = '快照日期语义：结果只对应指定快照（缺省为当前激活快照），不是实时数据。外部指标按原样展示，不跨平台换算；有效评分不足时显示「暂无评分」，不补假分。指标类型含月票/榜单/收藏粉丝/在读人数/评分/推荐票，展示时带平台、榜名与抓取日期。同名书名以书名+作者消歧，命中多个时返回候选列表不擅自选定。';

export const TOOLS = [
  {
    name: 'book_top',
    description: `按大类读取离线精选切片（每类前五），直接查表不做推理。${SLICE_BASIS}。${COMMON}`,
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '大类名称，留空返回全部大类的精选切片' },
        snapshot_date: { type: 'string', description: '快照日期 YYYY-MM-DD，缺省为当前激活快照' },
      },
    },
  },
  {
    name: 'book_recommend',
    description: `按完整条件对象推荐书，走同一套硬过滤→分层排序→逐级放宽（放宽会明示松了哪条）。支持自然语言 text 或结构化条件字段；匹配依据见每张卡的 hit_reasons。${COMMON}`,
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '自然语言条件，与结构化字段可并用；结构化字段优先' },
        query: { type: 'string', description: '书名/作者/简介关键词' },
        categories: { type: 'array', items: { type: 'string' }, description: '大类，取自词典' },
        tags_include: { type: 'array', items: { type: 'string' }, description: '须命中的标签 ID' },
        tags_exclude: { type: 'array', items: { type: 'string' }, description: '排除的标签 ID' },
        status: { type: 'string', enum: ['any', 'ongoing', 'completed'], description: '连载状态' },
        word_range: { type: 'array', items: { type: 'number' }, description: '字数区间 [min, max]，单位字，null 表示不限' },
        require_rating: { type: 'boolean', description: '要求有任一外部指标（评分/月票/推荐票/在读人数/榜单/收藏粉丝）' },
        sort: { type: 'string', enum: ['relevance', 'qidian', 'site_heat', 'external_rating', 'title'], description: '偏好信号，只切换先看哪一档，不改变分层与硬过滤' },
        limit: { type: 'number', description: '最多返回条数，默认 20' },
        snapshot_date: { type: 'string', description: '快照日期 YYYY-MM-DD，缺省为当前激活快照' },
      },
    },
  },
  {
    name: 'book_similar',
    description: `按书名与作者找相似书，依据共享标签或简介用词相近，每条附理由。${COMMON}`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '书名（精确匹配，作者用于同名消歧）' },
        author: { type: 'string', description: '作者，可选，用于同名消歧' },
        book_id: { type: 'string', description: '已知书 ID，可代替 title+author' },
        limit: { type: 'number', description: '最多返回条数，默认 5' },
        snapshot_date: { type: 'string', description: '快照日期 YYYY-MM-DD，缺省为当前激活快照' },
      },
      required: [],
    },
  },
  {
    name: 'book_scores',
    description: `返回某本书逐平台逐指标的明细、原始值、榜名、抓取日期与匹配置信度；缺位标「暂无评分」，不补假分。${COMMON}`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '书名（作者用于同名消歧）' },
        author: { type: 'string', description: '作者，可选，用于同名消歧' },
        book_id: { type: 'string', description: '已知书 ID，可代替 title+author' },
        snapshot_date: { type: 'string', description: '快照日期 YYYY-MM-DD，缺省为当前激活快照' },
      },
      required: [],
    },
  },
  {
    name: 'book_snapshot',
    description: '返回当前或指定快照的日期、收录本数、外部指标覆盖率、全部快照列表、标签与大类词典摘要。',
    inputSchema: {
      type: 'object',
      properties: { snapshot_date: { type: 'string', description: '快照日期 YYYY-MM-DD，缺省为当前激活快照' } },
    },
  },
];

function textResult(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] };
}

function resolveTarget(db, args, snapshot) {
  if (args.book_id) {
    const b = loadBook(db, args.book_id, snapshot);
    if (b) return { matched: b, candidates: [b], confidence: 1, ambiguous: false };
  }
  if (!args.title) return { matched: null, candidates: [], confidence: 0, ambiguous: false };
  const d = disambiguateByName(db, args.title, args.author, snapshot);
  return { ...d, candidates: d.candidates.map((c) => ({ book_id: c.book_id, title: c.title, author: c.author, source_site: c.source_site })) };
}

export function callTool(db, name, args = {}) {
  const snapshot = args.snapshot_date || activeSnapshot(db);
  if (!snapshot) return textResult({ error: '还没有任何快照。先运行抓取或导入，再查询。' });

  switch (name) {
    case 'book_snapshot': {
      const snaps = listSnapshots(db);
      const cur = snaps.find((s) => s.snapshot_date === snapshot) ?? null;
      return textResult({
        snapshot_date: snapshot,
        book_count: cur?.book_count ?? 0,
        metric_coverage: cur?.metric_coverage ?? 0,
        source: cur?.source ?? '',
        snapshots: snaps,
        categories: CATEGORIES,
        tag_count: Object.keys(TAG_DICT).length,
        metric_display_order: ['月票', '榜单', '收藏/粉丝', '在读人数', '评分', '推荐票'],
        no_metric_label: NO_METRIC,
      });
    }
    case 'book_top': {
      const slices = readSlices(db, snapshot).filter((s) => s.slice_type === 'category' && (!args.category || s.category === normalize(args.category)));
      const metricsMap = loadMetricsByBook(db, snapshot);
      const books = loadBooks(db, snapshot);
      const byId = new Map(books.map((b) => [b.book_id, b]));
      const out = slices.map((s) => ({
        category: s.category,
        basis: s.basis,
        books: s.book_ids.map((id) => {
          const b = byId.get(id);
          return b ? buildCard({ ...b, _metrics: metricsMap.get(id) ?? [], _snapshot_date: snapshot }) : null;
        }).filter(Boolean),
      }));
      return textResult({ snapshot_date: snapshot, basis: SLICE_BASIS, slices: out });
    }
    case 'book_recommend': {
      const condition = args.text ? parseNaturalLanguage(args.text, buildTitleIndex(db, snapshot)).condition : {};
      const explicit = { ...args };
      delete explicit.text;
      delete explicit.snapshot_date;
      for (const k of ['query', 'categories', 'tags_include', 'tags_exclude', 'status', 'word_range', 'require_rating', 'sort', 'limit']) {
        if (explicit[k] !== undefined) condition[k] = explicit[k];
      }
      const r = search(db, condition, snapshot);
      return textResult({
        snapshot_date: r.snapshot_date,
        condition: r.condition,
        total: r.total,
        relaxations: r.relaxations,
        suggestions: r.suggestions,
        cards: r.cards.map((c) => ({
          ...c,
          metric_candidates: c.metric_candidates.map((m) => ({ ...m, display: formatMetric(m) })),
        })),
      });
    }
    case 'book_similar': {
      const target = resolveTarget(db, args, snapshot);
      if (!target.matched) {
        return textResult({ snapshot_date: snapshot, matched: false, message: '书名未精确命中，请补充作者或从候选里选定', candidates: target.candidates });
      }
      return textResult({
        snapshot_date: snapshot,
        matched: true,
        book: { book_id: target.matched.book_id, title: target.matched.title, author: target.matched.author, confidence: target.confidence, ambiguous: target.ambiguous },
        similar: similarBooks(db, target.matched.book_id, snapshot, args.limit || 5),
      });
    }
    case 'book_scores': {
      const target = resolveTarget(db, args, snapshot);
      if (!target.matched) {
        return textResult({ snapshot_date: snapshot, matched: false, message: '书名未精确命中，请补充作者或从候选里选定', candidates: target.candidates });
      }
      const metrics = loadMetricsByBook(db, snapshot).get(target.matched.book_id) ?? [];
      const display = pickDisplayMetrics(metrics);
      return textResult({
        snapshot_date: snapshot,
        matched: true,
        book: { book_id: target.matched.book_id, title: target.matched.title, author: target.matched.author, confidence: target.confidence, ambiguous: target.ambiguous },
        display_metrics: display.texts,
        no_metric_label: NO_METRIC,
        details: metrics.map((m) => ({ ...m, display: formatMetric(m) })),
      });
    }
    default:
      return { error: `未知工具 ${name}` };
  }
}

function buildTitleIndex(db, snapshot) {
  const books = loadBooks(db, snapshot);
  const titles = new Set(books.map((b) => b.title));
  const authors = new Set(books.map((b) => b.author).filter(Boolean));
  return { titles, authors };
}

export function startMcpServer({ dbPath = defaultDataPath(), input = process.stdin, output = process.stdout } = {}) {
  const db = openDb(dbPath);
  let buf = '';
  input.setEncoding?.('utf8');
  input.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') continue;
      const id = msg.id;
      let result;
      if (msg.method === 'initialize') {
        result = {
          protocolVersion: msg.params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'bookshelf', version: '1.0.0' },
        };
      } else if (msg.method === 'ping') {
        result = {};
      } else if (msg.method === 'tools/list') {
        result = { tools: TOOLS };
      } else if (msg.method === 'tools/call') {
        try {
          result = callTool(db, msg.params?.name, msg.params?.arguments ?? {});
        } catch (e) {
          result = { isError: true, content: [{ type: 'text', text: `工具执行出错：${e.message}` }] };
        }
      } else {
        if (id !== undefined) output.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${msg.method}` } }) + '\n');
        continue;
      }
      if (id !== undefined) output.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
    }
  });
  return { db, close: () => db.close() };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startMcpServer({ dbPath: process.argv[2] || defaultDataPath() });
}
