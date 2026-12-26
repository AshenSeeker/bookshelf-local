// 起点中文网适配器。
// 14 个一级大类；月票 / 推荐票 / 榜位 / 字数 / 标签为可抓的外部指标与元数据。
import {
  cleanText, stripTags, parseNum, extractLinks, extractMeta,
  normalizeTags, makeBookId, assertStructure, formatNumFromText,
} from './utils.js';
import { normalizeCategory, normalize } from '../dictionary.js';

export const site = '起点';
export const base = 'https://www.qidian.com';

export const CATEGORIES = [
  '玄幻', '奇幻', '武侠', '仙侠', '都市', '现实', '军事', '历史',
  '游戏', '体育', '科幻', '悬疑', '灵异', '轻小说',
];

export function discoverTags(html) {
  const links = extractLinks(html, { base, test: (u) => /qidian\.com\/(?:book\/)?tag\//.test(u) });
  return [...new Set(links.map((l) => cleanText(l.text)).filter(Boolean))];
}

export function parseList(html, { category = '' } = {}) {
  assertStructure(html, 'book', '起点列表页');
  const out = [];
  const seen = new Set();
  const links = extractLinks(html, { base, test: (u) => /qidian\.com\/book\/\d+/.test(u) });
  let pos = 0;
  for (const l of links) {
    const id = l.href.match(/qidian\.com\/book\/(\d+)/)?.[1];
    if (!id || seen.has(id) || l.text.length < 1) continue;
    seen.add(id);
    pos++;
    out.push({ source_id: id, title: l.text, source_url: l.href, category, views: 100000 - pos });
  }
  return out;
}

function parseEmbeddedJson(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

function findBookObject(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 8) return null;
  if (obj.bookName && (obj.authorName || obj.bookId)) return obj;
  for (const v of Object.values(obj)) {
    const hit = findBookObject(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

export function parseDetail(html, { sourceUrl, sourceId, fetchedDate }) {
  assertStructure(html, '<title', '起点详情页');
  const body = cleanText(stripTags(html));
  const embedded = findBookObject(parseEmbeddedJson(html));
  const title = cleanText(embedded?.bookName || extractMeta(html, 'og:title') ||
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const author = cleanText(embedded?.authorName || body.match(/作者[：:]\s*([^\s<]+)/)?.[1] || '');
  const categoryRaw = cleanText(body.match(/类别[：:]\s*([^\s<]+)/)?.[1] || '');
  const statusRaw = cleanText(body.match(/(?:状态|写作进程)[：:]\s*([^\s<]+)/)?.[1] || '');
  const wordsRaw = formatNumFromText(body.match(/(?:字数|总字数)[：:]\s*([^\s<]+)/)?.[1] || '');
  const intro = cleanText(extractMeta(html, 'description') || extractMeta(html, 'og:description') ||
    html.match(/<div[^>]+class="[^"]*(?:intro|book-intro|description)[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '');

  const tagLinks = extractLinks(html, { base, test: (u) => /qidian\.com\/(?:book\/)?tag\//.test(u) });
  const rawTags = tagLinks.map((l) => l.text).filter(Boolean);
  const csvTags = body.match(/标签[：:]\s*([^\s]+)/)?.[1];
  if (csvTags) rawTags.push(...csvTags.split(/[,，、\s]+/));
  if (statusRaw) rawTags.push(statusRaw);
  const { tags, status } = normalizeTags(rawTags);

  if (!title) throw new Error(`起点详情页 ${sourceUrl} 取不到书名，已停下`);

  const metrics = [];
  const push = (metric_type, raw_value, raw_text, extra = {}) => {
    if (raw_value == null) return;
    metrics.push({
      book_id: makeBookId(site, sourceId),
      platform: site,
      metric_type,
      raw_value,
      raw_text: raw_text || String(raw_value),
      metric_url: sourceUrl,
      fetched_date: fetchedDate,
      match_confidence: 1,
      ...extra,
    });
  };
  const monthMatch = body.match(/(?:本月票|月票)[：:]?\s*(\d+(?:\.\d+)?\s*(?:万|亿)?)/);
  const monthNum = monthMatch ? parseNum(monthMatch[1]) : null;
  const monthRankMatch = body.match(/(?:月票排名|排名)[：:]?\s*第?\s*(\d+)/);
  if (monthNum != null) push('monthly_tickets', monthNum, formatNumFromText(monthMatch[1]));
  if (monthRankMatch) push('rank', Number(monthRankMatch[1]), monthRankMatch[1], { rank_name: '男生月票榜' });
  const recMatch = body.match(/(?:总推荐|推荐票)[：:]?\s*(\d+(?:\.\d+)?\s*(?:万|亿)?)/);
  if (recMatch) push('recommend_tickets', parseNum(recMatch[1]), formatNumFromText(recMatch[1]));
  const scoreMatch = body.match(/(?:评分|书友评分)[：:]?\s*(\d+(?:\.\d+)?)\s*分?/);
  const raterMatch = body.match(/(\d+(?:\.\d+)?\s*(?:万|亿)?)\s*人(?:评分|点评|评价)/);
  if (scoreMatch) push('score', Number(scoreMatch[1]), scoreMatch[1], {
    full_score: 10, rater_count: raterMatch ? parseNum(raterMatch[1]) : null,
  });

  return {
    book_id: makeBookId(site, sourceId),
    title,
    aliases: [],
    author,
    category: normalizeCategory(categoryRaw) || categoryRaw || '',
    tags,
    status,
    intro: [...intro].slice(0, 1000).join(''),
    word_count: parseNum(wordsRaw) ?? 0,
    source_site: site,
    source_url: sourceUrl,
    source_id: sourceId,
    views: 0, likes: 0, comments: 0,
    metrics,
  };
}

export function parseRankPage(html, { rankName, fetchedDate }) {
  assertStructure(html, '<title', '起点榜单页');
  const out = [];
  const links = extractLinks(html, { base, test: (u) => /qidian\.com\/book\/\d+/.test(u) });
  const seen = new Set();
  for (const l of links) {
    const id = l.href.match(/qidian\.com\/book\/(\d+)/)?.[1];
    if (!id || seen.has(id) || !l.text) continue;
    seen.add(id);
    const rowText = cleanText(stripTags(l.html.replace(/<\/a>/i, '</a> | ')));
    const rank = Number(rowText.match(/(?:^|\|\s*)(\d+)\s*[|]/)?.[1] ?? (out.length + 1));
    out.push({
      book_id: makeBookId(site, id),
      source_id: id,
      title: l.text,
      source_url: l.href,
      rank,
      metrics: [{
        book_id: makeBookId(site, id), platform: site, metric_type: 'rank',
        raw_value: rank, raw_text: String(rank), rank_name: rankName,
        metric_url: l.href, fetched_date: fetchedDate, match_confidence: 1,
      }],
    });
  }
  return out;
}
