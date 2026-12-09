/**
 * Auto-skill review & synthesis engine.
 *
 * Faithfully mirrors PowerAgent `pkg/agent/auto_skill_nudge.go` and
 * `pkg/agent/auto_skill_review.go` (plus `legacy_background` mode):
 *
 * 1. `self_driven` mode (default):
 *    - Tracks cumulative non-meta tool calls per session (persisted on disk).
 *    - If the main loop proactively calls `auto_skill_manage` with `changed=true`,
 *      resets the counter immediately and records the main-loop synthesis at turn end.
 *    - Otherwise, when a completed non-empty turn ends with `cumTools >= minToolCalls`,
 *      resets the counter and launches a background async review (max 4 iterations,
 *      90s timeout).
 *    - When inheriting the conversation model, clones `session.deriveMessages()`
 *      and forwards the main turn's `tools` schemas to preserve provider KV prefix
 *      caching, while strictly sandboxing execution to `auto_skill_search`,
 *      `auto_skill_load`, and `auto_skill_manage`.
 *
 * 2. `legacy_background` mode:
 *    - Single-shot JSON summarizer over the completed turn transcript, writing
 *      through the same `AutoSkillStore` (2-way dedupe + `.dsh/auto-skills/`).
 */
import { randomUUID } from 'node:crypto';
import { effectiveMode, parseModelSpec } from './config.js';
import { LEGACY_SYSTEM_PROMPT, buildPostTurnReviewPrompt } from './prompts.js';
import { hashContent, normalizeSkillSlug } from './store/auto-store.js';
import { runeLength, truncateRunes } from './store/retriever.js';
import { stripFrontmatter } from './store/yaml.js';
import { buildToolDefinitions, isAutoSkillMetaTool } from './tools.js';

const REVIEW_MAX_ITERATIONS = 4;
const REVIEW_TIMEOUT_MS = 90_000;
const LEGACY_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_CHARS = 32_000;

