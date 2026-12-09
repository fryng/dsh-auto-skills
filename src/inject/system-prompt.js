/**
 * Fixed L0 system-prompt section for dsh-auto-skills.
 *
 * Byte-stable across the entire process lifetime: zero dynamic skill listings,
 * zero timestamps or counts. Mutating `.dsh/auto-skills/` never invalidates
 * the provider's prompt KV cache prefix.
 */
import { resolveGuideText } from '../prompts.js';

export const SECTION_NAME = 'dsh-auto-skills-guide';
export const SECTION_ORDER = 1010;

export function registerSystemGuide(ctx, lang, toolPrefix = '') {
  const text = resolveGuideText(lang, toolPrefix);
  return ctx.systemPrompt.section({
    name: SECTION_NAME,
    order: SECTION_ORDER,
    text,
  });
}
