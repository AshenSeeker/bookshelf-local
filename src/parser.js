// 内置解析器（纯规则 + 词典，离线）与条件对象校验。
// UI 内置解析器与 MCP 工具共用同一份条件对象，这是两条解析路唯一的契约。
import {
  SEPARATOR_RE, NEGATION_WORDS, STATUS_WORDS, VERSION_MARKERS,
  WORD_RANGE_WORDS, VAGUE_LENGTH_WORDS, TAG_WORDS_SORTED, WORD_TO_TAG,
  normalize, lookupTag, normalizeCategory, isValidTagId,
} from './dictionary.js';

export const CONDITION_FIELDS = [
  'query', 'categories', 'tags_include', 'tags_exclude', 'status',
  'word_range', 'require_rating', 'sort', 'limit',
];
const SORTS = new Set(['relevance', 'qidian', 'site_heat', 'external_rating', 'title']);
const STATUSES = new Set(['any', 'completed', 'ongoing']);

export function defaultCondition() {
  return {
    query: '',
    categories: [],
    tags_include: [],
    tags_exclude: [],
    status: 'any',
    word_range: [],
    require_rating: false,
    sort: 'relevance',
    limit: 20,
  };
}

// 校验并归一化条件对象；未知标签明确提示已忽略，不静默丢掉。
export function validateCondition(raw = {}) {
  const condition = defaultCondition();
  const ignored = [];
  const warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { condition, ignored, warnings: ['条件对象不是对象，已用默认条件'] };
  }
  for (const key of Object.keys(raw)) {
    if (!CONDITION_FIELDS.includes(key)) warnings.push(`未知字段 ${key} 已忽略`);
  }
  if (typeof raw.query === 'string') condition.query = normalize(raw.query);

  const cleanList = (value, field, validator) => {
    if (!Array.isArray(value)) {
      if (value != null) warnings.push(`${field} 不是数组，已忽略`);
      return [];
    }
    const out = [];
    for (const item of value) {
      const v = validator(item);
      if (v === null) ignored.push(`${field}:${String(item)}`);
      else if (!out.includes(v)) out.push(v);
    }
    return out;
  };
  condition.categories = cleanList(raw.categories, 'categories', (x) => {
    const c = normalizeCategory(x);
    return c || null;
  });
  condition.tags_include = cleanList(raw.tags_include, 'tags_include', (x) => {
    const t = typeof x === 'string' ? (isValidTagId(x) ? x : lookupTag(x)) : null;
    return t || null;
  });
  condition.tags_exclude = cleanList(raw.tags_exclude, 'tags_exclude', (x) => {
    const t = typeof x === 'string' ? (isValidTagId(x) ? x : lookupTag(x)) : null;
    return t || null;
  });
  // 同一标签不能既包含又排除：以排除为准（硬过滤优先）
  condition.tags_include = condition.tags_include.filter((t) => !condition.tags_exclude.includes(t));

  condition.status = STATUSES.has(raw.status) ? raw.status : 'any';
  if (raw.word_range !== undefined) {
    if (Array.isArray(raw.word_range) && raw.word_range.length === 2) {
      const a = Number(raw.word_range[0]);
      const b = Number(raw.word_range[1]);
      if (Number.isFinite(a) && Number.isFinite(b) && b >= a && a >= 0) {
        condition.word_range = [Math.round(a), Math.round(b)];
      } else if (Number.isFinite(a) && (raw.word_range[1] === null || raw.word_range[1] === undefined || raw.word_range[1] === '')) {
        condition.word_range = [Math.round(a), null];
      } else {
        warnings.push('word_range 不合法，已忽略');
      }
    } else if (raw.word_range != null && raw.word_range.length !== 0) {
      warnings.push('word_range 需要两个数，已忽略');
    }
  }
  condition.require_rating = raw.require_rating === true;
  condition.sort = SORTS.has(raw.sort) ? raw.sort : 'relevance';
  condition.limit = Number.isInteger(raw.limit) ? Math.max(1, Math.min(100, raw.limit)) : 20;

  if (ignored.length) warnings.push(`库里没这个标签，已忽略：${ignored.join('、')}`);
  return { condition, ignored, warnings };
}

function matchLongestTag(text) {
  for (const word of TAG_WORDS_SORTED) {
    if (!word) continue;
    const idx = text.indexOf(word);
    if (idx !== -1) return { id: WORD_TO_TAG.get(word), word, idx };
  }
  return null;
}

function matchStatus(text) {
  for (const [status, words] of Object.entries(STATUS_WORDS)) {
    for (const w of words) {
      const idx = text.indexOf(w);
      if (idx !== -1) return { status, word: w, idx };
    }
  }
  return null;
}

function matchWordRange(text) {
  for (const rule of WORD_RANGE_WORDS) {
    const m = text.match(rule.re);
    if (m) return rule.parse ? rule.parse(m) : rule.range;
  }
  return null;
}

