/**
 * Model-facing auto-skill tools:
 *   - `auto_skill_search`
 *   - `auto_skill_load`
 *   - `auto_skill_manage`
 *
 * Faithfully ported from PowerAgent `pkg/tools/auto_skills.go` and adapted to
 * DSH 0.2.2's lossless-JSON tool contract.
 */
import { AUTO_SKILL_STATUS_DEPRECATED } from './store/auto-store.js';

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    status: { type: 'string', description: 'ok=成功，error=失败' },
    summary: { type: 'string', description: '给模型看的一行结论' },
    text: { type: 'string', description: '详细输出（Markdown / JSON）' },
  },
  required: ['status', 'summary', 'text'],
};

function renderValue(value) {
  const blocks = [{ type: 'text', text: `[${value?.status ?? 'ok'}] ${value?.summary ?? ''}`.trim() }];
  if (typeof value?.text === 'string' && value.text !== '') {
    blocks.push({ type: 'text', text: `\n${value.text}` });
  }
  return blocks;
}

function ok(summary, text = '', extra = undefined) {
  return {
    status: 'ok',
    summary: String(summary),
    text: String(text),
    ...(extra ?? {}),
  };
}

function error(summary, text = '') {
  return { status: 'error', summary: String(summary), text: String(text) };
}

export function isAutoSkillMetaTool(toolName, prefix = '') {
  const bare = prefix && toolName.startsWith(prefix) ? toolName.slice(prefix.length) : toolName;
  return bare === 'auto_skill_search' || bare === 'auto_skill_load' || bare === 'auto_skill_manage';
}

export function scopeOf(exec) {
  const header = exec?.agent?.session?.header ?? {};
  const workspace = typeof header.cwd === 'string' && header.cwd !== '' ? header.cwd : undefined;
  const sessionId = typeof header.id === 'string' ? header.id : undefined;
  return { workspace, sessionId };
}

/**
 * Build JSON schemas usable both for `ctx.tools.register` and for isolated
 * post-turn async review calls.
 */
