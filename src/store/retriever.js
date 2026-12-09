/**
 * Zero-dependency multi-field lexical retriever & two-way similarity checker.
 *
 * Faithful JavaScript port of PowerAgent `pkg/skills/auto_retriever.go`:
 * - CJK character bigrams + ASCII word tokens + Chinese/English stopwords
 * - Smoothed corpus IDF weighting with length >= 4 boost (* 1.15)
 * - Exact trigger phrase boost (4.5) + multi-field term weights
 *   (triggers 3.5, name/tags 2.5, description 1.8, markdown headings 1.0)
 * - Query coverage factor (0.45 + 0.55 * coverage) when no exact trigger matches
 * - Gentle usage-feedback reranking (log1p(loadCount), recency 14d/90d)
 * - Deprecated score penalty (0.30)
 * - Write-time similarity check (weighted cosine + exact trigger overlap bonus)
 */

export const WEIGHT_TRIGGER_EXACT = 4.5;
export const WEIGHT_TRIGGER_TERM = 3.5;
export const WEIGHT_NAME_TAG = 2.5;
export const WEIGHT_DESCRIPTION = 1.8;
export const WEIGHT_HEADING = 1.0;

export const DEFAULT_PREFETCH_MIN_SCORE = 3.2;
export const DEFAULT_DEDUPE_THRESHOLD = 0.72;
export const DEPRECATED_SCORE_PENALTY = 0.30;
export const MAX_QUERY_TERMS = 32;

const SKILL_SEARCH_STOPWORDS = new Set([
  '的', '了', '吗', '呢', '吧', '啊',
  '是', '在', '和', '与', '就', '也',
  '都', '很', '这', '那', '个', '有',
  '我', '你', '他', '它', '们', '把',
  '被', '给', '对', '为', '什么', '怎么',
  '如何', '为什么', '是否', '可以', '需要',
  '没有', '不是', '这个', '那个', '一个',
  '帮我', '一下', '请问', '问题', '处理',
  'the', 'a', 'an', 'of', 'to', 'in',
  'on', 'for', 'and', 'or', 'is', 'are',
  'it', 'this', 'that', 'with', 'as', 'at',
  'by', 'from', 'be', 'can', 'how', 'help',
  'please', 'use', 'when',
]);

const SKIP_PREFETCH_PHRASES = new Set([
  '继续', '继续执行', '好的', '好', '可以', '确认', '执行吧', '谢谢',
  'continue', 'resume', 'ok', 'okay', 'yes', 'thanks', 'thank you',
]);

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u309f\u30a0-\u30ff]/;
const ASCII_WORD_CHAR_RE = /[a-z0-9]/;

export function runeLength(text) {
  return [...String(text ?? '')].length;
}

export function truncateRunes(text, maxRunes) {
  const chars = [...String(text ?? '')];
  if (chars.length <= maxRunes) return String(text ?? '');
  return chars.slice(0, maxRunes).join('');
}

export function roundScore(value) {
  return Math.round(value * 1000) / 1000;
}

/**
 * Skip short acknowledgements and trivial messages during automatic prefetch.
 */
export function shouldSkipAutoSkillPrefetch(msg) {
  const trimmed = String(msg ?? '').trim();
  if (runeLength(trimmed) < 6) return true;
  return SKIP_PREFETCH_PHRASES.has(trimmed.toLowerCase());
}

