/**
 * Configuration defaults, validation, and runtime persistence for dsh-auto-skills.
 *
 * Mirrors PowerAgent's `AutoSkillSummaryConfig`:
 *   - mode: 'self_driven' (default) | 'legacy_background' | 'off'
 *   - minToolCalls: 20 (0 disables periodic post-turn review while keeping tools)
 *   - prefetchLimit: 3 (0 disables automatic per-turn prefetching)
 *   - prefetchMinScore: 3.2
 *   - dedupeThreshold: 0.72
 *   - model: '' (inherit conversation model to preserve KV prefix cache)
 *   - reasoningEffort: '' | 'low' | 'medium' | 'high'
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const AUTO_SKILL_MODES = Object.freeze(['self_driven', 'legacy_background', 'off']);
export const PROMPT_LANGS = Object.freeze(['zh', 'en']);
export const REASONING_EFFORTS = Object.freeze(['', 'off', 'low', 'medium', 'high', 'xhigh', 'max']);

export const DEFAULT_AUTO_SKILL_MIN_TOOL_CALLS = 20;
export const DEFAULT_AUTO_SKILL_PREFETCH_LIMIT = 3;
export const DEFAULT_AUTO_SKILL_PREFETCH_MIN_SCORE = 3.2;
export const DEFAULT_AUTO_SKILL_DEDUPE_THRESHOLD = 0.72;

export const CONFIG_DEFAULTS = Object.freeze({
  enabled: true,
  mode: 'self_driven',
  dataDir: '.dsh/auto-skills',
  minToolCalls: DEFAULT_AUTO_SKILL_MIN_TOOL_CALLS,
  prefetchLimit: DEFAULT_AUTO_SKILL_PREFETCH_LIMIT,
  prefetchMinScore: DEFAULT_AUTO_SKILL_PREFETCH_MIN_SCORE,
  dedupeThreshold: DEFAULT_AUTO_SKILL_DEDUPE_THRESHOLD,
  model: '',
  reasoningEffort: '',
  promptLang: 'zh',
  toolPrefix: '',
  manageUI: true,
  keepRuns: 100,
});

const KNOWN_KEYS = new Set(Object.keys(CONFIG_DEFAULTS));
const PREFIX_RE = /^[a-z][a-z0-9_]*_$/;

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Documentation schema of the plugin config. */
export const ConfigSchema = Object.freeze({
  type: 'object',
  properties: {
    enabled: { type: 'boolean', default: CONFIG_DEFAULTS.enabled },
    mode: { type: 'string', enum: AUTO_SKILL_MODES, default: CONFIG_DEFAULTS.mode },
    dataDir: { type: 'string', default: CONFIG_DEFAULTS.dataDir },
    minToolCalls: { type: 'integer', default: CONFIG_DEFAULTS.minToolCalls },
    prefetchLimit: { type: 'integer', default: CONFIG_DEFAULTS.prefetchLimit },
    prefetchMinScore: { type: 'number', default: CONFIG_DEFAULTS.prefetchMinScore },
    dedupeThreshold: { type: 'number', default: CONFIG_DEFAULTS.dedupeThreshold },
    model: { type: 'string', default: CONFIG_DEFAULTS.model },
    reasoningEffort: { type: 'string', default: CONFIG_DEFAULTS.reasoningEffort },
    promptLang: { type: 'string', enum: PROMPT_LANGS, default: CONFIG_DEFAULTS.promptLang },
    toolPrefix: { type: 'string', default: CONFIG_DEFAULTS.toolPrefix },
    manageUI: { type: 'boolean', default: CONFIG_DEFAULTS.manageUI },
    keepRuns: { type: 'integer', default: CONFIG_DEFAULTS.keepRuns },
  },
});

/** Standard-Schema wrapper: passes the layer verbatim so resolveConfig() validates with logger. */
export const Config = Object.freeze({
  '~standard': Object.freeze({
    version: 1,
    vendor: 'dsh-auto-skills',
    validate(value) {
      return { value: value === undefined ? {} : value };
    },
  }),
});

export function dshHome() {
  const raw = process.env.DSH_HOME;
  return typeof raw === 'string' && raw.trim() !== '' ? path.resolve(raw.trim()) : path.join(homedir(), '.dsh');
}

