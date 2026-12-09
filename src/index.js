/**
 * dsh-auto-skills — PowerAgent-faithful self-driven auto-skill synthesis for DSH.
 *
 * Architecture:
 *  1. Physically isolated per-workspace library at `<workspace>/.dsh/auto-skills/`
 *     (never mutates user-managed `.dsh/skills/` or invalidates static KV cache).
 *  2. Fixed byte-stable L0 system-prompt guide (`dsh-auto-skills-guide`).
 *  3. Per-turn on-demand lexical prefetch (`agent/pre-step`) injecting lightweight
 *     `## Suggested Auto-Skills` pointers right before the user's message.
 *  4. Three model-facing tools (`auto_skill_search`, `auto_skill_load`,
 *     `auto_skill_manage`) with 2-way duplicate checking and rolling `.history` backups.
 *  5. Session-wide cumulative non-meta tool counter + cache-preserving post-turn
 *     async skill review (and optional `legacy_background` mode).
 *  6. Settings UI HTTP API (`/api/dsh-auto-skills/*`) with runtime configuration
 *     and per-workspace view / edit / multi-select archive / restore / delete.
 */
import path from 'node:path';
import {
  CONFIG_DEFAULTS,
  Config,
  ConfigError,
  ConfigSchema,
  createRuntimeConfig,
  dshHome,
  effectiveMode,
  effectivePrefetchLimit,
  resolveConfig,
} from './config.js';
import { registerCommands } from './commands.js';
import { AUTO_SKILLS_API_PREFIX, registerHostRoutes, rememberWorkspace } from './host-routes.js';
import { createPrefetchMessage, PREFETCH_MARKER } from './inject/message.js';
import { registerSystemGuide } from './inject/system-prompt.js';
import { createReviewEngine, readService } from './review.js';
import { AutoSkillStore, scanManualSkillsFromDisk } from './store/auto-store.js';
import { buildToolDefinitions, isAutoSkillMetaTool } from './tools.js';

export const name = 'dsh-auto-skills';

/**
 * Required cordis services. `webServer`, `connection`, `llm`, `sessions`,
 * `skills`, and `workspaceRegistry` are intentionally optional (accessed via
 * `ctx.inject` or `readService`) so base-only/headless profiles mount cleanly.
 */
export const inject = ['tools', 'systemPrompt', 'commands'];

export {
  AUTO_SKILLS_API_PREFIX,
  AutoSkillStore,
  CONFIG_DEFAULTS,
  Config,
  ConfigError,
  ConfigSchema,
  PREFETCH_MARKER,
  effectiveMode,
  effectivePrefetchLimit,
  resolveConfig,
};
export { computeSkillSimilarity, searchAutoSkills, tokenizeForSkillSearch } from './store/retriever.js';
export { parseAutoSkillSkipReason, collectTurnSummary } from './review.js';

function createStorePool({ getCfg, logger }) {
  const stores = new Map();
  const dshHomeDir = dshHome();

  return {
    get(workspace) {
      if (typeof workspace !== 'string' || workspace.trim() === '') return undefined;
      const normalized = path.resolve(workspace);
      const key = normalized.toLowerCase();
      const cached = stores.get(key);
      if (cached !== undefined) return cached;
      try {
        const cfg = getCfg();
        const store = new AutoSkillStore(normalized, {
          dataDir: cfg.dataDir,
          dedupeThreshold: cfg.dedupeThreshold,
          listManualSkills: () => scanManualSkillsFromDisk(normalized, dshHomeDir),
        });
        stores.set(key, store);
        return store;
      } catch (err) {
        logger?.warn?.(`dsh-auto-skills: 打开自动技能库失败（${workspace}）：${err instanceof Error ? err.message : String(err)}`);
        return undefined;
      }
    },
    opened() {
      const map = new Map();
      for (const store of stores.values()) map.set(store.workspace, store);
      return map;
    },
    clear() {
      stores.clear();
    },
  };
}

function textOfMessage(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join(' ');
}

/**
 * Per-step on-demand prefetch injection (exported for unit tests & demos).
 */
