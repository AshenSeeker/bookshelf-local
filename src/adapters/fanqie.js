// 番茄小说适配器。
// 榜单页有「在读人数」与榜名；详情页有状态/标签/字数/章数。
// 榜单页与书库页部分汉字被自定义字体映射到私用区，检测到乱码就停下并明示，不写脏数据。
import {
  cleanText, stripTags, parseNum, extractLinks, extractMeta,
  normalizeTags, makeBookId, assertStructure, detectObfuscation, formatNumFromText,
} from './utils.js';
import { normalizeCategory } from '../dictionary.js';

export const site = '番茄';
export const base = 'https://fanqienovel.com';

export const RANK_URLS = [
  { url: `${base}/rank`, rankName: '番茄榜单' },
];

export function parseList(html, { category = '' } = {}) {
  assertStructure(html, '/page/', '番茄列表页');
  const obf = detectObfuscation(html);
  if (obf.obfuscated) {
    throw new Error(`番茄列表页检测到自定义字体混淆（私用区字符 ${obf.suspicious} 个），已停下；请改用结构化接口或提供字体映射表，未写入乱码数据`);
  }
  const out = [];
  const seen = new Set();
  const links = extractLinks(html, { base, test: (u) => /fanqienovel\.com\/page\/\d+/.test(u) });
  let pos = 0;
  for (const l of links) {
    const id = l.href.match(/fanqienovel\.com\/page\/(\d+)/)?.[1];
    if (!id || seen.has(id) || !l.text) continue;
    seen.add(id);
    pos++;
    out.push({ source_id: id, title: l.text, source_url: l.href, category, views: 100000 - pos });
  }
  return out;
}

export function parseDetail(html, { sourceUrl, sourceId, fetchedDate }) {
  assertStructure(html, '<title', '番茄详情页');
  const obf = detectObfuscation(html);
  if (obf.obfuscated) {
    throw new Error(`番茄详情页 ${sourceUrl} 检测到字体混淆（私用区字符 ${obf.suspicious} 个），已停下，未写入乱码数据`);
  }
  const body = cleanText(stripTags(html));
  const title = cleanText(extractMeta(html, 'og:title') || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const author = cleanText(body.match(/作者[：:]\s*([^\s<]+)/)?.[1] || '');
  const categoryRaw = cleanText(body.match(/(?:分类|类别)[：:]\s*([^\s<]+)/)?.[1] || '');
  const statusRaw = cleanText(body.match(/(?:状态|连载状态)[：:]\s*([^\s<]+)/)?.[1] || '');
  const wordsRaw = formatNumFromText(body.match(/(?:字数|总字数)[：:]\s*([^\s<]+)/)?.[1] || '');
  const intro = cleanText(extractMeta(html, 'description') || extractMeta(html, 'og:description') ||
    html.match(/<div[^>]+class="[^"]*(?:intro|description|abstract)[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '');

  // 番茄详情页标签常为一行空格分隔短词，例如「悬疑 脑洞 推理 无限流 求生 末日求生」
  const tagSection = body.match(/(?:标签|作品标签)[：:]?\s*([^。；;]{2,80})/)?.[1] || '';
  const rawTags = tagSection ? tagSection.split(/[\s、,，/]+/).filter(Boolean) : [];
  if (statusRaw) rawTags.push(statusRaw);
  const { tags, status } = normalizeTags(rawTags);

  if (!title) throw new Error(`番茄详情页 ${sourceUrl} 取不到书名，已停下`);

  const metrics = [];
  const readerMatch = body.match(/在读[：:]?\s*(\d+(?:\.\d+)?\s*(?:万|亿)?)/);
  if (readerMatch) {
    metrics.push({
      book_id: makeBookId(site, sourceId), platform: site, metric_type: 'readers',
      raw_value: parseNum(readerMatch[1]), raw_text: formatNumFromText(readerMatch[1]),
      metric_url: sourceUrl, fetched_date: fetchedDate, match_confidence: 1,
    });
  }
  // 番茄评分有门槛：有效评分人数不足时不展示，缺位即「暂无评分」，不补假分。
  const scoreMatch = body.match(/(?:评分|番茄评分)[：:]?\s*(\d+(?:\.\d+)?)\s*分?/);
  if (scoreMatch) {
    metrics.push({
      book_id: makeBookId(site, sourceId), platform: site, metric_type: 'score',
      raw_value: Number(scoreMatch[1]), raw_text: scoreMatch[1], full_score: 10,
      metric_url: sourceUrl, fetched_date: fetchedDate, match_confidence: 1,
    });
  }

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

export function parseRankPage(html, { rankName = '番茄榜单', fetchedDate } = {}) {
  assertStructure(html, '<title', '番茄榜单页');
  const obf = detectObfuscation(html);
  if (obf.obfuscated) {
    throw new Error(`番茄榜单页检测到自定义字体混淆（私用区字符 ${obf.suspicious} 个），已停下；请提供字体映射或改用结构化接口，未写入乱码数据`);
  }
  const out = [];
  const seen = new Set();
  const links = extractLinks(html, { base, test: (u) => /fanqienovel\.com\/page\/\d+/.test(u) });
  for (const l of links) {
    const id = l.href.match(/fanqienovel\.com\/page\/(\d+)/)?.[1];
    if (!id || seen.has(id) || !l.text) continue;
    seen.add(id);
    const context = cleanText(stripTags(l.html));
    const rank = out.length + 1;
    const readers = context.match(/在读[：:]?\s*(\d+(?:\.\d+)?\s*(?:万|亿)?)/);
    const bookId = makeBookId(site, id);
    out.push({
      book_id: bookId, source_id: id, title: l.text, source_url: l.href, rank,
      metrics: [
        rank ? {
          book_id: bookId, platform: site, metric_type: 'rank',
          raw_value: rank, raw_text: String(rank), rank_name: rankName,
          metric_url: l.href, fetched_date: fetchedDate, match_confidence: 1,
        } : null,
        readers ? {
          book_id: bookId, platform: site, metric_type: 'readers',
          raw_value: parseNum(readers[1]), raw_text: formatNumFromText(readers[1]),
          metric_url: l.href, fetched_date: fetchedDate, match_confidence: 1,
        } : null,
      ].filter(Boolean),
    });
  }
  return out;
}
