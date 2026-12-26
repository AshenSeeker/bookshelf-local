// 外部指标：按原样展示、不换算；唯一固定顺序由用户定。
import { METRIC_ORDER, METRIC_LABELS } from './db.js';

export const NO_METRIC = '暂无评分';
export const METRIC_PRIORITY = Object.fromEntries(METRIC_ORDER.map((t, i) => [t, i]));

export function metricPriority(type) {
  return METRIC_PRIORITY[type] ?? 999;
}

export function sortMetrics(metrics) {
  return [...metrics].sort((a, b) => {
    const p = metricPriority(a.metric_type) - metricPriority(b.metric_type);
    if (p !== 0) return p;
    const d = String(a.platform).localeCompare(String(b.platform), 'zh-Hans-CN');
    if (d !== 0) return d;
    return String(a.metric_id).localeCompare(String(b.metric_id));
  });
}

export function rawText(m) {
  if (m.raw_text != null && String(m.raw_text).trim() !== '') return String(m.raw_text).trim();
  if (m.raw_value == null) return '';
  return String(m.raw_value);
}

// 按指标类型原样格式化：分数写「起点 8.7 · 12.3 万人」，月票写「起点 月票 26368」，
// 在读人数写「番茄 在读 31.1万」，榜单写「起点 男生月票榜 No.11」并带榜名与抓取日期。
export function formatMetric(m, { withDate = false } = {}) {
  const p = m.platform || '未知平台';
  const v = rawText(m);
  const label = METRIC_LABELS[m.metric_type] || m.metric_type;
  let out;
  switch (m.metric_type) {
    case 'score': {
      const people = m.rater_count == null ? '' : ` · ${formatPeople(m.rater_count)}`;
      out = `${p} ${v}${m.full_score ? ` / ${m.full_score}` : ''}${people}`;
      break;
    }
    case 'rank':
      out = `${p} ${m.rank_name || '榜单'} No.${v}`;
      break;
    case 'monthly_tickets':
    case 'recommend_tickets':
    case 'favorites':
    case 'fans':
    case 'readers':
      out = `${p} ${label} ${v}`;
      break;
    default:
      out = `${p} ${label} ${v}`;
  }
  if (withDate && m.fetched_date) out += `（${m.fetched_date}）`;
  return out;
}

export function formatPeople(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '';
  if (num >= 10000) return `${(num / 10000).toFixed(1).replace(/\.0$/, '')} 万人`;
  return `${num} 人`;
}

// 结果卡第 7 项：首选平台，按固定顺序取最多 2 项；全缺写灰字「暂无评分」。
export function pickDisplayMetrics(metrics = []) {
  if (!metrics.length) return { texts: [NO_METRIC], metrics: [], platform: '' };
  const sorted = sortMetrics(metrics);
  const byPlatform = new Map();
  for (const m of sorted) {
    if (!byPlatform.has(m.platform)) byPlatform.set(m.platform, []);
    byPlatform.get(m.platform).push(m);
  }
  // 首选平台：最高优先级指标所在平台；同优先级时起点优先，再按平台名排序。
  const platforms = [...byPlatform.keys()].sort((a, b) => {
    const pa = metricPriority(byPlatform.get(a)[0].metric_type);
    const pb = metricPriority(byPlatform.get(b)[0].metric_type);
    if (pa !== pb) return pa - pb;
    if (a === '起点') return -1;
    if (b === '起点') return 1;
    return String(a).localeCompare(String(b), 'zh-Hans-CN');
  });
  const platform = platforms[0];
  const chosen = byPlatform.get(platform).slice(0, 2);
  return { texts: chosen.map((m) => formatMetric(m)), metrics: chosen, platform };
}

// 威尔逊下限：只对评分类指标生效，人数少的高分压一下。
export function wilsonLowerBound(score, count, fullScore = 10, z = 1.96) {
  const n = Number(count);
  const s = Number(score);
  const f = Number(fullScore) || 10;
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(s)) return 0;
  const p = Math.max(0, Math.min(1, s / f));
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return Math.max(0, (centre - margin) / denom) * f;
}

// 指标数值（仅用于同层排序；不跨平台换算）。
export function metricValue(m) {
  if (m.metric_type === 'rank') {
    const v = Number(m.raw_value);
    return Number.isFinite(v) && v > 0 ? 1000000 - v : 0;
  }
  if (m.metric_type === 'score') {
    return wilsonLowerBound(m.raw_value, m.rater_count, m.full_score || 10);
  }
  const v = Number(m.raw_value);
  return Number.isFinite(v) ? v : 0;
}

export function hasAnyExternalMetric(metrics = []) {
  return metrics.length > 0;
}

// 层内信号档：起点指标 > 站内热度 > 其他外部指标。
// sort 只切换先看哪一档，不改变分层。
export function signalGroup(metrics, sort) {
  const hasQidian = metrics.some((m) => m.platform === '起点');
  const hasOther = metrics.some((m) => m.platform !== '起点');
  const qidian = hasQidian ? 'qidian' : null;
  const other = hasOther ? 'external' : null;
  const site = 'site'; // 站内热度始终存在（可能为 0）
  if (sort === 'title') return { order: ['site'], present: new Set([site]) };
  if (sort === 'site_heat') return { order: [site, qidian, other].filter(Boolean), present: new Set([site, qidian, other].filter(Boolean)) };
  if (sort === 'external_rating') return { order: [qidian, other, site].filter(Boolean), present: new Set([qidian, other, site].filter(Boolean)) };
  // relevance / qidian
  return { order: [qidian, site, other].filter(Boolean), present: new Set([qidian, site, other].filter(Boolean)) };
}

export function pickSignal(metrics, sort) {
  const { order } = signalGroup(metrics, sort);
  for (const group of order) {
    if (group === 'site') return { group: 'site', metric: null, value: null };
    const candidates = metrics.filter((m) =>
      group === 'qidian' ? m.platform === '起点' : m.platform !== '起点');
    if (!candidates.length) continue;
    const best = sortMetrics(candidates)[0];
    return { group, metric: best, value: metricValue(best) };
  }
  return { group: 'none', metric: null, value: null };
}