/**
 * Split text into deduplicated CJK bigrams and ASCII words.
 * Matches PowerAgent `tokenizeForSkillSearch`.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeForSkillSearch(text) {
  const lower = String(text ?? '').trim().toLowerCase();
  if (lower === '') return [];

  const seen = new Set();
  const out = [];
  const add = (token) => {
    const t = token.trim();
    if (t === '' || seen.has(t) || SKILL_SEARCH_STOPWORDS.has(t) || out.length >= MAX_QUERY_TERMS) {
      return;
    }
    if (runeLength(t) < 2) return;
    seen.add(t);
    out.push(t);
  };

  let ascii = '';
  const flushAscii = () => {
    if (ascii !== '') {
      add(ascii);
      ascii = '';
    }
  };
  let cjk = [];
  const flushCjk = () => {
    if (cjk.length === 0) return;
    if (cjk.length === 2) {
      add(cjk.join(''));
    } else if (cjk.length > 2) {
      for (let i = 0; i + 1 < cjk.length; i += 1) {
        add(cjk[i] + cjk[i + 1]);
      }
    }
    cjk = [];
  };

  for (const ch of lower) {
    if (CJK_CHAR_RE.test(ch)) {
      flushAscii();
      cjk.push(ch);
    } else if (ASCII_WORD_CHAR_RE.test(ch)) {
      flushCjk();
      ascii += ch;
    } else {
      flushAscii();
      flushCjk();
    }
  }
  flushAscii();
  flushCjk();
  return out;
}

export function usageFeedbackMultiplier(stats, nowMs = Date.now()) {
  const loadCount = Number(stats?.load_count ?? stats?.loadCount ?? 0) || 0;
  let boost = 1.0 + 0.12 * Math.min(Math.log1p(Math.max(0, loadCount)), 4.0);
  const lastUsedAt = stats?.last_used_at ?? stats?.lastUsedAt ?? '';
  if (typeof lastUsedAt === 'string' && lastUsedAt !== '') {
    const parsed = Date.parse(lastUsedAt);
    if (Number.isFinite(parsed)) {
      const days = (nowMs - parsed) / (1000 * 60 * 60 * 24);
      if (days <= 14) boost *= 1.05;
      else if (days >= 90) boost *= 0.95;
    }
  }
  return boost;
}

function effectiveStatus(doc) {
  return String(doc?.status ?? '').trim().toLowerCase() === 'deprecated' ? 'deprecated' : 'active';
}

function hasTag(tags, wantLower) {
  if (!Array.isArray(tags)) return false;
  return tags.some((t) => String(t ?? '').trim().toLowerCase() === wantLower);
}

function hitFromEntry(doc, score, matchedTriggers, matchedTerms) {
  const stats = doc.stats ?? {};
  return {
    name: doc.name,
    description: doc.description ?? '',
    triggers: Array.isArray(doc.triggers) ? [...doc.triggers] : [],
    tags: Array.isArray(doc.tags) ? [...doc.tags] : [],
    status: effectiveStatus(doc),
    ...(doc.superseded_by ? { superseded_by: doc.superseded_by } : {}),
    score,
    ...(matchedTriggers.length > 0 ? { matched_triggers: matchedTriggers } : {}),
    ...(matchedTerms.length > 0 ? { matched_terms: matchedTerms } : {}),
    load_count: Number(stats.load_count ?? 0) || 0,
    ...(stats.last_used_at ? { last_used_at: stats.last_used_at } : {}),
  };
}

function sortAutoSkillHits(hits) {
  hits.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.load_count !== b.load_count) return b.load_count - a.load_count;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Search indexed AutoSkillEntry documents.
 * @param {Array<object>} docs
 * @param {{text?: string, tag?: string, limit?: number, minScore?: number, includeDeprecated?: boolean, nowMs?: number}} query
 */
export function searchAutoSkills(docs, query = {}) {
  if (!Array.isArray(docs) || docs.length === 0) return [];

  const limit = Number.isFinite(query.limit) && query.limit > 0 ? Math.trunc(query.limit) : 8;
  const minScore = Number.isFinite(query.minScore) && query.minScore > 0 ? query.minScore : 0;
  const includeDeprecated = Boolean(query.includeDeprecated);
  const tagFilter = String(query.tag ?? '').trim().toLowerCase();
  const rawQuery = String(query.text ?? '').trim().toLowerCase();
  const nowMs = query.nowMs ?? Date.now();
  const terms = tokenizeForSkillSearch(rawQuery);

  const candidates = docs.filter((doc) => {
    if (!includeDeprecated && effectiveStatus(doc) === 'deprecated') return false;
    if (tagFilter !== '' && !hasTag(doc.tags, tagFilter)) return false;
    return true;
  });
  if (candidates.length === 0) return [];

  // Browse mode (empty query text, e.g. filtering by tag)
  if (terms.length === 0) {
    const hits = [];
    for (const doc of candidates) {
      let score = 1.0 * usageFeedbackMultiplier(doc.stats, nowMs);
      if (effectiveStatus(doc) === 'deprecated') score *= DEPRECATED_SCORE_PENALTY;
      if (score < minScore) continue;
      hits.push(hitFromEntry(doc, roundScore(score), [], []));
    }
    sortAutoSkillHits(hits);
    return hits.slice(0, limit);
  }

  // Build field index & document frequency map
  const df = new Map();
  const indexed = candidates.map((doc) => {
    const triggers = Array.isArray(doc.triggers) ? doc.triggers : [];
    const tLower = triggers.map((t) => String(t ?? '').trim().toLowerCase()).filter((t) => t !== '');
    const triggersText = tLower.join(' ');
    const tags = Array.isArray(doc.tags) ? doc.tags : [];
    const nameTagsText = `${doc.name} ${doc.name.replace(/-/g, ' ')} ${doc.name.replace(/_/g, ' ')} ${tags.join(' ')}`.toLowerCase();
    const descText = String(doc.description ?? '').toLowerCase();
    const headingsText = (Array.isArray(doc.headings) ? doc.headings.join(' ') : '').toLowerCase();
    const combined = `${triggersText} ${nameTagsText} ${descText} ${headingsText}`;

    for (const term of terms) {
      if (combined.includes(term)) {
        df.set(term, (df.get(term) ?? 0) + 1);
      }
    }
    return { tLower, triggers, triggersText, nameTagsText, descText, headingsText, combined };
  });

  const nDocs = candidates.length;
  const idf = new Map();
  let totalTermIDF = 0;
  for (const term of terms) {
    let v = Math.log((nDocs + 1.0) / ((df.get(term) ?? 0) + 0.5)) + 1.0;
    if (runeLength(term) >= 4) v *= 1.15;
    idf.set(term, v);
    totalTermIDF += v;
  }

  const hits = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const doc = candidates[i];
    const f = indexed[i];
    let score = 0;
    let matchedIDFSum = 0;
    const matchedTerms = [];
    const matchedTriggers = [];

    // 1. Exact trigger phrase hits
    for (let idx = 0; idx < f.tLower.length; idx += 1) {
      const tr = f.tLower[idx];
      if (runeLength(tr) < 2) continue;
      if (rawQuery.includes(tr) || (runeLength(rawQuery) >= 4 && tr.includes(rawQuery))) {
        score += WEIGHT_TRIGGER_EXACT;
        matchedTriggers.push(f.triggers[idx]);
      }
    }

    // 2. Multi-field IDF-weighted term scoring
    for (const term of terms) {
      let bestWeight = 0;
      if (f.triggersText !== '' && f.triggersText.includes(term)) {
        bestWeight = WEIGHT_TRIGGER_TERM;
      } else if (f.nameTagsText !== '' && f.nameTagsText.includes(term)) {
        bestWeight = WEIGHT_NAME_TAG;
      } else if (f.descText !== '' && f.descText.includes(term)) {
        bestWeight = WEIGHT_DESCRIPTION;
      } else if (f.headingsText !== '' && f.headingsText.includes(term)) {
        bestWeight = WEIGHT_HEADING;
      }
      if (bestWeight > 0) {
        const termIDF = idf.get(term) ?? 1.0;
        score += bestWeight * termIDF;
        matchedIDFSum += termIDF;
        matchedTerms.push(term);
      }
    }

    if (score <= 0) continue;

    // 3. Query coverage adjustment
    if (totalTermIDF > 0 && matchedTriggers.length === 0) {
      const coverage = matchedIDFSum / totalTermIDF;
      score *= 0.45 + 0.55 * coverage;
    }

    // 4. Usage feedback & deprecated penalty
    score *= usageFeedbackMultiplier(doc.stats, nowMs);
    if (effectiveStatus(doc) === 'deprecated') {
      score *= DEPRECATED_SCORE_PENALTY;
    }
    if (score < minScore) continue;

    hits.push(hitFromEntry(doc, roundScore(score), matchedTriggers, matchedTerms));
  }

  sortAutoSkillHits(hits);
  return hits.slice(0, limit);
}