export function injectPrefetch({ decision, agent, cfg, storeFor, prefetchedMessageIds, logger }) {
  if (decision === undefined || decision.kind !== 'enter') return decision;
  if (!Array.isArray(decision.messages) || decision.messages.length === 0) return decision;
  const limit = effectivePrefetchLimit(cfg);
  if (limit <= 0) return decision;

  const header = agent?.session?.header;
  if (header === undefined || header.origin === 'subagent') return decision;
  const workspace = header.cwd;
  if (typeof workspace !== 'string' || workspace === '') return decision;

  const humanMessages = decision.messages.filter((m) => m?.source?.kind === 'user');
  if (humanMessages.length === 0) return decision;
  const last = humanMessages[humanMessages.length - 1];

  // Dedupe per message id: `agent/pre-step` fires on every step of a multi-tool turn.
  if (typeof last.id === 'string' && last.id !== '') {
    if (prefetchedMessageIds.has(last.id)) return decision;
    prefetchedMessageIds.add(last.id);
    if (prefetchedMessageIds.size > 500) {
      const oldest = prefetchedMessageIds.values().next().value;
      if (oldest !== undefined) prefetchedMessageIds.delete(oldest);
    }
  }

  const query = textOfMessage(last);
  if (query.trim() === '') return decision;

  const store = storeFor(workspace);
  if (store === undefined || !store.exists()) return decision;

  const hits = store.prefetch(query, limit, cfg.prefetchMinScore);
  if (hits.length === 0) return decision;

  const injectedMsg = createPrefetchMessage(hits, cfg.toolPrefix ?? '');
  if (injectedMsg === undefined) return decision;

  try {
    logger?.info?.(`dsh-auto-skills: 按需预取命中 ${hits.length} 个候选技能：${hits.map((h) => h.name).join(', ')}`);
  } catch { /* ignore */ }

  const rewritten = [...decision.messages];
  const at = rewritten.indexOf(last);
  rewritten.splice(at < 0 ? rewritten.length : at, 0, injectedMsg);
  return { ...decision, messages: rewritten };
}

