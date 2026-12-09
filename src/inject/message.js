/**
 * Per-turn on-demand prefetch message builder (`plugin:dsh-auto-skills`).
 *
 * Mirrors PowerAgent `ContextBuilder.appendPrefetchedAutoSkills`:
 * injects lightweight pointers (name, description, matched triggers/tags) into
 * the message stream right before the user's message so the static system
 * prompt stays byte-identical for KV caching.
 */
import { randomUUID } from 'node:crypto';
import { truncateRunes } from '../store/retriever.js';

export const PLUGIN_SOURCE_KIND = 'plugin:dsh-auto-skills';
export const PREFETCH_MARKER = '<!--dsh-auto-skills:prefetch-->';

/**
 * Format prefetched hits into the exact PowerAgent "Suggested Auto-Skills" block.
 * @param {Array<{name: string, description: string, matched_triggers?: string[], tags?: string[]}>} hits
 * @param {string} [prefix]
 */
export function formatPrefetchBlock(hits, prefix = '') {
  if (!Array.isArray(hits) || hits.length === 0) return '';
  const loadTool = `${prefix}auto_skill_load`;
  const lines = [
    PREFETCH_MARKER,
    '## Suggested Auto-Skills',
    `Matched on demand from .dsh/auto-skills/. Call \`${loadTool}(name)\` to read the full SKILL.md before executing if relevant.`,
  ];
  for (const h of hits) {
    let desc = String(h.description ?? '').trim();
    if ([...desc].length > 160) desc = `${truncateRunes(desc, 160)}…`;
    let line = `- **${h.name}**: ${desc}`;
    if (Array.isArray(h.matched_triggers) && h.matched_triggers.length > 0) {
      line += ` (matched triggers: ${h.matched_triggers.join(', ')})`;
    } else if (Array.isArray(h.tags) && h.tags.length > 0) {
      line += ` (tags: ${h.tags.join(', ')})`;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export function createPrefetchMessage(hits, prefix = '') {
  const text = formatPrefetchBlock(hits, prefix);
  if (text === '') return undefined;
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: PLUGIN_SOURCE_KIND,
      plugin: 'dsh-auto-skills',
      form: 'recall',
    },
  };
}
