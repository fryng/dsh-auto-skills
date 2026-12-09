/**
 * Physically isolated per-workspace AutoSkillStore.
 *
 * Faithful port of PowerAgent `pkg/skills/auto_store.go`, extended with
 * workspace management operations needed by the DSH Settings UI (edit,
 * archive/restore, single & batch delete with recoverable trash, review runs,
 * and persistent per-session cumulative tool counters).
 *
 * Layout inside `<workspace>/<dataDir>` (default `<workspace>/.dsh/auto-skills`):
 *   <name>/SKILL.md          Auto-generated skill with YAML frontmatter
 *   .stats.json              Sidecar usage stats (prefetch_hits, load_count, last_used_at, revision)
 *   .history/<name>/<ts>.md  Rolling backups (last 5 versions) before patch/update/deprecate/edit
 *   .trash/<stamp>-<name>/   Recoverable trash for UI deletions
 *   .runs.json               Recent auto-skill review / synthesis history
 *   .session-counters.json   Persistent cumulative non-meta tool counters per session
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_DEDUPE_THRESHOLD,
  DEFAULT_PREFETCH_MIN_SCORE,
  computeSkillSimilarity,
  roundScore,
  runeLength,
  searchAutoSkills,
  shouldSkipAutoSkillPrefetch,
  truncateRunes,
} from './retriever.js';
import { renderAutoSkillDocument, splitSkillDocument, stripFrontmatter } from './yaml.js';

export const AUTO_SKILL_STATUS_ACTIVE = 'active';
export const AUTO_SKILL_STATUS_DEPRECATED = 'deprecated';

export const MAX_NAME_LENGTH = 64;
export const MAX_DESCRIPTION_LENGTH = 1024;
const MIN_CREATE_TRIGGERS = 2;
const MAX_HISTORY_BACKUPS = 5;
const NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const STATS_FILE = '.stats.json';
const HISTORY_DIR = '.history';
const TRASH_DIR = '.trash';
const RUNS_FILE = '.runs.json';
const COUNTERS_FILE = '.session-counters.json';

export function cleanStringList(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const t = String(item ?? '').trim();
    if (t === '') continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

export function mergeStringLists(base, extra) {
  return cleanStringList([...(Array.isArray(base) ? base : []), ...(Array.isArray(extra) ? extra : [])]);
}

export function validateAutoSkillName(raw) {
  const name = String(raw ?? '').trim();
  if (name === '') throw new Error('skill name is required');
  if (name.startsWith('.') || name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error(`invalid auto-skill name "${raw}"`);
  }
  if (runeLength(name) > MAX_NAME_LENGTH) {
    throw new Error(`auto-skill name exceeds ${MAX_NAME_LENGTH} characters`);
  }
  if (!NAME_PATTERN.test(name)) {
    throw new Error(`invalid auto-skill name "${raw}": must start with a letter or number and contain only letters, numbers, hyphens, underscores, or dots`);
  }
  return name;
}

/** Normalize a fuzzy model-proposed skill name into a valid slug (fallback for legacy mode). */
export function normalizeSkillSlug(raw) {
  let value = String(raw ?? '').trim().toLowerCase();
  value = value.replace(/[`"'“”‘’]/g, '');
  value = value.replace(/[\s_./\\]+/g, '-');
  value = value.replace(/[^a-z0-9-]/g, '-');
  value = value.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  if (value.length > 48) value = value.slice(0, 48).replace(/-+$/g, '');
  return NAME_PATTERN.test(value) ? value : '';
}

export function extractMarkdownHeadings(body) {
  const out = [];
  for (const line of String(body ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      const h = trimmed.replace(/^#+/, '').trim();
      if (h !== '') out.push(h);
    }
  }
  return out;
}

export function hashContent(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

export function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-autoskill-${process.pid}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`);
  writeFileSync(tmp, content, 'utf8');
  try {
    renameSync(tmp, filePath);
  } catch {
    try {
      rmSync(filePath, { force: true });
      renameSync(tmp, filePath);
    } catch (err) {
      try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
  }
}

export function parseAutoSkillDocument(fallbackName, raw) {
  const { fields, body } = splitSkillDocument(raw);
  const name = typeof fields.name === 'string' && fields.name.trim() !== '' ? fields.name.trim() : fallbackName;
  const description = typeof fields.description === 'string' ? fields.description.trim() : '';
  const triggers = Array.isArray(fields.triggers) ? cleanStringList(fields.triggers) : [];
  const tags = Array.isArray(fields.tags) ? cleanStringList(fields.tags) : [];
  const rawStatus = typeof fields.status === 'string' ? fields.status.trim().toLowerCase() : '';
  const status = rawStatus === AUTO_SKILL_STATUS_DEPRECATED ? AUTO_SKILL_STATUS_DEPRECATED : AUTO_SKILL_STATUS_ACTIVE;
  const superseded_by = typeof fields.superseded_by === 'string' ? fields.superseded_by.trim() : '';
  const created_at = typeof fields.created_at === 'string' ? fields.created_at.trim() : '';
  const updated_at = typeof fields.updated_at === 'string' ? fields.updated_at.trim() : '';

  return {
    meta: {
      name,
      description,
      triggers,
      tags,
      status,
      superseded_by,
      created_at,
      updated_at,
    },
    body: body.trim(),
  };
}

function resolveSubfileInSkillDir(skillDir, subfile) {
  const cleaned = path.normalize(String(subfile ?? '').trim());
  if (cleaned === '' || cleaned === '.' || path.isAbsolute(cleaned) || cleaned.startsWith('..')) {
    throw new Error(`invalid subfile path "${subfile}"`);
  }
  const baseAbs = path.resolve(skillDir);
  const targetAbs = path.resolve(baseAbs, cleaned);
  if (!isInside(baseAbs, targetAbs) || targetAbs === baseAbs) {
    throw new Error(`subfile "${subfile}" escapes auto-skill directory`);
  }
  const rel = path.relative(baseAbs, targetAbs).replace(/\\/g, '/');
  return { absPath: targetAbs, relSlash: rel };
}

function listSkillExtraFiles(skillDir) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(skillDir, full).replace(/\\/g, '/');
        if (rel !== 'SKILL.md') files.push(rel);
      }
    }
  };
  walk(skillDir);
  files.sort();
  return files;
}