export function apply(ctx, rawConfig) {
  const warnings = [];
  let baseCfg;
  try {
    baseCfg = resolveConfig(rawConfig, { base: CONFIG_DEFAULTS, warnings });
  } catch (err) {
    const detail = err instanceof ConfigError ? err.message : String(err);
    ctx.logger.error(`dsh-auto-skills: 配置非法，插件未启用 —— ${detail}`);
    return;
  }
  for (const w of warnings) ctx.logger.warn(`dsh-auto-skills: ${w}`);

  const runtimeConfig = createRuntimeConfig(baseCfg);
  const getCfg = () => runtimeConfig.get();
  const pool = createStorePool({ getCfg, logger: ctx.logger });
  const storeFor = (workspace) => pool.get(workspace);

  const reviewEngine = createReviewEngine({ ctx, getCfg, storeFor, logger: ctx.logger });

  // ------------------------------------------------------------------ tools
  const toolDefs = buildToolDefinitions({
    getCfg,
    storeFor,
    onManageSuccess: ({ workspace, sessionId, result, args }) => {
      rememberWorkspace(workspace);
      const store = storeFor(workspace);
      if (store && sessionId) store.resetSessionToolCount(sessionId);
      reviewEngine.recordMainLoopWrite({ sessionId, result, args });
    },
    logger: ctx.logger,
  });
  for (const tool of toolDefs) {
    ctx.effect(() => ctx.tools.register(tool));
  }

  // ------------------------------------------------- fixed system-prompt L0
  const bootCfg = getCfg();
  ctx.effect(() => registerSystemGuide(ctx, bootCfg.promptLang, bootCfg.toolPrefix));

  // -------------------------------------------------------------- commands
  if (ctx.commands !== undefined) {
    ctx.effect(() => registerCommands({ ctx, getCfg, storeFor }));
  }

  // ------------------------------------------------- settings-page HTTP API
  if (baseCfg.manageUI) {
    ctx.inject(['webServer', 'connection'], (webCtx) => {
      webCtx.effect(
        () =>
          registerHostRoutes({
            webCtx,
            ctx,
            runtimeConfig,
            storeFor,
            openedStores: () => pool.opened(),
            reviewEngine,
            logger: ctx.logger,
          }),
        'dsh-auto-skills: /api/dsh-auto-skills routes',
      );
    });
  }

  // -------------------------------------------------- per-turn prefetch hook
  const prefetchedMessageIds = new Set();
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    void signal;
    const decision = await next();
    try {
      return injectPrefetch({
        decision,
        agent,
        cfg: getCfg(),
        storeFor,
        prefetchedMessageIds,
        logger: ctx.logger,
      });
    } catch (err) {
      try {
        ctx.logger.warn(`dsh-auto-skills: 预取注入失败（已放行原始消息）：${err instanceof Error ? err.message : String(err)}`);
      } catch { /* ignore */ }
      return decision;
    }
  });

  // ------------------------------------------ session/event tracking & review
  /** Map toolCallId -> toolName for accurate non-meta tool counting. */
  const callNames = new Map();
  const observedTurns = new Map();

  ctx.on('session/event', (session, event) => {
    try {
      const header = session?.header ?? {};
      if (header.origin === 'subagent' || (typeof header.delegationDepth === 'number' && header.delegationDepth > 0)) {
        return;
      }
      const workspace = typeof header.cwd === 'string' && header.cwd !== '' ? header.cwd : undefined;
      const sessionId = typeof session?.id === 'string' ? session.id : (typeof header.id === 'string' ? header.id : undefined);
      if (workspace === undefined || sessionId === undefined) return;

      const cfg = getCfg();
      const mode = effectiveMode(cfg);
      if (mode === 'off') return;
      const prefix = cfg.toolPrefix ?? '';

      if (event?.type === 'assistant/message') {
        const blocks = event.data?.message?.content;
        if (Array.isArray(blocks)) {
          for (const b of blocks) {
            if (b?.type === 'tool-call' && typeof b.id === 'string' && typeof b.name === 'string') {
              callNames.set(b.id, b.name);
              if (callNames.size > 1000) {
                const first = callNames.keys().next().value;
                if (first !== undefined) callNames.delete(first);
              }
            }
          }
        }
        return;
      }

      if (event?.type === 'tool/result' && mode === 'self_driven') {
        const msg = event.data?.message;
        const callId = msg?.toolCallId ?? msg?.source?.callId;
        const toolName = typeof callId === 'string' ? (callNames.get(callId) ?? '') : '';
        if (callId !== undefined) callNames.delete(callId);
        // Never count auto-skill meta tools toward the review trigger threshold.
        if (toolName !== '' && isAutoSkillMetaTool(toolName, prefix)) return;
        const store = storeFor(workspace);
        if (store) {
          store.incrementSessionToolCount(sessionId, 1);
          rememberWorkspace(workspace);
        }
        return;
      }

      if (event?.type === 'turn/end') {
        const turnNumber = event.data?.turn;
        const key = `${sessionId}#${String(turnNumber ?? event.seq ?? Date.now())}`;
        if (observedTurns.has(key)) return;
        observedTurns.set(key, Date.now());
        if (observedTurns.size > 500) {
          const cutoff = Date.now() - 6 * 60 * 60 * 1000;
          for (const [k, at] of observedTurns) if (at < cutoff) observedTurns.delete(k);
        }
        rememberWorkspace(workspace);
        // Brief settle delay so session persistence/surface finishes committing turn/end.
        const timer = setTimeout(() => {
          void reviewEngine.maybeSchedule({ session, turnNumber, force: false, trigger: 'auto' }).catch((err) => {
            ctx.logger.warn(`dsh-auto-skills: 自动复盘异常：${err instanceof Error ? err.message : String(err)}`);
          });
        }, 350);
        if (typeof timer.unref === 'function') timer.unref();
      }
    } catch (err) {
      ctx.logger.warn(`dsh-auto-skills: session/event 处理异常（已忽略）：${err instanceof Error ? err.message : String(err)}`);
    }
  });

  ctx.effect(() => () => {
    reviewEngine.dispose();
    prefetchedMessageIds.clear();
    callNames.clear();
    observedTurns.clear();
    pool.clear();
  });

  const live = getCfg();
  ctx.logger.info(
    `dsh-auto-skills: 已挂载（模式 ${effectiveMode(live)}；目录 ${live.dataDir}；`
    + `复盘阈值 ${live.minToolCalls}；预取上限 ${live.prefetchLimit}；查重阈值 ${live.dedupeThreshold}）`,
  );
}
