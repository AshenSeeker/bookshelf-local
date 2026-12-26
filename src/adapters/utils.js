// 通用 HTML 轻量解析与清洗（零依赖）。不带 DOM 库，按结构抽取；结构不匹配就报错停下。
import { lookupTag, normalizeCategory, normalize, VERSION_MARKERS, STATUS_WORDS } from '../dictionary.js';

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', hellip: '…',
};

export function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
}

export function stripTags(html) {
  return decodeEntities(String(html ?? '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' '));
}

export function cleanText(text) {
  return normalize(decodeEntities(text)).replace(/\s+/g, ' ').trim();
}

export function parseNum(text) {
  const s = String(text ?? '').replace(/,/g, '').trim();
  if (!s) return null;
  const m = s.match(/(\d+(?:\.\d+)?)\s*(亿|万|w|W|千|k|K)?/);
  if (!m) return null;
  const scale = { 亿: 1e8, 万: 1e4, w: 1e4, W: 1e4, 千: 1e3, k: 1e3, K: 1e3 }[m[2]] ?? 1;
  return Math.round(Number(m[1]) * scale);
}

export function formatNumFromText(text) {
  const m = String(text ?? '').match(/(\d+(?:\.\d+)?\s*(?:亿|万|w|W|千|k|K)?)/);
  return m ? m[1].trim() : '';
}

// 检测自定义字体把汉字映射到私用区造成的乱码（番茄榜单页/书库页有此现象）。
export function detectObfuscation(text) {
  const suspicious = [...String(text ?? '')].filter((ch) => {
    const cp = ch.codePointAt(0);
    return (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0x10ffff);
  }).length;
  const cjk = [...String(text ?? '')].filter((ch) => /[\u3400-\u9fff]/.test(ch)).length;
  return { suspicious, cjk, obfuscated: suspicious > 0 && suspicious / Math.max(1, suspicious + cjk) > 0.02 };
}

export function extractLinks(html, pattern) {
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1];
    const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const abs = new URL(href, pattern.base).href;
    if (pattern.test && !pattern.test(abs)) continue;
    out.push({ href: abs, text: cleanText(stripTags(m[2])), html: m[0] });
  }
  return out;
}

export function extractMeta(html, name) {
  const re = new RegExp(`<meta\\b[^>]*(?:name|property)\\s*=\\s*["']${name}["'][^>]*content\\s*=\\s*["']([^"']+)["']`, 'i');
  return cleanText(html.match(re)?.[1] ?? '');
}

// 标签归一化：状态词不混进题材标签；「精校/校对」是版本标记，既不入状态也不入题材。
export function normalizeTags(rawTags) {
  const tags = [];
  const versionMarkers = [];
  let status = 'unknown';
  for (const raw of rawTags ?? []) {
    const t = cleanText(raw);
    if (!t) continue;
    if (VERSION_MARKERS.some((vm) => t.includes(vm))) { versionMarkers.push(t); continue; }
    let isStatus = false;
    for (const [st, words] of Object.entries(STATUS_WORDS)) {
      if (words.some((w) => t === w || t.includes(w))) { status = st; isStatus = true; break; }
    }
    if (isStatus) continue;
    const id = lookupTag(t);
    if (id && !tags.includes(id)) tags.push(id);
    // 不在词典里的原始标签也保留，供浏览页按归一化词使用；但需小写去空格
    else if (!id && !tags.includes(t)) tags.push(t);
  }
  return { tags, status, versionMarkers };
}

export function makeBookId(site, sourceId) {
  return `${site}:${sourceId}`;
}

export function assertStructure(html, marker, label) {
  if (!html || html.length < 200) throw new Error(`${label} 返回内容过短，疑似抓取失败，已停下`);
  if (marker && !html.includes(marker)) {
    throw new Error(`${label} 页面结构不匹配（缺少「${marker}」），已停下，未写入错误数据`);
  }
}