/**
 * Scan manual skills from standard DSH directories (read-only).
 * Used for 2-way duplicate checking and manual-priority prefetch shadowing.
 */
export function scanManualSkillsFromDisk(workspace, dshHomeDir) {
  const dirs = [
    path.join(workspace, '.dsh', 'skills'),
    path.join(workspace, '.agents', 'skills'),
    ...(dshHomeDir ? [path.join(dshHomeDir, 'skills')] : []),
  ];
  const seen = new Set();
  const out = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      let skillFile = '';
      let fallbackName = '';
      if (entry.isDirectory()) {
        skillFile = path.join(dir, entry.name, 'SKILL.md');
        fallbackName = entry.name;
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        skillFile = path.join(dir, entry.name);
        fallbackName = entry.name.slice(0, -3);
      } else {
        continue;
      }
      if (!existsSync(skillFile)) continue;
      try {
        const raw = readFileSync(skillFile, 'utf8');
        const { meta } = parseAutoSkillDocument(fallbackName, raw);
        const key = meta.name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ name: meta.name, description: meta.description });
      } catch {
        // ignore unreadable skill files
      }
    }
  }
  return out;
}

function formatDuplicateBlockMessage(dups) {
  const lines = [
    'create blocked: similar skill(s) already exist. Prefer reusing a manual skill or patching/updating an existing auto-skill (or pass force_create=true if genuinely distinct):',
  ];
  for (const d of dups) {
    lines.push(`- [${d.track}] ${d.name} (similarity ${d.similarity.toFixed(2)}): ${d.description}`);
  }
  return lines.join('\n');
}