function weightedSkillTokens(name, desc, triggers, tags) {
  const weights = new Map();
  const add = (text, w) => {
    for (const tok of tokenizeForSkillSearch(text)) {
      if (w > (weights.get(tok) ?? 0)) {
        weights.set(tok, w);
      }
    }
  };
  add(String(name ?? '').replace(/[-_]/g, ' '), 2.0);
  add(desc ?? '', 1.5);
  for (const tr of Array.isArray(triggers) ? triggers : []) add(tr, 2.2);
  for (const tg of Array.isArray(tags) ? tags : []) add(tg, 1.2);
  return weights;
}

/**
 * Normalized [0, 1] similarity score between two skill descriptors.
 * Matches PowerAgent `ComputeSkillSimilarity`.
 */
export function computeSkillSimilarity(aName, aDesc, aTriggers, aTags, bName, bDesc, bTriggers, bTags) {
  const cleanA = String(aName ?? '').trim().toLowerCase();
  const cleanB = String(bName ?? '').trim().toLowerCase();
  if (cleanA !== '' && cleanA === cleanB) return 1.0;

  const aTokens = weightedSkillTokens(aName, aDesc, aTriggers, aTags);
  const bTokens = weightedSkillTokens(bName, bDesc, bTriggers, bTags);
  if (aTokens.size === 0 || bTokens.size === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [tok, wa] of aTokens) {
    normA += wa * wa;
    const wb = bTokens.get(tok);
    if (wb !== undefined) dot += wa * wb;
  }
  for (const wb of bTokens.values()) {
    normB += wb * wb;
  }
  if (normA === 0 || normB === 0) return 0;

  const cosine = dot / (Math.sqrt(normA) * Math.sqrt(normB));

  let triggerBonus = 0;
  const aTr = Array.isArray(aTriggers) ? aTriggers : [];
  const bTr = Array.isArray(bTriggers) ? bTriggers : [];
  if (aTr.length > 0 && bTr.length > 0) {
    const bSet = new Set(bTr.map((t) => String(t ?? '').trim().toLowerCase()).filter(Boolean));
    let overlap = 0;
    for (const t of aTr) {
      if (bSet.has(String(t ?? '').trim().toLowerCase())) overlap += 1;
    }
    const denom = Math.min(aTr.length, bTr.length);
    if (denom > 0) {
      triggerBonus = 0.25 * (overlap / denom);
    }
  }

  return Math.min(1.0, cosine + triggerBonus);
}
