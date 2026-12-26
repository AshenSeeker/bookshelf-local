// goread.cc 适配器（WordPress / Zibll）。
// 8 个大类；?orderby=views 排序有效但无绝对值数字，只能取整页位次作为站内热度代理。
// 详情页只取 .novel-intro，跳过 .novel-preview（整章正文，规格禁止存正文）。
import {
  cleanText, stripTags, parseNum, extractLinks, extractMeta,
  normalizeTags, makeBookId, assertStructure,
} from './utils.js';
import { normalizeCategory } from '../dictionary.js';

export const site = 'goread.cc';
export const base = 'https://goread.cc'; // www.goread.cc 返回 526，必须用裸域

export function categoryUrls(html) {
  const links = extractLinks(html, { base });
  const cats = new Map();
  for (const l of links) {
    // 分类链接形如 https://goread.cc/xuanhuankehuan（title="查看更多分类文章"）
    if (!/查看更多分类文章/.test(l.html)) continue;
    const name = normalizeCategory(l.text) || cleanText(l.text);
    if (name && !cats.has(name)) cats.set(name, l.href);
  }
  return cats;
}

export function parseList(html, { category = '', orderby = 'views' } = {}) {
  assertStructure(html, '/archives/', 'goread.cc 列表页');
  const seen = new Set();
  const links = extractLinks(html, { base, test: (u) => /goread\.cc\/archives\/\d+/.test(u) });
  const out = [];
  let pos = 0;
  for (const l of links) {
    const id = l.href.match(/\/archives\/(\d+)/)?.[1];
    if (!id || seen.has(id) || l.text.length < 1) continue;
    seen.add(id);
    pos++;
    out.push({
      source_id: id,
      title: l.text,
      source_url: l.href,
      category,
      // views 位次代理：不显示为绝对浏览量，只用于站内热度排序
      views: orderby === 'views' ? 100000 - pos : 0,
      _rank_position: pos,
    });
  }
  return out;
}

function kvValue(text, keys) {
  for (const k of keys) {
    const re = new RegExp(`${k}\\s*[：:]\\s*([^\\s<]+)`);
    const m = text.match(re);
    if (m) return cleanText(m[1]);
  }
  return '';
}

export function parseDetail(html, { sourceUrl, sourceId }) {
  assertStructure(html, '<title', 'goread.cc 详情页');
  // 页面有两个 h1：.article-title 带 <a>，正文 .novel-header 里是纯文本书名行。
  const header = html.match(/<div[^>]+class="[^"]*novel-header[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  // normalize 会剥掉书名号与括号，书名行直接去标签、压空白，保留标点供正则匹配
  const headerLine = stripTags(header || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '').replace(/\s+/g, ' ').trim();
  // 形如：《异界法师也要参加进化游戏》连载（1-82章） 作者：切开的柠檬
  const hm = headerLine.match(/[《<]?([^》>]+)[》>]?\s*(连载|全本|完结|已完结)?\s*[（(]?\s*\d+\s*-\s*\d+\s*章\s*[）)]?\s*作者[：:]\s*(.+)/);
  const title = cleanText(hm?.[1] || extractMeta(html, 'og:title') || '');
  const author = cleanText(hm?.[3] || '') || kvValue(stripTags(html), ['作者', '作者名']);
  const statusRaw = hm?.[2] || '';
  const body = cleanText(stripTags(html));
  const wordsRaw = kvValue(body, ['字数', '总字数']);

  // 只取 .novel-intro，跳过 .novel-preview（整章正文，规格禁止存正文）
  const introBlock = html.match(/<div[^>]+class="[^"]*novel-intro[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const intro = cleanText(stripTags(introBlock.replace(/<h2[^>]*>[\s\S]*?<\/h2>/i, '')));

  // 分类与标签集中在 .article-tags，另有 <meta name="keywords"> 兜底
  const tagBlock = html.match(/<div[^>]+class="[^"]*article-tags[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const tagLinks = extractLinks(tagBlock, { base, test: (u) => /goread\.cc\/archives\/tag\//.test(u) })
    .map((l) => cleanText(l.text).replace(/^#\s*/, ''));
  const categoryLink = extractLinks(tagBlock, { base })
    .find((l) => /查看更多分类文章/.test(l.html));
  const keywords = (extractMeta(html, 'keywords') || '').split(/[,，]/).map(cleanText).filter(Boolean);
  const categoryRaw = cleanText(categoryLink?.text || keywords.find((k) => k.includes('·')) || '') || kvValue(body, ['分类', '图书分类']);
  const rawTags = [...tagLinks, ...keywords.filter((k) => k !== categoryRaw && !k.includes('·'))];
  if (statusRaw) rawTags.push(statusRaw);
  const { tags, status, versionMarkers } = normalizeTags(rawTags);

  if (!title) throw new Error(`goread.cc 详情页 ${sourceUrl} 取不到书名，已停下`);
  if (introBlock && !intro) throw new Error(`goread.cc 详情页 ${sourceUrl} 简介结构异常，已停下`);

  const viewsText = body.match(/(\d+(?:\.\d+)?\s*(?:万|亿)?)\s*(?:次)?浏览|浏览\s*(\d+(?:\.\d+)?\s*(?:万|亿)?)/)?.[1] ?? '';
  const likesText = body.match(/(\d+(?:\.\d+)?\s*(?:万|亿)?)\s*(?:赞|喜欢)|(?:赞|喜欢)\s*(\d+(?:\.\d+)?\s*(?:万|亿)?)/)?.[1] ?? '';
  const commentsText = body.match(/(\d+(?:\.\d+)?\s*(?:万|亿)?)\s*评论|评论\s*(\d+(?:\.\d+)?\s*(?:万|亿)?)/)?.[1] ?? '';

  return {
    book_id: makeBookId(site, sourceId),
    title,
    aliases: [],
    author,
    category: normalizeCategory(categoryRaw) || categoryRaw || '',
    tags,
    status: status !== 'unknown' ? status : (statusRaw === '连载' ? 'ongoing' : statusRaw ? 'completed' : 'unknown'),
    intro: [...intro].slice(0, 1000).join(''),
    word_count: parseNum(wordsRaw) ?? 0,
    source_site: site,
    source_url: sourceUrl,
    source_id: sourceId,
    views: parseNum(viewsText) ?? 0,
    likes: parseNum(likesText) ?? 0,
    comments: parseNum(commentsText) ?? 0,
    _version_markers: versionMarkers,
    metrics: [],
  };
}

export function listUrls({ categories = [] } = {}) {
  const cats = categories.length ? categories : [''];
  return cats.map((c) => ({
    url: c ? `${base}/${encodeURIComponent(c)}/?orderby=views` : `${base}/?orderby=views`,
    category: c,
    orderby: 'views',
  }));
}