export function buildToolDefinitions({ getCfg, storeFor, onManageSuccess, logger }) {
  const prefix = getCfg()?.toolPrefix ?? '';
  const searchName = `${prefix}auto_skill_search`;
  const loadName = `${prefix}auto_skill_load`;
  const manageName = `${prefix}auto_skill_manage`;

  const resolveStore = (exec) => {
    const scope = scopeOf(exec);
    if (scope.workspace === undefined) {
      return { err: error('无法确定当前工作区（session.header.cwd 缺失），本次调用未执行') };
    }
    const store = storeFor(scope.workspace);
    if (store === undefined) {
      return { err: error(`工作区 ${scope.workspace} 的自动技能库不可用`) };
    }
    return { scope, store, cfg: getCfg() };
  };

  return [
    {
      name: searchName,
      description:
        'Search AI auto-synthesized skills stored in `.dsh/auto-skills/` on demand. '
        + 'User-managed manual skills are listed separately; this tool only searches the auto-skills library so it scales to hundreds of skills without bloating the system prompt. '
        + 'Use when a task may match a previously learned workflow/SOP, or before creating a new auto-skill to check duplicates. '
        + `Returns ranked metadata cards (name, description, triggers, tags, score, load_count). Call ${loadName} to read full SKILL.md.`,
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: {
          query: {
            type: 'string',
            description: 'Natural-language task description, error message, or keywords (supports Chinese and English). May be empty when filtering by tag.',
          },
          tag: {
            type: 'string',
            description: 'Optional tag filter (exact case-insensitive match).',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: 'Maximum number of hits to return (default 8, max 20).',
          },
          include_deprecated: {
            type: 'boolean',
            description: 'Include archived/deprecated auto-skills (default false).',
          },
        },
      },
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => renderValue(value) },
      async execute(args, exec) {
        const ctxRes = resolveStore(exec);
        if (ctxRes.err !== undefined) return ctxRes.err;
        try {
          const limit = Math.min(20, Math.max(1, Number(args?.limit) || 8));
          const hits = ctxRes.store.search({
            text: typeof args?.query === 'string' ? args.query : '',
            tag: typeof args?.tag === 'string' ? args.tag : '',
            limit,
            includeDeprecated: args?.include_deprecated === true,
          });
          if (hits.length === 0) {
            return ok('No matching auto-skills found.', '');
          }
          const json = JSON.stringify(hits, null, 2);
          return ok(
            `Found ${hits.length} matching auto-skill(s). Use ${loadName}(name) to read full instructions.`,
            json,
          );
        } catch (err) {
          return error(`auto_skill_search failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
    },
    {
      name: loadName,
      description:
        'Load the full SKILL.md (or a companion file such as references/guide.md) of an AI auto-skill from `.dsh/auto-skills/` on demand. '
        + `Call this after identifying a relevant auto-skill from Suggested Auto-Skills or ${searchName}. Loading records usage statistics automatically without modifying SKILL.md.`,
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: {
            type: 'string',
            description: 'Exact auto-skill name (directory slug inside .dsh/auto-skills/).',
          },
          file: {
            type: 'string',
            description: 'Optional relative file path inside the skill directory (default: SKILL.md).',
          },
        },
      },
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => renderValue(value) },
      async execute(args, exec) {
        const ctxRes = resolveStore(exec);
        if (ctxRes.err !== undefined) return ctxRes.err;
        const skillName = typeof args?.name === 'string' ? args.name.trim() : '';
        if (skillName === '') return error('name is required');
        try {
          const res = ctxRes.store.load(skillName, typeof args?.file === 'string' ? args.file : '');
          const lines = [`# Auto-Skill: ${res.name} (${res.file})`];
          if (res.metadata.description) lines.push(`Description: ${res.metadata.description}`);
          if (res.metadata.triggers.length > 0) lines.push(`Triggers: ${res.metadata.triggers.join(', ')}`);
          if (res.metadata.tags.length > 0) lines.push(`Tags: ${res.metadata.tags.join(', ')}`);
          if (res.metadata.status === AUTO_SKILL_STATUS_DEPRECATED) {
            lines.push(`Status: DEPRECATED${res.metadata.superseded_by ? ` (superseded by: ${res.metadata.superseded_by})` : ''}`);
          }
          if (res.extra_files.length > 0) lines.push(`Companion files: ${res.extra_files.join(', ')}`);
          lines.push('', '---', '', res.content);
          return ok(`Loaded auto-skill "${res.name}" (${res.file})`, lines.join('\n'));
        } catch (err) {
          return error(err instanceof Error ? err.message : String(err));
        }
      },
    },
    {
      name: manageName,
      description:
        'Create, patch, update, or deprecate AI auto-synthesized skills strictly inside `.dsh/auto-skills/`. '
        + 'User-managed manual skills are READ-ONLY and cannot be modified by this tool.\n'
        + 'ACTIONS:\n'
        + '- create: create a new auto-skill. Requires name, description, at least 2 triggers, and content. Runs an automatic two-way duplicate check against manual and auto skills.\n'
        + '- patch: targeted edit of an existing auto-skill (replace old_text with new_text, or append new_text, and/or merge triggers/tags/description). Preferred for incremental improvements; auto-backs up prior version.\n'
        + '- update: replace full body/metadata of an existing auto-skill (and reactivate if deprecated); auto-backs up prior version.\n'
        + '- deprecate: soft-archive an outdated auto-skill (hides from default prefetch/search while keeping it recoverable).\n'
        + '- status: return an overview of `.dsh/auto-skills/` without changing files.\n'
        + `DISCIPLINE: Only capture genuinely reusable procedures/SOPs. Always call ${searchName} before creating a new skill.`,
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: ['create', 'patch', 'update', 'deprecate', 'status'],
            description: 'create | patch | update | deprecate | status',
          },
          name: {
            type: 'string',
            description: "Skill slug (e.g. 'fix-windows-cgo-build'). Required for all actions except status.",
          },
          description: {
            type: 'string',
            description: 'Concise one-line summary of when and why to use this skill. Required for create.',
          },
          triggers: {
            type: 'array',
            items: { type: 'string' },
            description: 'Concrete trigger phrases, error signatures, or user intents (at least 2 required for create; merged on patch).',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: "Optional domain tags (e.g. ['node', 'windows', 'build']). Merged on patch.",
          },
          content: {
            type: 'string',
            description: 'Markdown body without YAML frontmatter (When to Use, Steps, Tips/Error Recovery). Required for create; used by update.',
          },
          old_text: {
            type: 'string',
            description: "Exact existing text snippet to replace when action='patch'.",
          },
          new_text: {
            type: 'string',
            description: "Replacement text (if old_text is set) or text to append (if old_text is empty) when action='patch'.",
          },
          reason: {
            type: 'string',
            description: 'Brief rationale for deprecating or modifying the skill.',
          },
          superseded_by: {
            type: 'string',
            description: "Optional replacement skill name when action='deprecate'.",
          },
          force_create: {
            type: 'boolean',
            description: 'Bypass soft similarity duplicate check on create only when genuinely distinct.',
          },
        },
      },
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => renderValue(value) },
      async execute(args, exec) {
        const ctxRes = resolveStore(exec);
        if (ctxRes.err !== undefined) return ctxRes.err;
        const action = String(args?.action ?? '').trim().toLowerCase();
        if (action === '') return error('action is required: create | patch | update | deprecate | status');
        if (action === 'status') {
          const ov = ctxRes.store.overview();
          return ok(`auto-skills: ${ov.active} active, ${ov.deprecated} archived`, JSON.stringify(ov, null, 2));
        }
        try {
          const cfg = ctxRes.cfg;
          ctxRes.store.setDedupeThreshold(cfg.dedupeThreshold);
          const result = ctxRes.store.manage({
            action,
            name: args?.name,
            description: args?.description,
            triggers: args?.triggers,
            tags: args?.tags,
            content: args?.content,
            old_text: args?.old_text,
            new_text: args?.new_text,
            reason: args?.reason,
            superseded_by: args?.superseded_by,
            force_create: args?.force_create === true,
          });
          if (result.changed && !result.blocked && typeof onManageSuccess === 'function') {
            try {
              onManageSuccess({
                workspace: ctxRes.scope.workspace,
                sessionId: ctxRes.scope.sessionId,
                result,
                args,
              });
            } catch (hookErr) {
              logger?.warn?.(`dsh-auto-skills: onManageSuccess 回调失败：${hookErr instanceof Error ? hookErr.message : String(hookErr)}`);
            }
          }
          return ok(result.message, JSON.stringify(result, null, 2));
        } catch (err) {
          return error(err instanceof Error ? err.message : String(err));
        }
      },
    },
  ];
}