export function runtimeConfigPath() {
  return path.join(dshHome(), 'auto-skills', 'config.json');
}

export function knownWorkspacesPath() {
  return path.join(dshHome(), 'auto-skills', 'workspaces.json');
}

function clampInt(value, fallback, min, max) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function clampFloat(value, fallback, min, max) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n * 1000) / 1000));
}

function validateDataDir(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError('dataDir 必须是非空相对路径');
  }
  const normalized = value.trim().replace(/\\/g, '/');
  if (path.isAbsolute(normalized) || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new ConfigError(`dataDir 不能是绝对路径：${value}`);
  }
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '..' || seg === '.')) {
    throw new ConfigError(`dataDir 包含非法路径段：${value}`);
  }
  return segments.join('/');
}

/**
 * Normalize a model route spec (`provider/model` or `provider|model` or `model`).
 * Returns canonical `provider/model` string (or `''` for inherit).
 */
export function normalizeModelSpec(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed.includes('|')) {
    const idx = trimmed.indexOf('|');
    const provider = trimmed.slice(0, idx).trim();
    const model = trimmed.slice(idx + 1).trim();
    if (provider === '' || model === '') return '';
    return `${provider}/${model}`;
  }
  return trimmed;
}

export function parseModelSpec(spec) {
  const normalized = normalizeModelSpec(spec);
  if (normalized === '') return {};
  const idx = normalized.indexOf('/');
  if (idx === -1) return { model: normalized };
  const provider = normalized.slice(0, idx).trim();
  const model = normalized.slice(idx + 1).trim();
  return {
    ...(provider === '' ? {} : { provider }),
    ...(model === '' ? {} : { model }),
  };
}

/**
 * Merge and validate configuration.
 * @param {object|undefined} raw
 * @param {{base?: object, warnings?: string[]}} [options]
 */
export function resolveConfig(raw, options = {}) {
  const base = options.base ?? CONFIG_DEFAULTS;
  const warnings = options.warnings;
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};

  if (Array.isArray(warnings)) {
    for (const key of Object.keys(input)) {
      if (!KNOWN_KEYS.has(key)) {
        warnings.push(`忽略未知配置项：${key}`);
      }
    }
  }

  const enabled = typeof input.enabled === 'boolean' ? input.enabled : Boolean(base.enabled);
  const rawMode = typeof input.mode === 'string' ? input.mode.trim().toLowerCase() : base.mode;
  const mode = AUTO_SKILL_MODES.includes(rawMode) ? rawMode : CONFIG_DEFAULTS.mode;
  const dataDir = validateDataDir(input.dataDir ?? base.dataDir ?? CONFIG_DEFAULTS.dataDir);
  // PowerAgent convention: negative means disabled (0 in UI), 0 in raw config defaults unless explicitly set
  const rawMinTools = input.minToolCalls !== undefined ? Number(input.minToolCalls) : base.minToolCalls;
  const minToolCalls = Number.isFinite(rawMinTools)
    ? (rawMinTools < 0 ? 0 : Math.min(200, Math.max(0, Math.trunc(rawMinTools))))
    : CONFIG_DEFAULTS.minToolCalls;

  const prefetchLimit = clampInt(
    input.prefetchLimit !== undefined ? input.prefetchLimit : base.prefetchLimit,
    CONFIG_DEFAULTS.prefetchLimit,
    0,
    10,
  );
  const prefetchMinScore = clampFloat(
    input.prefetchMinScore !== undefined ? input.prefetchMinScore : base.prefetchMinScore,
    CONFIG_DEFAULTS.prefetchMinScore,
    0.5,
    20,
  );
  const dedupeThreshold = clampFloat(
    input.dedupeThreshold !== undefined ? input.dedupeThreshold : base.dedupeThreshold,
    CONFIG_DEFAULTS.dedupeThreshold,
    0.5,
    0.95,
  );
  const model = normalizeModelSpec(input.model !== undefined ? input.model : base.model);
  const rawEffort = typeof input.reasoningEffort === 'string'
    ? input.reasoningEffort.trim().toLowerCase()
    : (base.reasoningEffort ?? '');
  const reasoningEffort = REASONING_EFFORTS.includes(rawEffort) ? rawEffort : '';

  const rawLang = typeof input.promptLang === 'string' ? input.promptLang.trim().toLowerCase() : (base.promptLang ?? 'zh');
  const promptLang = PROMPT_LANGS.includes(rawLang) ? rawLang : 'zh';

  const rawPrefix = typeof input.toolPrefix === 'string' ? input.toolPrefix.trim() : (base.toolPrefix ?? '');
  if (rawPrefix !== '' && !PREFIX_RE.test(rawPrefix)) {
    throw new ConfigError(`toolPrefix 必须为空或匹配 ${PREFIX_RE}（例如 as_），实际值：${rawPrefix}`);
  }
  const manageUI = typeof input.manageUI === 'boolean' ? input.manageUI : Boolean(base.manageUI);
  const keepRuns = clampInt(
    input.keepRuns !== undefined ? input.keepRuns : base.keepRuns,
    CONFIG_DEFAULTS.keepRuns,
    10,
    500,
  );

  return {
    enabled,
    mode,
    dataDir,
    minToolCalls,
    prefetchLimit,
    prefetchMinScore,
    dedupeThreshold,
    model,
    reasoningEffort,
    promptLang,
    toolPrefix: rawPrefix,
    manageUI,
    keepRuns,
  };
}