function formatBackupTimestamp(date) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}.${pad(date.getUTCMilliseconds(), 3)}`;
}

export class AutoSkillStore {
  /**
   * @param {string} workspace
   * @param {{dataDir?: string, dedupeThreshold?: number, listManualSkills?: () => Array<{name: string, description: string}>, nowFn?: () => Date}} [options]
   */
  constructor(workspace, options = {}) {
    this.workspace = path.resolve(workspace);
    this.dataDir = options.dataDir ?? '.dsh/auto-skills';
    this.rootDir = path.join(this.workspace, this.dataDir);
    this.dedupeThreshold = options.dedupeThreshold ?? DEFAULT_DEDUPE_THRESHOLD;
    this.listManualSkillsFn = options.listManualSkills ?? (() => []);
    this.nowFn = options.nowFn ?? (() => new Date());

    this.entries = new Map();
    this.fileModTimes = new Map();
    this.dirModTimeMs = -1;
    this.indexed = false;
    this.stats = {};
    this.statsLoaded = false;
  }

  exists() {
    return existsSync(this.rootDir);
  }

  setDedupeThreshold(threshold) {
    if (Number.isFinite(threshold) && threshold > 0 && threshold <= 1) {
      this.dedupeThreshold = threshold;
    }
  }

  /** Lazy mtime-checked index refresh — never creates directories on read. */
  ensureIndexFresh() {
    if (this.indexed && !this._isIndexStale()) return;
    this._rebuildIndex();
  }

  _isIndexStale() {
    let dirStat;
    try {
      dirStat = statSync(this.rootDir);
    } catch {
      return this.entries.size > 0;
    }
    if (dirStat.mtimeMs > this.dirModTimeMs) return true;
    for (const [filePath, prevMs] of this.fileModTimes) {
      try {
        const st = statSync(filePath);
        if (st.mtimeMs !== prevMs) return true;
      } catch {
        return true;
      }
    }
    return false;
  }

  _rebuildIndex() {
    this._loadStats();
    const entries = new Map();
    const modTimes = new Map();

    let dirStat;
    try {
      dirStat = statSync(this.rootDir);
    } catch {
      this.entries = entries;
      this.fileModTimes = modTimes;
      this.dirModTimeMs = -1;
      this.indexed = true;
      return;
    }

    let dirs = [];
    try {
      dirs = readdirSync(this.rootDir, { withFileTypes: true });
    } catch {
      dirs = [];
    }

    for (const d of dirs) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const skillFile = path.join(this.rootDir, d.name, 'SKILL.md');
      let st;
      try {
        st = statSync(skillFile);
        if (!st.isFile()) continue;
      } catch {
        continue;
      }
      let raw;
      try {
        raw = readFileSync(skillFile, 'utf8');
      } catch {
        continue;
      }
      const { meta, body } = parseAutoSkillDocument(d.name, raw);
      const name = meta.name || d.name;
      modTimes.set(skillFile, st.mtimeMs);
      entries.set(name, {
        ...meta,
        name,
        slug: d.name,
        path: skillFile,
        relativePath: path.relative(this.workspace, skillFile).replace(/\\/g, '/'),
        headings: extractMarkdownHeadings(body),
        modTimeMs: st.mtimeMs,
        stats: { ...(this.stats[name] ?? {}) },
      });
    }

    this.entries = entries;
    this.fileModTimes = modTimes;
    this.dirModTimeMs = dirStat.mtimeMs;
    this.indexed = true;
  }

  _loadStats() {
    if (this.statsLoaded) return;
    this.statsLoaded = true;
    const file = path.join(this.rootDir, STATS_FILE);
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        this.stats = parsed;
      }
    } catch {
      this.stats = {};
    }
  }

  _saveStats() {
    mkdirSync(this.rootDir, { recursive: true });
    writeFileAtomic(path.join(this.rootDir, STATS_FILE), `${JSON.stringify(this.stats, null, 2)}\n`);
  }

  _backupSkillFile(name, raw) {
    const histDir = path.join(this.rootDir, HISTORY_DIR, name);
    mkdirSync(histDir, { recursive: true });
    const ts = formatBackupTimestamp(this.nowFn());
    const backupPath = path.join(histDir, `${ts}.md`);
    writeFileSync(backupPath, raw, 'utf8');
    this._pruneHistoryDir(histDir, MAX_HISTORY_BACKUPS);
    return backupPath;
  }

  _pruneHistoryDir(dir, keep) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const files = entries.filter((e) => e.isFile()).map((e) => e.name).sort();
    for (let i = 0; i < files.length - keep; i += 1) {
      try { rmSync(path.join(dir, files[i]), { force: true }); } catch { /* ignore */ }
    }
  }

  listBackups(name) {
    const cleanName = validateAutoSkillName(name);
    const histDir = path.join(this.rootDir, HISTORY_DIR, cleanName);
    if (!existsSync(histDir)) return [];
    try {
      return readdirSync(histDir)
        .filter((f) => f.endsWith('.md'))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  _bumpRevisionAndRefresh(name) {
    this._loadStats();
    const st = this.stats[name] ?? {};
    st.revision = (Number(st.revision) || 0) + 1;
    this.stats[name] = st;
    try { this._saveStats(); } catch { /* best effort */ }
    this.indexed = false;
    this.ensureIndexFresh();
  }

  _manualSkillNameSet() {
    const set = new Set();
    for (const m of this.listManualSkillsFn() ?? []) {
      const key = String(m?.name ?? '').trim().toLowerCase();
      if (key !== '') set.add(key);
    }
    return set;
  }

  /** List all indexed auto-skills sorted by name. */
  list(includeDeprecated = false) {
    this.ensureIndexFresh();
    const out = [];
    for (const entry of this.entries.values()) {
      if (!includeDeprecated && entry.status === AUTO_SKILL_STATUS_DEPRECATED) continue;
      out.push(entry);
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  /** Summary counts for status reporting & workspace pills (no directory creation). */
  overview() {
    const all = this.list(true);
    let active = 0;
    let deprecated = 0;
    const names = [];
    for (const e of all) {
      names.push(e.name);
      if (e.status === AUTO_SKILL_STATUS_DEPRECATED) deprecated += 1;
      else active += 1;
    }
    return {
      root_dir: this.rootDir,
      exists: this.exists(),
      total: all.length,
      active,
      deprecated,
      names,
    };
  }

  /** Multi-field lexical search across auto-skills. */
  search(query = {}) {
    this.ensureIndexFresh();
    const docs = [...this.entries.values()];
    return searchAutoSkills(docs, {
      ...query,
      nowMs: this.nowFn().getTime(),
    });
  }

  /**
   * High-precision per-turn prefetch for context injection.
   * Mirrors PowerAgent `AutoSkillStore.Prefetch`: skips short messages, filters out
   * manual-skill shadows, and updates `.stats.json` without touching `SKILL.md`.
   */
  prefetch(userMessage, limit, minScore) {
    if (!Number.isFinite(limit) || limit <= 0 || shouldSkipAutoSkillPrefetch(userMessage)) {
      return [];
    }
    const effectiveMinScore = Number.isFinite(minScore) && minScore > 0 ? minScore : DEFAULT_PREFETCH_MIN_SCORE;
    const hits = this.search({
      text: userMessage,
      limit: limit + 3,
      minScore: effectiveMinScore,
      includeDeprecated: false,
    });
    if (hits.length === 0) return [];

    const manualNames = this._manualSkillNameSet();
    const filtered = [];
    for (const h of hits) {
      if (manualNames.has(h.name.toLowerCase())) continue;
      filtered.push(h);
      if (filtered.length >= limit) break;
    }
    if (filtered.length === 0) return [];

    this._loadStats();
    for (const h of filtered) {
      const st = this.stats[h.name] ?? {};
      st.prefetch_hits = (Number(st.prefetch_hits) || 0) + 1;
      this.stats[h.name] = st;
      const entry = this.entries.get(h.name);
      if (entry) entry.stats = { ...st };
    }
    try { this._saveStats(); } catch { /* best effort */ }
    return filtered;
  }

  /**
   * Load full SKILL.md or companion file, incrementing load_count in `.stats.json`.
   */
  load(name, subfile = '') {
    const cleanName = validateAutoSkillName(name);
    const skillDir = path.join(this.rootDir, cleanName);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!existsSync(skillFile)) {
      throw new Error(`auto-skill "${cleanName}" not found`);
    }
    const rawMain = readFileSync(skillFile, 'utf8');
    const { meta, body } = parseAutoSkillDocument(cleanName, rawMain);

    let targetRel = 'SKILL.md';
    let targetPath = skillFile;
    let content = body.trim();
    const trimmedSub = String(subfile ?? '').trim();
    if (trimmedSub !== '' && trimmedSub.toLowerCase() !== 'skill.md') {
      const resolved = resolveSubfileInSkillDir(skillDir, trimmedSub);
      if (!existsSync(resolved.absPath)) {
        throw new Error(`companion file "${resolved.relSlash}" not found in auto-skill "${cleanName}"`);
      }
      targetRel = resolved.relSlash;
      targetPath = resolved.absPath;
      content = readFileSync(resolved.absPath, 'utf8');
    }

    const extraFiles = listSkillExtraFiles(skillDir);
    const nowStr = this.nowFn().toISOString();
    this._loadStats();
    const st = this.stats[cleanName] ?? {};
    st.load_count = (Number(st.load_count) || 0) + 1;
    st.last_used_at = nowStr;
    this.stats[cleanName] = st;
    const entry = this.entries.get(cleanName);
    if (entry) entry.stats = { ...st };
    try { this._saveStats(); } catch { /* best effort */ }

    return {
      name: cleanName,
      file: targetRel,
      path: targetPath,
      metadata: meta,
      content,
      raw: rawMain,
      extra_files: extraFiles,
      stats: { ...st },
    };
  }

  /** Read a skill for the Settings UI without mutating usage stats. */
  readForEditor(name) {
    const cleanName = validateAutoSkillName(name);
    const skillDir = path.join(this.rootDir, cleanName);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!existsSync(skillFile)) {
      throw new Error(`自动技能 "${cleanName}" 不存在`);
    }
    const raw = readFileSync(skillFile, 'utf8');
    const { meta, body } = parseAutoSkillDocument(cleanName, raw);
    this._loadStats();
    return {
      name: cleanName,
      path: skillFile,
      relativePath: path.relative(this.workspace, skillFile).replace(/\\/g, '/'),
      metadata: meta,
      body,
      raw,
      revision: hashContent(raw),
      extraFiles: listSkillExtraFiles(skillDir),
      backups: this.listBackups(cleanName),
      stats: { ...(this.stats[cleanName] ?? {}) },
    };
  }

  /** Two-way duplicate check across manual skills and active auto-skills. */
  findDuplicates(name, desc, triggers, tags) {
    this.ensureIndexFresh();
    const threshold = this.dedupeThreshold > 0 ? this.dedupeThreshold : DEFAULT_DEDUPE_THRESHOLD;
    const dups = [];

    for (const m of this.listManualSkillsFn() ?? []) {
      const sim = computeSkillSimilarity(name, desc, triggers, tags, m.name, m.description ?? '', [], []);
      if (sim >= threshold) {
        dups.push({
          name: m.name,
          track: 'manual',
          description: truncateRunes(m.description ?? '', 140),
          similarity: roundScore(sim),
        });
      }
    }

    for (const e of this.entries.values()) {
      if (e.status === AUTO_SKILL_STATUS_DEPRECATED) continue;
      const sim = computeSkillSimilarity(name, desc, triggers, tags, e.name, e.description, e.triggers, e.tags);
      if (sim >= threshold) {
        dups.push({
          name: e.name,
          track: 'auto',
          description: truncateRunes(e.description, 140),
          similarity: roundScore(sim),
        });
      }
    }

    dups.sort((a, b) => b.similarity - a.similarity);
    return dups.slice(0, 3);
  }

  /**
   * PowerAgent `AutoSkillStore.Manage`: create | patch | update | deprecate.
   */
  manage(req) {
    const action = String(req?.action ?? '').trim().toLowerCase();
    const cleanName = validateAutoSkillName(req?.name);
    switch (action) {
      case 'create':
        return this._manageCreate(cleanName, req);
      case 'patch':
        return this._managePatch(cleanName, req);
      case 'update':
        return this._manageUpdate(cleanName, req);
      case 'deprecate':
        return this._manageDeprecate(cleanName, req);
      default:
        throw new Error(`unsupported action "${req?.action}": must be create | patch | update | deprecate`);
    }
  }

  _manageCreate(name, req) {
    let desc = String(req.description ?? '').trim();
    if (desc === '') throw new Error('description is required for create');
    if (runeLength(desc) > MAX_DESCRIPTION_LENGTH) desc = truncateRunes(desc, MAX_DESCRIPTION_LENGTH);

    const triggers = cleanStringList(req.triggers);
    if (triggers.length < MIN_CREATE_TRIGGERS) {
      throw new Error(`at least ${MIN_CREATE_TRIGGERS} triggers are required for create so on-demand retrieval can match this skill reliably`);
    }
    const body = stripFrontmatter(String(req.content ?? '')).trim();
    if (body === '') throw new Error('content is required for create');
    const tags = cleanStringList(req.tags);

    const skillFile = path.join(this.rootDir, name, 'SKILL.md');
    if (existsSync(skillFile)) {
      throw new Error(`auto-skill "${name}" already exists; use action "patch" or "update" instead`);
    }

    if (this._manualSkillNameSet().has(name.toLowerCase())) {
      return {
        action: 'create',
        name,
        blocked: true,
        changed: false,
        message: `a user-managed skill named "${name}" already exists in manual skills; manual skills are read-only and take precedence`,
      };
    }

    if (!req.force_create) {
      const dups = this.findDuplicates(name, desc, triggers, tags);
      if (dups.length > 0) {
        return {
          action: 'create',
          name,
          blocked: true,
          changed: false,
          duplicates: dups,
          message: formatDuplicateBlockMessage(dups),
        };
      }
    }

    const nowStr = this.nowFn().toISOString();
    const meta = {
      name,
      description: desc,
      triggers,
      tags,
      status: AUTO_SKILL_STATUS_ACTIVE,
      created_at: nowStr,
      updated_at: nowStr,
    };

    writeFileAtomic(skillFile, renderAutoSkillDocument(meta, body));
    this._bumpRevisionAndRefresh(name);

    return {
      action: 'create',
      name,
      path: skillFile,
      status: AUTO_SKILL_STATUS_ACTIVE,
      changed: true,
      message: `created auto-skill "${name}"`,
    };
  }

  _managePatch(name, req) {
    const skillFile = path.join(this.rootDir, name, 'SKILL.md');
    if (!existsSync(skillFile)) {
      throw new Error(`auto-skill "${name}" not found (manual skills cannot be modified)`);
    }
    const raw = readFileSync(skillFile, 'utf8');
    let { meta, body } = parseAutoSkillDocument(name, raw);
    let changed = false;

    const oldText = typeof req.old_text === 'string' ? req.old_text : '';
    const newText = typeof req.new_text === 'string' ? req.new_text : '';
    if (oldText !== '') {
      if (!body.includes(oldText)) {
        throw new Error('old_text not found in auto-skill body; load the skill first with auto_skill_load to inspect exact text');
      }
      body = body.replace(oldText, newText);
      changed = true;
    } else if (newText.trim() !== '') {
      body = `${body.replace(/\n+$/, '')}\n\n${newText.trim()}`;
      changed = true;
    }

    const d = String(req.description ?? '').trim();
    if (d !== '' && d !== meta.description) {
      meta.description = truncateRunes(d, MAX_DESCRIPTION_LENGTH);
      changed = true;
    }
    if (Array.isArray(req.triggers) && req.triggers.length > 0) {
      meta.triggers = mergeStringLists(meta.triggers, cleanStringList(req.triggers));
      changed = true;
    }
    if (Array.isArray(req.tags) && req.tags.length > 0) {
      meta.tags = mergeStringLists(meta.tags, cleanStringList(req.tags));
      changed = true;
    }

    if (!changed) {
      return {
        action: 'patch',
        name,
        path: skillFile,
        status: meta.status,
        changed: false,
        message: 'no changes applied',
      };
    }

    const backupPath = this._backupSkillFile(name, raw);
    const nowStr = this.nowFn().toISOString();
    if (!meta.created_at) meta.created_at = nowStr;
    meta.updated_at = nowStr;
    if (!meta.status) meta.status = AUTO_SKILL_STATUS_ACTIVE;

    writeFileAtomic(skillFile, renderAutoSkillDocument(meta, body));
    this._bumpRevisionAndRefresh(name);

    return {
      action: 'patch',
      name,
      path: skillFile,
      backup_path: backupPath,
      status: meta.status,
      changed: true,
      message: `patched auto-skill "${name}"`,
    };
  }

  _manageUpdate(name, req) {
    const skillFile = path.join(this.rootDir, name, 'SKILL.md');
    if (!existsSync(skillFile)) {
      throw new Error(`auto-skill "${name}" not found (manual skills cannot be modified)`);
    }
    const raw = readFileSync(skillFile, 'utf8');
    let { meta, body } = parseAutoSkillDocument(name, raw);

    const d = String(req.description ?? '').trim();
    if (d !== '') meta.description = truncateRunes(d, MAX_DESCRIPTION_LENGTH);
    if (Array.isArray(req.triggers) && req.triggers.length > 0) meta.triggers = cleanStringList(req.triggers);
    if (Array.isArray(req.tags)) meta.tags = cleanStringList(req.tags);
    const c = stripFrontmatter(String(req.content ?? '')).trim();
    if (c !== '') body = c;

    if (meta.description.trim() === '') throw new Error('description cannot be empty');
    if (body.trim() === '') throw new Error('content cannot be empty');

    const backupPath = this._backupSkillFile(name, raw);
    const nowStr = this.nowFn().toISOString();
    if (!meta.created_at) meta.created_at = nowStr;
    meta.updated_at = nowStr;
    meta.status = AUTO_SKILL_STATUS_ACTIVE;
    meta.superseded_by = '';

    writeFileAtomic(skillFile, renderAutoSkillDocument(meta, body));
    this._bumpRevisionAndRefresh(name);

    return {
      action: 'update',
      name,
      path: skillFile,
      backup_path: backupPath,
      status: AUTO_SKILL_STATUS_ACTIVE,
      changed: true,
      message: `updated auto-skill "${name}"`,
    };
  }

  _manageDeprecate(name, req) {
    const skillFile = path.join(this.rootDir, name, 'SKILL.md');
    if (!existsSync(skillFile)) {
      throw new Error(`auto-skill "${name}" not found (manual skills cannot be deprecated)`);
    }
    const raw = readFileSync(skillFile, 'utf8');
    let { meta, body } = parseAutoSkillDocument(name, raw);

    const backupPath = this._backupSkillFile(name, raw);
    const nowStr = this.nowFn().toISOString();
    if (!meta.created_at) meta.created_at = nowStr;
    meta.updated_at = nowStr;
    meta.status = AUTO_SKILL_STATUS_DEPRECATED;
    meta.superseded_by = String(req.superseded_by ?? '').trim();

    const reason = String(req.reason ?? '').trim();
    if (reason !== '' && !body.includes(reason)) {
      body = `${body.replace(/\n+$/, '')}\n\n> Deprecated (${nowStr}): ${reason}`;
    }

    writeFileAtomic(skillFile, renderAutoSkillDocument(meta, body));
    this._bumpRevisionAndRefresh(name);

    return {
      action: 'deprecate',
      name,
      path: skillFile,
      backup_path: backupPath,
      status: AUTO_SKILL_STATUS_DEPRECATED,
      changed: true,
      message: `deprecated auto-skill "${name}"`,
    };
  }

  /** Restore a deprecated/archived auto-skill back to active status. */
  restore(name) {
    const cleanName = validateAutoSkillName(name);
    const skillFile = path.join(this.rootDir, cleanName, 'SKILL.md');
    if (!existsSync(skillFile)) throw new Error(`自动技能 "${cleanName}" 不存在`);
    const raw = readFileSync(skillFile, 'utf8');
    const { meta, body } = parseAutoSkillDocument(cleanName, raw);
    const backupPath = this._backupSkillFile(cleanName, raw);
    const nowStr = this.nowFn().toISOString();
    if (!meta.created_at) meta.created_at = nowStr;
    meta.updated_at = nowStr;
    meta.status = AUTO_SKILL_STATUS_ACTIVE;
    meta.superseded_by = '';
    writeFileAtomic(skillFile, renderAutoSkillDocument(meta, body));
    this._bumpRevisionAndRefresh(cleanName);
    return { action: 'restore', name: cleanName, path: skillFile, backup_path: backupPath, status: AUTO_SKILL_STATUS_ACTIVE, changed: true };
  }

  /** Save structured edits from the Settings UI (preserves status & backups previous version). */
  saveStructured(name, patch, expectedRevision = '') {
    const cleanName = validateAutoSkillName(name);
    const skillFile = path.join(this.rootDir, cleanName, 'SKILL.md');
    if (!existsSync(skillFile)) throw new Error(`自动技能 "${cleanName}" 不存在`);
    const raw = readFileSync(skillFile, 'utf8');
    if (expectedRevision !== '' && hashContent(raw) !== expectedRevision) {
      throw new Error('技能已被其它窗口修改，请刷新后再保存');
    }
    const { meta, body } = parseAutoSkillDocument(cleanName, raw);
    const nextDesc = patch.description !== undefined ? String(patch.description).trim() : meta.description;
    const nextTriggers = patch.triggers !== undefined ? cleanStringList(patch.triggers) : meta.triggers;
    const nextTags = patch.tags !== undefined ? cleanStringList(patch.tags) : meta.tags;
    const nextBody = patch.body !== undefined ? stripFrontmatter(String(patch.body)).trim() : body;

    if (nextDesc === '') throw new Error('description 不能为空');
    if (nextBody === '') throw new Error('技能正文不能为空');

    const backupPath = this._backupSkillFile(cleanName, raw);
    const nowStr = this.nowFn().toISOString();
    const nextMeta = {
      ...meta,
      name: cleanName,
      description: truncateRunes(nextDesc, MAX_DESCRIPTION_LENGTH),
      triggers: nextTriggers,
      tags: nextTags,
      created_at: meta.created_at || nowStr,
      updated_at: nowStr,
    };
    const rendered = renderAutoSkillDocument(nextMeta, nextBody);
    writeFileAtomic(skillFile, rendered);
    this._bumpRevisionAndRefresh(cleanName);
    return {
      name: cleanName,
      path: skillFile,
      backupPath,
      revision: hashContent(rendered),
      metadata: nextMeta,
    };
  }

  /** Save raw SKILL.md markdown edited directly in the Settings UI. */
  saveRaw(name, rawContent, expectedRevision = '') {
    const cleanName = validateAutoSkillName(name);
    const skillFile = path.join(this.rootDir, cleanName, 'SKILL.md');
    if (!existsSync(skillFile)) throw new Error(`自动技能 "${cleanName}" 不存在`);
    const current = readFileSync(skillFile, 'utf8');
    if (expectedRevision !== '' && hashContent(current) !== expectedRevision) {
      throw new Error('技能已被其它窗口修改，请刷新后再保存');
    }
    const text = String(rawContent ?? '');
    if (text.trim() === '') throw new Error('技能内容不能为空');
    const { meta, body } = parseAutoSkillDocument(cleanName, text);
    if (meta.name !== cleanName) {
      throw new Error(`frontmatter 的 name（${meta.name}）与技能目录名（${cleanName}）不一致`);
    }
    if (meta.description.trim() === '') throw new Error('SKILL.md 的 description 不能为空');
    if (body.trim() === '') throw new Error('SKILL.md 正文不能为空');

    const backupPath = this._backupSkillFile(cleanName, current);
    const nowStr = this.nowFn().toISOString();
    meta.updated_at = nowStr;
    if (!meta.created_at) meta.created_at = nowStr;
    const normalized = renderAutoSkillDocument(meta, body);
    writeFileAtomic(skillFile, normalized);
    this._bumpRevisionAndRefresh(cleanName);
    return {
      name: cleanName,
      path: skillFile,
      backupPath,
      revision: hashContent(normalized),
      metadata: meta,
    };
  }

  /**
   * Delete one auto-skill directory.
   * By default moves into `<rootDir>/.trash/<stamp>-<name>/` for safe recovery;
   * pass `{ permanent: true }` to remove permanently.
   */
  deleteSkill(name, { permanent = false } = {}) {
    const cleanName = validateAutoSkillName(name);
    const skillDir = path.join(this.rootDir, cleanName);
    if (!isInside(this.rootDir, skillDir) || skillDir === this.rootDir) {
      throw new Error('技能路径越界');
    }
    let info;
    try {
      info = lstatSync(skillDir);
    } catch {
      throw new Error(`自动技能 "${cleanName}" 不存在`);
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(`目标 "${cleanName}" 不是有效的自动技能目录`);
    }

    let trashedTo = '';
    if (permanent) {
      rmSync(skillDir, { recursive: true, force: true });
    } else {
      const trashDir = path.join(this.rootDir, TRASH_DIR);
      mkdirSync(trashDir, { recursive: true });
      const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;
      trashedTo = path.join(trashDir, `${stamp}-${cleanName}`);
      renameSync(skillDir, trashedTo);
    }

    this._loadStats();
    if (this.stats[cleanName] !== undefined) {
      delete this.stats[cleanName];
      try { this._saveStats(); } catch { /* ignore */ }
    }
    this.indexed = false;
    this.ensureIndexFresh();
    return { action: 'delete', name: cleanName, permanent, trashedTo };
  }

  /**
   * Batch archive / restore / delete for multi-select management in Settings UI.
   * @param {'archive'|'restore'|'delete'} op
   * @param {string[]} names
   * @param {{reason?: string, permanent?: boolean}} [opts]
   */
  batch(op, names, opts = {}) {
    const uniqueNames = cleanStringList(Array.isArray(names) ? names : []);
    const succeeded = [];
    const failed = [];
    for (const skillName of uniqueNames) {
      try {
        if (op === 'archive') {
          const res = this.manage({ action: 'deprecate', name: skillName, reason: opts.reason ?? '由设置面板归档' });
          succeeded.push({ name: skillName, status: res.status });
        } else if (op === 'restore') {
          const res = this.restore(skillName);
          succeeded.push({ name: skillName, status: res.status });
        } else if (op === 'delete') {
          const res = this.deleteSkill(skillName, { permanent: Boolean(opts.permanent) });
          succeeded.push({ name: skillName, trashedTo: res.trashedTo, permanent: res.permanent });
        } else {
          throw new Error(`不支持的批量操作：${op}`);
        }
      } catch (err) {
        failed.push({ name: skillName, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { op, succeeded, failed };
  }

  /* ------------------------------------------------------------------ */
  /* Review runs & persistent per-session tool counters                 */
  /* ------------------------------------------------------------------ */

  listRuns(limit = 30) {
    const file = path.join(this.rootDir, RUNS_FILE);
    if (!existsSync(file)) return [];
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      const list = Array.isArray(raw) ? raw : [];
      return list.slice(0, Math.max(1, Math.min(200, Number(limit) || 30)));
    } catch {
      return [];
    }
  }

  appendRun(record, keepRuns = 100) {
    const cap = Math.max(10, Math.min(500, Number(keepRuns) || 100));
    const current = this.listRuns(cap);
    const next = [record, ...current].slice(0, cap);
    writeFileAtomic(path.join(this.rootDir, RUNS_FILE), `${JSON.stringify(next, null, 2)}\n`);
    return record;
  }

  _readCounters() {
    const file = path.join(this.rootDir, COUNTERS_FILE);
    if (!existsSync(file)) return {};
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  _writeCounters(counters) {
    // Keep only the most recent 200 session entries
    const entries = Object.entries(counters);
    if (entries.length > 200) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
      counters = Object.fromEntries(entries.slice(0, 200));
    }
    writeFileAtomic(path.join(this.rootDir, COUNTERS_FILE), `${JSON.stringify(counters, null, 2)}\n`);
  }

  getSessionToolCount(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return 0;
    const counters = this._readCounters();
    return Number(counters[sessionId]?.count ?? 0) || 0;
  }

  incrementSessionToolCount(sessionId, delta = 1) {
    if (typeof sessionId !== 'string' || sessionId === '') return 0;
    const counters = this._readCounters();
    const prev = Number(counters[sessionId]?.count ?? 0) || 0;
    const next = Math.max(0, prev + delta);
    counters[sessionId] = { count: next, updatedAt: Date.now() };
    this._writeCounters(counters);
    return next;
  }

  resetSessionToolCount(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return;
    const counters = this._readCounters();
    if (counters[sessionId] === undefined) return;
    counters[sessionId] = { count: 0, updatedAt: Date.now() };
    this._writeCounters(counters);
  }
}