export function readService(ctx, serviceName) {
  if (ctx === undefined || ctx === null) return undefined;
  try {
    const direct = ctx[serviceName];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    // Undeclared cordis service read throws; fall back to ctx.get(name, false).
  }
  if (typeof ctx.get === 'function') {
    try {
      return ctx.get(serviceName, false);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function oneLine(text, limit = 200) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (value.length <= limit) return value;
  return `${value.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

/**
 * Extract the model route from a live session (`session.requestHeader().config`,
 * falling back to scanning `request/header` events).
 */
export function resolveConversationRoute(session) {
  try {
    const cfg = session?.requestHeader?.()?.config;
    if (typeof cfg?.provider === 'string' && cfg.provider !== '' && typeof cfg?.model === 'string' && cfg.model !== '') {
      return {
        provider: cfg.provider,
        model: cfg.model,
        ...(typeof cfg.reasoningEffort === 'string' && cfg.reasoningEffort !== '' ? { reasoningEffort: cfg.reasoningEffort } : {}),
      };
    }
  } catch {
    // fall through
  }
  const events = readSessionEvents(session);
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev?.type !== 'request/header') continue;
    const cfg = ev.data?.header?.config;
    if (typeof cfg?.provider === 'string' && cfg.provider !== '' && typeof cfg?.model === 'string' && cfg.model !== '') {
      return {
        provider: cfg.provider,
        model: cfg.model,
        ...(typeof cfg.reasoningEffort === 'string' && cfg.reasoningEffort !== '' ? { reasoningEffort: cfg.reasoningEffort } : {}),
      };
    }
  }
  return undefined;
}

export function readSessionEvents(session) {
  try {
    if (typeof session?.ownEvents === 'function') return session.ownEvents();
    if (typeof session?.snapshotEvents === 'function') return session.snapshotEvents();
    if (Array.isArray(session?.events)) return session.events;
  } catch {
    // ignore
  }
  return [];
}

function textOfBlocks(blocks) {
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const b of blocks) {
    if (b?.type === 'text' && typeof b.text === 'string') parts.push(b.text);
  }
  return parts.join('\n').trim();
}

/**
 * Collect turn summary from DSH v4 session events (used for gating & legacy mode).
 */
export function collectTurnSummary(events, turnNumber) {
  const list = [];
  let started = false;
  for (const ev of events) {
    if (ev?.type === 'turn/start' && (turnNumber === undefined || ev.data?.turn === turnNumber)) {
      started = true;
      list.length = 0;
      continue;
    }
    if (!started) continue;
    list.push(ev);
    if (ev?.type === 'turn/end') break;
  }
  if (list.length === 0) return null;

  const toolCalls = [];
  const resultsById = new Map();
  let userText = '';
  let assistantText = '';

  for (const ev of list) {
    if (ev.type === 'user/message') {
      if (ev.data?.source?.kind === 'tool') continue;
      const text = textOfBlocks(ev.data?.content);
      if (text !== '' && userText === '') userText = text;
    } else if (ev.type === 'assistant/message') {
      const blocks = ev.data?.message?.content;
      if (!Array.isArray(blocks)) continue;
      for (const block of blocks) {
        if (block?.type === 'tool-call') {
          toolCalls.push({
            id: block.id,
            name: String(block.name ?? 'unknown'),
            arguments: block.arguments,
          });
        }
      }
      const visible = textOfBlocks(blocks);
      if (visible !== '') assistantText = visible;
    } else if (ev.type === 'tool/code-dispatch-start') {
      toolCalls.push({
        id: ev.data?.subCallId,
        name: String(ev.data?.name ?? 'unknown'),
        arguments: ev.data?.arguments,
      });
    } else if (ev.type === 'tool/result') {
      const msg = ev.data?.message;
      const callId = msg?.toolCallId ?? msg?.source?.callId;
      const isError = msg?.isError === true || ev.data?.error !== undefined;
      const text = textOfBlocks(msg?.content);
      if (callId !== undefined) resultsById.set(callId, { text, isError });
    }
  }

  let errorCount = 0;
  for (const tc of toolCalls) {
    const res = resultsById.get(tc.id);
    tc.isError = res?.isError === true;
    tc.resultText = res?.text ?? '';
    if (tc.isError) errorCount += 1;
  }

  const last = list[list.length - 1];
  const reason = last?.type === 'turn/end' ? (last.data?.reason ?? null) : null;
  const kind = reason?.kind ?? 'completed';
  return {
    turn: list[0]?.type === 'turn/start' ? list[0].data?.turn : turnNumber,
    userText,
    assistantText,
    toolCalls,
    errorCount,
    completed: kind === 'completed',
    emptyResponse: assistantText.trim() === '' && toolCalls.length === 0,
    budgetExhausted: kind === 'max-steps' || kind === 'max-tokens' || kind === 'budget-exhausted',
    reason,
  };
}

/**
 * Exact port of PowerAgent `parseAutoSkillSkipReason`.
 */
export function parseAutoSkillSkipReason(text) {
  const fallback = '评估为一次性任务或现有技能已覆盖';
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return fallback;
  let firstLine = trimmed.split(/\r?\n/)[0].trim();
  for (const prefix of ['SKIP:', 'SKIP：', '跳过:', '跳过：']) {
    if (firstLine.toUpperCase().startsWith(prefix.toUpperCase())) {
      firstLine = firstLine.slice(prefix.length).trim();
      break;
    }
  }
  firstLine = firstLine.replace(/^[`*"'“”‘’。.;；\s]+|[`*"'“”‘’。.;；\s]+$/g, '');
  if (firstLine === '') return fallback;
  if (runeLength(firstLine) > 48) {
    return `${truncateRunes(firstLine, 48)}…`;
  }
  return firstLine;
}

/**
 * Stream one LLM turn, collecting visible text, tool calls, and optional replay state.
 */
async function streamModelStep(ctx, options) {
  const llm = readService(ctx, 'llm');
  if (llm === undefined || typeof llm.stream !== 'function') {
    throw new Error('ctx.llm 不可用，无法执行技能复盘调用');
  }

  let text = '';
  const blocks = [];
  const partialCalls = new Map();
  let finishReason = { kind: 'stop' };
  let replayState;

  for await (const chunk of llm.stream(options)) {
    if (!chunk || typeof chunk !== 'object') continue;
    switch (chunk.type) {
      case 'text-delta':
        if (typeof chunk.text === 'string') {
          text += chunk.text;
          if (text.length > MAX_OUTPUT_CHARS) {
            throw new Error(`技能复盘输出超过 ${MAX_OUTPUT_CHARS} 字符，已中止`);
          }
        }
        break;
      case 'tool-call-delta': {
        const idx = chunk.index ?? 0;
        const entry = partialCalls.get(idx) ?? {
          type: 'tool-call',
          id: chunk.id || `call-${randomUUID().slice(0, 8)}`,
          name: '',
          arguments: '',
        };
        if (typeof chunk.id === 'string' && chunk.id !== '') entry.id = chunk.id;
        if (typeof chunk.name === 'string' && chunk.name !== '') entry.name = chunk.name;
        if (typeof chunk.argumentsDelta === 'string') entry.arguments += chunk.argumentsDelta;
        partialCalls.set(idx, entry);
        break;
      }
      case 'block-end':
        if (chunk.block && typeof chunk.block === 'object') {
          blocks.push(chunk.block);
        }
        break;
      case 'finish':
        finishReason = chunk.reason ?? finishReason;
        if (chunk.replayState !== undefined) replayState = chunk.replayState;
        break;
      default:
        break;
    }
  }

  if (finishReason?.kind === 'error' || finishReason?.kind === 'aborted') {
    const failure = finishReason.failure ?? {};
    throw new Error(`模型调用结束于 ${finishReason.kind}${failure.code ? ` (${failure.code})` : ''}: ${oneLine(failure.message ?? '未知错误', 240)}`);
  }

  // Prefer completed `tool-call` blocks from block-end; fall back to accumulated deltas.
  let toolCalls = blocks.filter((b) => b?.type === 'tool-call');
  if (toolCalls.length === 0 && partialCalls.size > 0) {
    toolCalls = [...partialCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => call);
  }

  const contentBlocks = [];
  if (text.trim() !== '') contentBlocks.push({ type: 'text', text });
  for (const tc of toolCalls) {
    contentBlocks.push({
      type: 'tool-call',
      id: tc.id,
      name: tc.name,
      arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
    });
  }

  return { text: text.trim(), toolCalls, contentBlocks, replayState };
}

function buildCompactFallbackContext(turn, workspace) {
  const toolLines = (turn?.toolCalls ?? []).slice(0, 60).map((tc, i) => {
    const argPreview = oneLine(typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? ''), 180);
    return `${i + 1}. ${tc.name}${argPreview ? ` ${argPreview}` : ''}${tc.isError ? ' [ERROR]' : ''}`;
  });
  return [
    `Workspace: ${workspace}`,
    '',
    '## User Request',
    truncateRunes(turn?.userText || '(none)', 1600),
    '',
    '## Tool Calls',
    toolLines.length > 0 ? toolLines.join('\n') : '(none)',
    '',
    '## Final Assistant Reply',
    truncateRunes(turn?.assistantText || '(none)', 2600),
  ].join('\n');
}

function stripCodeFence(text) {
  const trimmed = String(text ?? '').trim();
  const m = /^```[a-zA-Z]*\s*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  return m === null ? trimmed : m[1].trim();
}

function extractJsonObject(text) {
  const cleaned = stripCodeFence(text);
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // scan for balanced JSON object
  }
  const start = cleaned.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(cleaned.slice(start, i + 1));
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Create the review coordinator for the plugin lifecycle.
 */
export function createReviewEngine({ ctx, getCfg, storeFor, logger }) {
  /** Workspaces currently running a background review (never overlap two). */
  const activeWorkspaces = new Set();
  /** AbortControllers for active reviews so teardown cancels cleanly. */
  const aborts = new Set();
  /** Per-session proactive main-loop writes during the current turn. */
  const mainLoopWrites = new Map();

  function recordMainLoopWrite({ sessionId, result, args }) {
    if (!sessionId || !result?.changed || result?.blocked) return;
    const list = mainLoopWrites.get(sessionId) ?? [];
    list.push({
      action: result.action,
      name: result.name,
      path: result.path ?? '',
      reason: typeof args?.reason === 'string' && args.reason.trim() !== '' ? args.reason.trim() : result.message,
    });
    mainLoopWrites.set(sessionId, list);
  }

  function consumeMainLoopWrites(sessionId) {
    if (!sessionId) return [];
    const list = mainLoopWrites.get(sessionId) ?? [];
    mainLoopWrites.delete(sessionId);
    return list;
  }

  /**
   * Run PowerAgent-style self-driven post-turn async review (up to 4 iterations,
   * 90s timeout, strictly sandboxed to `auto_skill_search` / `auto_skill_load` / `auto_skill_manage`).
   */
  async function runSelfDrivenReview({ session, workspace, store, cfg, cumTools, trigger, turn }) {
    const startedAt = Date.now();
    const sessionId = String(session?.id ?? 'unknown');
    const prefix = cfg.toolPrefix ?? '';
    const explicit = parseModelSpec(cfg.model);
    const convRoute = resolveConversationRoute(session);
    const inheritedRoute = convRoute !== undefined;
    const useDedicatedModel = explicit.model !== undefined || explicit.provider !== undefined;

    const route = useDedicatedModel
      ? {
          provider: explicit.provider ?? convRoute?.provider,
          model: explicit.model ?? convRoute?.model,
        }
      : convRoute;

    if (!route?.provider || !route?.model) {
      const record = {
        at: new Date().toISOString(),
        sessionId,
        trigger,
        mode: 'self_driven',
        status: 'skipped',
        toolCount: cumTools,
        reason: '无可用复盘模型（请配置模型或先完成一次对话）',
        skills: [],
        model: '',
        durationMs: 0,
      };
      store.appendRun(record, cfg.keepRuns);
      return record;
    }

    const savedOps = [];
    const reviewToolDefs = buildToolDefinitions({
      getCfg,
      storeFor: () => store,
      onManageSuccess: ({ result, args }) => {
        savedOps.push({
          action: result.action,
          name: result.name,
          path: result.path ?? '',
          reason: typeof args?.reason === 'string' && args.reason.trim() !== '' ? args.reason.trim() : result.message,
        });
      },
      logger,
    });
    const reviewToolMap = new Map(reviewToolDefs.map((t) => [t.name, t]));
    const reviewSchemas = reviewToolDefs.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));

    // Build messages + tool schemas:
    // When inheriting the conversation model and `session.deriveMessages()` is available,
    // keep the exact conversation messages + main turn tool schemas so provider KV prefix
    // cache stays 100% intact (identical to PowerAgent `auto_skill_review.go`).
    let messages;
    let toolsForProvider;
    let systemText;

    const derived = typeof session?.deriveMessages === 'function' ? session.deriveMessages() : [];
    const headerTools = session?.requestHeader?.()?.tools;

    if (!useDedicatedModel && inheritedRoute && Array.isArray(derived) && derived.length > 0) {
      messages = [
        ...derived,
        {
          role: 'user',
          content: [{ type: 'text', text: buildPostTurnReviewPrompt(prefix) }],
        },
      ];
      toolsForProvider = Array.isArray(headerTools) && headerTools.length > 0 ? [...headerTools] : reviewSchemas;
      systemText = undefined;
    } else {
      systemText = 'You are an internal post-turn auto-skill reviewer. Use ONLY auto_skill_search, auto_skill_load, and auto_skill_manage.';
      messages = [
        {
          role: 'user',
          content: [{
            type: 'text',
            text: `${buildCompactFallbackContext(turn, workspace)}\n\n${buildPostTurnReviewPrompt(prefix)}`,
          }],
        },
      ];
      toolsForProvider = reviewSchemas;
    }

    const controller = new AbortController();
    aborts.add(controller);
    const timer = setTimeout(() => controller.abort(new Error('auto-skill review timeout (90s)')), REVIEW_TIMEOUT_MS);
    let lastText = '';

    try {
      for (let iter = 1; iter <= REVIEW_MAX_ITERATIONS; iter += 1) {
        const reqOpts = {
          provider: route.provider,
          model: route.model,
          messages,
          tools: toolsForProvider,
          maxTokens: 4096,
          temperature: 0.2,
          signal: controller.signal,
          ...(systemText !== undefined ? { system: systemText } : {}),
          ...(cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
        };

        const step = await streamModelStep(ctx, reqOpts);
        if (step.text !== '') lastText = step.text;
        if (step.toolCalls.length === 0) break;

        messages = [
          ...messages,
          {
            id: randomUUID(),
            role: 'assistant',
            content: step.contentBlocks,
            source: {
              kind: 'model',
              provider: route.provider,
              model: route.model,
              ...(step.replayState !== undefined ? { replayState: step.replayState } : {}),
            },
          },
        ];

        for (const tc of step.toolCalls) {
          let resultText = '';
          let isError = false;
          if (!isAutoSkillMetaTool(tc.name, prefix)) {
            isError = true;
            resultText = `tool "${tc.name}" is not permitted during post-turn auto-skill review; use only ${prefix}auto_skill_search, ${prefix}auto_skill_load, or ${prefix}auto_skill_manage`;
          } else {
            const toolDef = reviewToolMap.get(tc.name);
            if (!toolDef) {
              isError = true;
              resultText = `unknown auto-skill tool "${tc.name}"`;
            } else {
              let parsedArgs = {};
              try {
                parsedArgs = typeof tc.arguments === 'string' && tc.arguments.trim() !== ''
                  ? JSON.parse(tc.arguments)
                  : (tc.arguments ?? {});
              } catch {
                parsedArgs = {};
              }
              const value = await toolDef.execute(parsedArgs, {
                callId: tc.id,
                name: tc.name,
                arguments: parsedArgs,
                agent: { session: { header: { id: sessionId, cwd: workspace } } },
                signal: controller.signal,
              });
              isError = value?.status === 'error';
              resultText = [value?.summary, value?.text].filter(Boolean).join('\n\n');
            }
          }

          messages.push({
            id: randomUUID(),
            role: 'tool',
            toolCallId: tc.id,
            isError,
            content: [{ type: 'text', text: resultText }],
            source: { kind: 'tool', callId: tc.id },
          });
        }
      }

      const durationMs = Date.now() - startedAt;
      if (savedOps.length > 0) {
        const names = savedOps.map((s) => s.name);
        const reason = `已沉淀技能：${names.join('、')}`;
        const record = {
          at: new Date().toISOString(),
          sessionId,
          trigger,
          mode: 'self_driven',
          status: 'saved',
          toolCount: cumTools,
          reason,
          skills: savedOps,
          model: `${route.provider}/${route.model}`,
          durationMs,
        };
        store.appendRun(record, cfg.keepRuns);
        logger?.info?.(`dsh-auto-skills: 异步技能复盘完成：${reason}（${cumTools} 次工具调用，${durationMs}ms）`);
        return record;
      }

      const reason = parseAutoSkillSkipReason(lastText);
      const record = {
        at: new Date().toISOString(),
        sessionId,
        trigger,
        mode: 'self_driven',
        status: 'skipped',
        toolCount: cumTools,
        reason,
        skills: [],
        model: `${route.provider}/${route.model}`,
        durationMs,
      };
      store.appendRun(record, cfg.keepRuns);
      logger?.info?.(`dsh-auto-skills: 异步技能复盘完成：未新增技能（${reason}，${durationMs}ms）`);
      return record;
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      if (savedOps.length > 0) {
        const names = savedOps.map((s) => s.name);
        const record = {
          at: new Date().toISOString(),
          sessionId,
          trigger,
          mode: 'self_driven',
          status: 'saved',
          toolCount: cumTools,
          reason: `已沉淀技能：${names.join('、')}`,
          skills: savedOps,
          model: `${route.provider}/${route.model}`,
          durationMs,
        };
        store.appendRun(record, cfg.keepRuns);
        return record;
      }
      const errMsg = oneLine(err instanceof Error ? err.message : String(err), 240);
      const record = {
        at: new Date().toISOString(),
        sessionId,
        trigger,
        mode: 'self_driven',
        status: 'error',
        toolCount: cumTools,
        reason: errMsg,
        skills: [],
        model: `${route.provider}/${route.model}`,
        durationMs,
      };
      store.appendRun(record, cfg.keepRuns);
      logger?.warn?.(`dsh-auto-skills: 异步技能复盘失败（${durationMs}ms）：${errMsg}`);
      return record;
    } finally {
      clearTimeout(timer);
      aborts.delete(controller);
    }
  }

  /**
   * Legacy standalone single-shot summarizer (`mode === 'legacy_background'`).
   */
  async function runLegacyReview({ session, workspace, store, cfg, turn, trigger }) {
    const startedAt = Date.now();
    const sessionId = String(session?.id ?? 'unknown');
    const explicit = parseModelSpec(cfg.model);
    const convRoute = resolveConversationRoute(session);
    const route = {
      provider: explicit.provider ?? convRoute?.provider,
      model: explicit.model ?? convRoute?.model,
    };
    if (!route.provider || !route.model) {
      const record = {
        at: new Date().toISOString(),
        sessionId,
        trigger,
        mode: 'legacy_background',
        status: 'skipped',
        toolCount: turn?.toolCalls?.length ?? 0,
        reason: '无可用总结模型',
        skills: [],
        model: '',
        durationMs: 0,
      };
      store.appendRun(record, cfg.keepRuns);
      return record;
    }

    const existing = store.list(false);
    const inventory = existing.length === 0
      ? '(no auto-skills yet)'
      : existing.slice(0, 80).map((s) => `- ${s.name}: ${oneLine(s.description, 160)}`).join('\n');

    const userPrompt = [
      buildCompactFallbackContext(turn, workspace),
      '',
      '## Existing Auto-Skills',
      inventory,
      '',
      'Decide create / update / skip and output ONLY the JSON object.',
    ].join('\n');

    const controller = new AbortController();
    aborts.add(controller);
    const timer = setTimeout(() => controller.abort(new Error('legacy auto-skill timeout')), LEGACY_TIMEOUT_MS);

    try {
      const step = await streamModelStep(ctx, {
        provider: route.provider,
        model: route.model,
        system: LEGACY_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: [{ type: 'text', text: userPrompt }] }],
        maxTokens: 4096,
        temperature: 0.2,
        signal: controller.signal,
        ...(cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
      });
      const parsed = extractJsonObject(step.text);
      const durationMs = Date.now() - startedAt;
      if (parsed === null) {
        const record = {
          at: new Date().toISOString(),
          sessionId,
          trigger,
          mode: 'legacy_background',
          status: 'skipped',
          toolCount: turn?.toolCalls?.length ?? 0,
          reason: '模型输出无法解析为 JSON',
          skills: [],
          model: `${route.provider}/${route.model}`,
          durationMs,
        };
        store.appendRun(record, cfg.keepRuns);
        return record;
      }

      const action = String(parsed.action ?? 'skip').trim().toLowerCase();
      if (action === 'skip') {
        const record = {
          at: new Date().toISOString(),
          sessionId,
          trigger,
          mode: 'legacy_background',
          status: 'skipped',
          toolCount: turn?.toolCalls?.length ?? 0,
          reason: oneLine(parsed.reason || '模型判断无需沉淀', 120),
          skills: [],
          model: `${route.provider}/${route.model}`,
          durationMs,
        };
        store.appendRun(record, cfg.keepRuns);
        return record;
      }

      let name = normalizeSkillSlug(parsed.name) || normalizeSkillSlug(parsed.description);
      if (!name) name = `auto-skill-${hashContent(`${parsed.name}|${parsed.description}`).slice(0, 8)}`;
      const description = oneLine(parsed.description ?? '', 200);
      const triggers = Array.isArray(parsed.triggers) && parsed.triggers.length >= 2
        ? parsed.triggers
        : [name.replace(/-/g, ' '), description.slice(0, 60)].filter(Boolean);
      const tags = Array.isArray(parsed.tags) ? parsed.tags : [];
      const body = stripFrontmatter(String(parsed.body ?? '')).trim();
      const existsAlready = existing.some((s) => s.name === name);
      const resolvedAction = existsAlready ? 'update' : 'create';

      store.setDedupeThreshold(cfg.dedupeThreshold);
      const res = store.manage({
        action: resolvedAction,
        name,
        description,
        triggers,
        tags,
        content: body,
      });

      const record = {
        at: new Date().toISOString(),
        sessionId,
        trigger,
        mode: 'legacy_background',
        status: res.changed && !res.blocked ? 'saved' : 'skipped',
        toolCount: turn?.toolCalls?.length ?? 0,
        reason: res.blocked ? oneLine(res.message, 160) : (oneLine(parsed.reason || res.message, 160)),
        skills: res.changed && !res.blocked ? [{ action: res.action, name: res.name, path: res.path ?? '' }] : [],
        model: `${route.provider}/${route.model}`,
        durationMs,
      };
      store.appendRun(record, cfg.keepRuns);
      return record;
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const record = {
        at: new Date().toISOString(),
        sessionId,
        trigger,
        mode: 'legacy_background',
        status: 'error',
        toolCount: turn?.toolCalls?.length ?? 0,
        reason: oneLine(err instanceof Error ? err.message : String(err), 240),
        skills: [],
        model: `${route.provider}/${route.model}`,
        durationMs,
      };
      store.appendRun(record, cfg.keepRuns);
      return record;
    } finally {
      clearTimeout(timer);
      aborts.delete(controller);
    }
  }

  /**
   * Called after `turn/end` (or manually from the Settings UI with `force: true`).
   */
  async function maybeSchedule({ session, turnNumber, force = false, trigger = 'auto' }) {
    const cfg = getCfg();
    const mode = effectiveMode(cfg);
    if (!force && mode === 'off') return { skipped: 'disabled' };

    const header = session?.header ?? {};
    if (header.origin === 'subagent' || (typeof header.delegationDepth === 'number' && header.delegationDepth > 0)) {
      return { skipped: 'subagent' };
    }
    const workspace = typeof header.cwd === 'string' && header.cwd.trim() !== '' ? header.cwd : undefined;
    if (workspace === undefined) return { skipped: 'no-cwd' };

    const store = storeFor(workspace);
    if (store === undefined) return { skipped: 'no-store' };

    const sessionId = String(session?.id ?? header.id ?? 'unknown');
    const wsKey = workspace.toLowerCase();

    // 1. If main loop proactively wrote skills in this turn, reset counter and record without re-running.
    const proactiveOps = consumeMainLoopWrites(sessionId);
    if (!force && proactiveOps.length > 0) {
      store.resetSessionToolCount(sessionId);
      const names = proactiveOps.map((o) => o.name);
      const record = {
        at: new Date().toISOString(),
        sessionId,
        trigger: 'main_loop',
        mode: 'self_driven',
        status: 'saved',
        toolCount: 0,
        reason: `主循环已主动沉淀 ${proactiveOps.length} 个技能：${names.join('、')}`,
        skills: proactiveOps,
        model: '',
        durationMs: 0,
      };
      store.appendRun(record, cfg.keepRuns);
      logger?.info?.(`dsh-auto-skills: 本轮主循环已主动沉淀技能：${names.join('、')}`);
      return { record };
    }

    const events = readSessionEvents(session);
    const turn = collectTurnSummary(events, turnNumber);
    if (!force && turn !== null && (turn.emptyResponse || turn.budgetExhausted || !turn.completed)) {
      return { skipped: 'turn-ineligible' };
    }

    const effectiveRunMode = mode === 'off' ? 'self_driven' : mode;
    if (effectiveRunMode === 'self_driven') {
      const interval = cfg.minToolCalls;
      const cumTools = store.getSessionToolCount(sessionId);
      if (!force && interval <= 0) return { skipped: 'periodic-disabled' };
      if (!force && cumTools < interval) {
        if ((turn?.toolCalls?.length ?? 0) > 0) {
          logger?.info?.(`dsh-auto-skills: 自动技能累计工具进度 ${cumTools}/${interval}（未达复盘阈值）`);
        }
        return { skipped: 'below-threshold', cumTools, interval };
      }
      if (activeWorkspaces.has(wsKey)) return { skipped: 'busy' };

      store.resetSessionToolCount(sessionId);
      activeWorkspaces.add(wsKey);
      try {
        const record = await runSelfDrivenReview({
          session,
          workspace,
          store,
          cfg,
          cumTools: force ? Math.max(cumTools, turn?.toolCalls?.length ?? 0) : cumTools,
          trigger,
          turn,
        });
        return { record };
      } finally {
        activeWorkspaces.delete(wsKey);
      }
    }

    // legacy_background mode
    const turnToolCount = turn?.toolCalls?.length ?? 0;
    if (!force && (cfg.minToolCalls <= 0 || turnToolCount < cfg.minToolCalls)) {
      return { skipped: 'below-threshold', turnToolCount, interval: cfg.minToolCalls };
    }
    if (activeWorkspaces.has(wsKey)) return { skipped: 'busy' };
    activeWorkspaces.add(wsKey);
    try {
      const record = await runLegacyReview({ session, workspace, store, cfg, turn, trigger });
      return { record };
    } finally {
      activeWorkspaces.delete(wsKey);
    }
  }

  return {
    maybeSchedule,
    recordMainLoopWrite,
    isBusy: (workspace) => (workspace ? activeWorkspaces.has(workspace.toLowerCase()) : activeWorkspaces.size > 0),
    dispose() {
      for (const c of aborts) {
        try { c.abort(new Error('plugin disposed')); } catch { /* ignore */ }
      }
      aborts.clear();
      activeWorkspaces.clear();
      mainLoopWrites.clear();
    },
  };
}
