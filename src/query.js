// 检索链路：输入归一 → 召回 → 硬过滤 → 分层排序 → 展示解释。
// 确定性、可复现、离线：同一条件对象 + 同一快照 = 同一批结果、同一顺序。
import { loadBooks, loadMetricsByBook } from './db.js';
import { normalize } from './dictionary.js';
import { pickDisplayMetrics, pickSignal, signalGroup, metricPriority, metricValue, hasAnyExternalMetric } from './metrics.js';
import { validateCondition } from './parser.js';

export function ftsEscape(text) {
  return `"${String(text).replace(/"/g, '""')}"`;
}

export function levenshtein(a, b) {
  const x = [...a], y = [...b];
  if (Math.abs(x.length - y.length) > 4) return 99;
  const prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    let cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev.splice(0, prev.length, ...cur);
  }
  return prev[y.length];
}

function recallByQuery(db, snapshot, text) {
  const q = normalize(text);
  if (!q) return null;
  let ids;
  if ([...q].length >= 3) {
    try {
      ids = db.prepare(`SELECT DISTINCT book_id FROM book_fts WHERE snapshot_date = ? AND book_fts MATCH ?`)
        .all(snapshot, ftsEscape(q)).map((r) => r.book_id);
    } catch {
      ids = [];
    }
  }
  if (!ids || !ids.length) {
    ids = db.prepare(`SELECT DISTINCT book_id FROM book_fts WHERE snapshot_date = ? AND (title LIKE ? OR aliases LIKE ? OR author LIKE ? OR intro LIKE ?)`)
      .all(snapshot, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`).map((r) => r.book_id);
  }
  if (ids.length) return new Set(ids);
  // 错别字兜底：编辑距离 / n-gram
  const books = loadBooks(db, snapshot);
  const fuzzy = new Set();
  const maxDist = [...q].length <= 2 ? 1 : [...q].length <= 5 ? 2 : 3;
  for (const b of books) {
    const candidates = [b.title, ...(b.aliases ?? []), b.author];
    if (candidates.some((c) => c && (levenshtein(normalize(c), q) <= maxDist || normalize(c).includes(q.slice(0, 2))))) {
      fuzzy.add(b.book_id);
    }
  }
  return fuzzy;
}

function recallByTags(db, snapshot, tagsInclude, tagsExclude) {
  let ids = null;
  for (const t of tagsInclude) {
    const set = new Set(db.prepare('SELECT book_id FROM book_tags WHERE snapshot_date = ? AND tag_id = ?')
      .all(snapshot, t).map((r) => r.book_id));
    ids = ids === null ? set : new Set([...ids].filter((id) => set.has(id)));
    if (!ids.size) return new Set();
  }
  if (tagsExclude.length) {
    const ex = new Set(db.prepare(`SELECT DISTINCT book_id FROM book_tags WHERE snapshot_date = ? AND tag_id IN (${tagsExclude.map(() => '?').join(',')})`)
      .all(snapshot, ...tagsExclude).map((r) => r.book_id));
    ids = ids === null ? new Set(db.prepare('SELECT book_id FROM books WHERE snapshot_date = ?').all(snapshot).map((r) => r.book_id)) : ids;
    for (const id of ex) ids.delete(id);
  }
  return ids;
}

export function hardFilter(book, condition, metrics) {
  const tags = new Set(book.tags ?? []);
  for (const t of condition.tags_exclude) if (tags.has(t)) return `排除标签 ${t}`;
  if (condition.status !== 'any' && book.status !== condition.status) return `状态 ${book.status}`;
  if (condition.categories.length && !condition.categories.includes(book.category)) return `大类 ${book.category}`;
  if (condition.word_range.length) {
    const [min, max] = condition.word_range;
    const wc = Number(book.word_count) || 0;
    if (min != null && wc < min) return `字数 ${wc}`;
    if (max != null && wc > max) return `字数 ${wc}`;
  }
  if (condition.require_rating && !hasAnyExternalMetric(metrics)) return '暂无评分';
  return null;
}

export function computeHit(book, condition, metrics) {
  const title = normalize(book.title);
  const intro = normalize(book.intro);
  const author = normalize(book.author);
  const q = normalize(condition.query || '');
  const reasons = [];
  let tier = 0;
  let specificity = 0;

  if (q) {
    if (title === q) { tier = 3; specificity = 1000; reasons.push(`书名精确命中「${book.title}」`); }
    else if (title.includes(q)) { tier = 2; specificity = 800; reasons.push(`书名含「${q}」`); }
    else if (author && author.includes(q)) { tier = 2; specificity = 700; reasons.push(`作者命中「${book.author}」`); }
    else if (intro.includes(q)) { tier = 1; specificity = 400; reasons.push('简介含关键词'); }
    else { tier = 0; reasons.push('关键词宽松召回'); }
  }

  const tags = new Set(book.tags ?? []);
  const hitTags = condition.tags_include.filter((t) => tags.has(t));
  if (hitTags.length) {
    reasons.push(`命中标签 ${hitTags.join('、')}`);
    const tagTier = hitTags.length === condition.tags_include.length ? 2 : 1;
    tier = Math.max(tier, tagTier);
    specificity += hitTags.length * 100;
  }
  if (condition.categories.length && condition.categories.includes(book.category)) {
    reasons.push(`命中大类 ${book.category}`);
    tier = Math.max(tier, q || hitTags.length ? tier : 1);
    specificity += 50;
  }
  if (!reasons.length) reasons.push('命中大类');
  if (condition.require_rating && metrics.length) reasons.push('有外部指标');
  return { tier, specificity, reasons };
}

function siteHeat(book) {
  return Number(book.views || 0) * 0.01 + Number(book.likes || 0) * 0.1 + Number(book.comments || 0);
}

// 打散：同作者、同系列不连着铺满一屏（确定性重排）。
function spreadAuthors(rows) {
  const out = [];
  const pool = [...rows];
  const key = (r) => r.book?.author || (r.book?.title ?? r.title ?? '').slice(0, 2);
  while (pool.length) {
    const used = new Set(out.slice(-2).map(key));
    let idx = pool.findIndex((r) => !used.has(key(r)));
    if (idx === -1) idx = 0;
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

const GLOBAL_GROUP_ORDER = {
  relevance: ['qidian', 'site', 'external'],
  qidian: ['qidian', 'site', 'external'],
  site_heat: ['site', 'qidian', 'external'],
  external_rating: ['qidian', 'external', 'site'],
  title: ['site'],
};

export function rankRows(rows, condition, metricsMap, snapshot) {
  const groupOrder = GLOBAL_GROUP_ORDER[condition.sort] ?? GLOBAL_GROUP_ORDER.relevance;
  const groupRank = (g) => {
    const i = groupOrder.indexOf(g);
    return i === -1 ? 99 : i;
  };
  const decorated = rows.map((book, idx) => {
    const metrics = metricsMap.get(book.book_id) ?? [];
    const hit = computeHit(book, condition, metrics);
    const sig = pickSignal(metrics, condition.sort);
    return {
      book, metrics, hit, sig,
      groupOrder: groupRank(sig.group),
      metricOrder: sig.metric ? metricPriority(sig.metric.metric_type) : 0,
      metricValue: sig.value ?? 0,
      heat: siteHeat(book),
      idx,
    };
  });
  decorated.sort((a, b) => {
    if (a.hit.tier !== b.hit.tier) return b.hit.tier - a.hit.tier;
    if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
    if (a.sig.group === 'site') {
      if (a.heat !== b.heat) return b.heat - a.heat;
    } else if (a.sig.metric && b.sig.metric) {
      // 同一档内按固定指标顺序挑，再比该指标的值
      if (a.metricOrder !== b.metricOrder) return a.metricOrder - b.metricOrder;
      if (a.metricValue !== b.metricValue) return b.metricValue - a.metricValue;
    }
    if (condition.sort === 'title') {
      const d = a.book.title.localeCompare(b.book.title, 'zh-Hans-CN');
      if (d !== 0) return d;
    }
    if (a.hit.specificity !== b.hit.specificity) return b.hit.specificity - a.hit.specificity;
    return a.idx - b.idx;
  });
  const spread = spreadAuthors(decorated);
  return spread.map((d) => ({
    ...d.book,
    _metrics: d.metrics,
    _hit_reasons: d.hit.reasons,
    _tier: d.hit.tier,
    _signal: d.sig.group,
    _snapshot_date: snapshot,
  }));
}

export function buildCard(row) {
  const metrics = row._metrics ?? [];
  const display = pickDisplayMetrics(metrics);
  return {
    book_id: row.book_id,
    // 结果卡 9 项，顺序固定，缺位原位灰字占位
    title: row.title,
    author: row.author || '作者未录',
    status: row.status && row.status !== 'unknown' ? row.status : '状态未录',
    category: row.category || '未分类',
    tags: (row.tags ?? []).slice(0, 3).length ? (row.tags ?? []).slice(0, 3) : ['无标签'],
    intro: row.intro ? [...row.intro].slice(0, 80).join('') : '暂无简介',
    external_metrics: display.texts,
    hit_reasons: row._hit_reasons?.length ? row._hit_reasons : ['命中大类'],
    source_url: row.source_url,
    source_site: row.source_site,
    snapshot_date: row._snapshot_date,
    fetched_date: display.metrics[0]?.fetched_date || '',
    metric_candidates: metrics,
    _tier: row._tier,
    _signal: row._signal,
    _author_raw: row.author,
    _intro_full: row.intro,
    _word_count: row.word_count,
    _aliases: row.aliases,
  };
}

export function recallCandidates(db, condition, snapshot) {
  const books = loadBooks(db, snapshot);
  const metricsMap = loadMetricsByBook(db, snapshot);
  const qSet = condition.query ? recallByQuery(db, snapshot, condition.query) : null;
  const tSet = recallByTags(db, snapshot, condition.tags_include, condition.tags_exclude);
  let pool;
  if (qSet && tSet) pool = books.filter((b) => qSet.has(b.book_id) && tSet.has(b.book_id));
  else if (qSet) pool = books.filter((b) => qSet.has(b.book_id));
  else if (tSet) pool = books.filter((b) => tSet.has(b.book_id));
  else pool = books;
  return pool.filter((b) => {
    const reason = hardFilter(b, condition, metricsMap.get(b.book_id) ?? []);
    return reason === null;
  });
}

export const RELAXATION_STEPS = [
  { key: 'tags_exclude', label: (c) => `去掉『不要${c.tags_exclude.join('、')}』` },
  { key: 'tags_include', label: (c) => `去掉标签条件『${c.tags_include.at(-1)}』` },
  { key: 'word_range', label: () => '去掉字数范围' },
  { key: 'status', label: () => '放开状态限制' },
  { key: 'categories', label: () => '放开大类限制' },
  { key: 'require_rating', label: () => '放开「要求有外部指标」' },
  { key: 'query', label: () => '去掉关键词，按标签与大类召回' },
];

function cloneCondition(c) {
  return JSON.parse(JSON.stringify(c));
}

// 逐级放宽，并明说松了哪一条；不默默塞不相干结果。
export function search(db, rawCondition, snapshot, { limit } = {}) {
  const normalized = validateCondition(rawCondition || {}).condition;
  if (limit) normalized.limit = Math.max(1, Math.min(100, Number(limit) || 20));
  let condition = cloneCondition(normalized);
  const books = loadBooks(db, snapshot);
  const metricsMap = loadMetricsByBook(db, snapshot);
  const relaxations = [];
  let pool = recallCandidates(db, condition, snapshot);
  let guard = 0;

  while (pool.length === 0 && guard++ < RELAXATION_STEPS.length + 1) {
    const step = RELAXATION_STEPS.find((s) => {
      const c = condition;
      if (s.key === 'status') return c.status !== 'any';
      return Array.isArray(c[s.key]) ? c[s.key].length > 0 : c[s.key] === true;
    });
    if (!step) break;
    const label = step.label(condition);
    if (step.key === 'status' || step.key === 'require_rating') condition[step.key] = step.key === 'status' ? 'any' : false;
    else if (step.key === 'tags_include') condition.tags_include = condition.tags_include.slice(0, -1);
    else condition[step.key] = [];
    pool = recallCandidates(db, condition, snapshot);
    relaxations.push({ step: step.key, description: `${label}后有 ${pool.length} 本` });
  }

  const ranked = rankRows(pool, condition, metricsMap, snapshot);
  const cap = limit ?? condition.limit ?? 20;
  const finalCondition = condition;
  return {
    condition: finalCondition,
    original_condition: rawCondition,
    snapshot_date: snapshot,
    total: ranked.length,
    relaxations,
    suggestions: relaxations.length ? relaxations : RELAXATION_STEPS
      .filter((s) => (s.key === 'status' ? finalCondition.status !== 'any' : Array.isArray(finalCondition[s.key]) ? finalCondition[s.key].length > 0 : finalCondition[s.key] === true))
      .map((s) => s.label(finalCondition)),
    cards: ranked.slice(0, cap).map(buildCard),
  };
}

export function similarBooks(db, bookId, snapshot, limit = 5) {
  const books = loadBooks(db, snapshot);
  const metricsMap = loadMetricsByBook(db, snapshot);
  const target = books.find((b) => b.book_id === bookId);
  if (!target) return [];
  const targetTags = new Set(target.tags ?? []);
  const targetWords = new Set([...normalize(target.intro)].filter((c) => /[\u4e00-\u9fff]/.test(c)));
  const scored = books.filter((b) => b.book_id !== bookId).map((b) => {
    const shared = (b.tags ?? []).filter((t) => targetTags.has(t));
    const introWords = new Set([...normalize(b.intro)].filter((c) => /[\u4e00-\u9fff]/.test(c)));
    const overlap = [...introWords].filter((c) => targetWords.has(c)).length;
    const introSimilar = targetWords.size ? overlap / Math.sqrt(targetWords.size * Math.max(1, introWords.size)) : 0;
    const tier = shared.length ? 2 : introSimilar > 0.05 ? 1 : 0;
    const reason = shared.length
      ? `共享标签 ${shared.join('、')}`
      : introSimilar > 0.05 ? '简介用词相近' : '同大类';
    return { b, tier, reason, shared: shared.length, introSimilar };
  }).filter((s) => s.b.category === target.category || s.tier > 0);
  scored.sort((a, b) => b.tier - a.tier || b.shared - a.shared || b.introSimilar - a.introSimilar || siteHeat(b.b) - siteHeat(a.b));
  return scored.slice(0, limit).map((s) => buildCard({
    ...s.b,
    _metrics: metricsMap.get(s.b.book_id) ?? [],
    _hit_reasons: [s.reason],
    _tier: s.tier,
    _snapshot_date: snapshot,
  }));
}

export function disambiguateByName(db, title, author, snapshot) {
  const books = loadBooks(db, snapshot);
  const q = normalize(title);
  let candidates = books.filter((b) => normalize(b.title) === q);
  if (candidates.length > 1 && author) {
    const exact = candidates.filter((b) => normalize(b.author) === normalize(author));
    if (exact.length) return { candidates, matched: exact[0], confidence: 0.95, ambiguous: true };
  }
  if (candidates.length === 1) return { candidates, matched: candidates[0], confidence: 0.9, ambiguous: false };
  return { candidates, matched: null, confidence: 0, ambiguous: candidates.length > 1 };
}