function matchNegation(text) {
  let best = null;
  for (const w of NEGATION_WORDS) {
    const idx = text.indexOf(w);
    if (idx !== -1 && (!best || idx < best.idx)) best = { word: w, idx };
  }
  return best;
}

// 书名/作者直查集合由调用方从当前快照传入（title / aliases / author）。
export function parseNaturalLanguage(text, index = { titles: new Set(), authors: new Set() }, options = {}) {
  const raw = String(text ?? '');
  const norm = normalize(raw);
  const result = {
    condition: defaultCondition(),
    parseMethod: '内置解析',
    ignored: [],
    hints: [],
    unrecognized: [],
  };
  if (!norm) {
    result.hints.push('未解析出条件，按关键词召回');
    return result;
  }

  // 带书名号，或整串命中 title/aliases/author 索引时，直接写 query，不再往标签上拆。
  const bracketed = raw.match(/[《「『]([^》」』]+)[》」』]/);
  if (bracketed) {
    result.condition.query = normalize(bracketed[1]);
    return result;
  }
  if (index.titles?.has(norm) || index.authors?.has(norm)) {
    result.condition.query = norm;
    return result;
  }

  const segments = norm.split(SEPARATOR_RE).filter(Boolean);
  for (const seg of segments) {
    let rest = seg;
    let negated = false;
    const neg = matchNegation(rest);
    if (neg) {
      // 否定作用域到下一个分隔符为止（本段即作用域）
      negated = true;
      rest = rest.slice(0, neg.idx) + rest.slice(neg.idx + neg.word.length);
      if (NEGATION_WORDS.includes(neg.word) && neg.word === '无') {
        // 「无系统」这类词典词条先于否定词处理，仅当剩余为空才视为否定前缀
        const tagBefore = lookupTag(seg);
        if (tagBefore) {
          result.condition.tags_exclude.push(tagBefore);
          continue;
        }
      }
    }
    rest = rest.trim();
    if (!rest) continue;

    let matched = false;
    const st = matchStatus(rest);
    if (st) {
      result.condition.status = st.status;
      rest = rest.slice(0, st.idx) + rest.slice(st.idx + st.word.length);
      matched = true;
    }
    const wr = matchWordRange(rest);
    if (wr) {
      result.condition.word_range = [wr[0], wr[1] == null ? null : wr[1]];
      matched = true;
      rest = rest.replace(/^(百万字以上|一百万字以上|100万字以上|100w以上|短篇小说?|中篇小说?|长篇小说?|\d+(?:\.\d+)?\s*(?:万)?\s*字\s*(?:以内|以下|以上))/, '');
    }
    const cat = normalizeCategory(rest);
    if (cat) {
      result.condition.categories.push(cat);
      matched = true;
      rest = '';
    }
    // 长词优先扫描标签
    while (rest.trim()) {
      const hit = matchLongestTag(rest);
      if (!hit) break;
      if (negated) result.condition.tags_exclude.push(hit.id);
      else result.condition.tags_include.push(hit.id);
      rest = rest.slice(0, hit.idx) + rest.slice(hit.idx + hit.word.length);
      matched = true;
    }
    for (const vm of VERSION_MARKERS) {
      if (rest.includes(vm)) {
        rest = rest.replaceAll(vm, '');
        result.hints.push(`「${vm}」是版本标记，不映射为状态`);
      }
    }
    for (const vague of VAGUE_LENGTH_WORDS) {
      if (seg.includes(vague)) result.hints.push(`「${vague}」未解析为字数范围，请直接改条件胶囊`);
    }
    if (!matched && rest.trim()) result.unrecognized.push(rest.trim());
  }

  result.condition.tags_include = [...new Set(result.condition.tags_include)];
  result.condition.tags_exclude = [...new Set(result.condition.tags_exclude)];
  result.condition.categories = [...new Set(result.condition.categories)];
  result.condition.tags_include = result.condition.tags_include.filter((t) => !result.condition.tags_exclude.includes(t));

  const hasStructure = result.condition.categories.length || result.condition.tags_include.length ||
    result.condition.tags_exclude.length || result.condition.status !== 'any' ||
    result.condition.word_range.length || result.condition.require_rating;
  if (!hasStructure) {
    result.condition.query = norm;
    result.hints.push('未解析出条件，按关键词召回');
  } else if (result.unrecognized.length) {
    result.condition.query = result.unrecognized.join(' ');
    result.hints.push(`未识别的词按关键词召回：${result.unrecognized.join('、')}`);
  }
  if (options.modelDraft) {
    const validated = validateCondition(options.modelDraft);
    result.condition = validated.condition;
    result.parseMethod = '模型解析';
    result.ignored = validated.ignored;
    result.hints.push(...validated.warnings);
  }
  return result;
}

export function buildTitleIndex(books) {
  const titles = new Set();
  const authors = new Set();
  for (const b of books) {
    titles.add(normalize(b.title));
    for (const a of (b.aliases ?? [])) titles.add(normalize(a));
    if (b.author) authors.add(normalize(b.author));
  }
  return { titles, authors };
}