/**
 * Effective auto-skill mode, matching PowerAgent `AutoSkillSummaryConfig.EffectiveMode()`.
 */
export function effectiveMode(cfg) {
  if (!cfg || !cfg.enabled) return 'off';
  const mode = String(cfg.mode ?? '').trim().toLowerCase();
  if (mode === '' || mode === 'self_driven') return 'self_driven';
  if (mode === 'legacy_background') return 'legacy_background';
  if (mode === 'off') return 'off';
  return 'self_driven';
}

/**
 * Effective per-turn prefetch cap, matching `EffectivePrefetchLimit()`.
 */
export function effectivePrefetchLimit(cfg) {
  if (effectiveMode(cfg) === 'off') return 0;
  const limit = Number(cfg?.prefetchLimit);
  if (!Number.isFinite(limit)) return DEFAULT_AUTO_SKILL_PREFETCH_LIMIT;
  return limit < 0 ? 0 : Math.trunc(limit);
}

/**
 * Live runtime config holder: merges `cordis.patch.yml` baseline with runtime
 * overrides saved by the Settings UI at `<DSH_HOME>/auto-skills/config.json`.
 */
export function createRuntimeConfig(baseConfig, options = {}) {
  const filePath = options.filePath ?? runtimeConfigPath();
  let cache = { mtimeMs: -1, value: baseConfig };

  function readOverride() {
    try {
      const info = statSync(filePath);
      if (cache.mtimeMs === info.mtimeMs) return cache.value;
      const raw = JSON.parse(readFileSync(filePath, 'utf8'));
      // Runtime overrides cannot change boot-time structural fields (`dataDir`, `toolPrefix`, `manageUI`).
      const merged = resolveConfig(
        {
          ...raw,
          dataDir: baseConfig.dataDir,
          toolPrefix: baseConfig.toolPrefix,
          manageUI: baseConfig.manageUI,
        },
        { base: baseConfig },
      );
      cache = { mtimeMs: info.mtimeMs, value: merged };
      return merged;
    } catch {
      if (!existsSync(filePath)) {
        cache = { mtimeMs: -1, value: baseConfig };
      }
      return cache.value;
    }
  }

  function saveOverride(patch) {
    const current = readOverride();
    const next = resolveConfig(
      {
        ...current,
        ...(patch !== null && typeof patch === 'object' ? patch : {}),
        dataDir: baseConfig.dataDir,
        toolPrefix: baseConfig.toolPrefix,
        manageUI: baseConfig.manageUI,
      },
      { base: baseConfig },
    );
    mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    try {
      renameSync(tmp, filePath);
    } catch {
      writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    }
    try {
      cache = { mtimeMs: statSync(filePath).mtimeMs, value: next };
    } catch {
      cache = { mtimeMs: -1, value: next };
    }
    return next;
  }

  return {
    get: readOverride,
    save: saveOverride,
    filePath,
    defaults: baseConfig,
  };
}
