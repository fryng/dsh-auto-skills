/**
 * Prompt templates faithfully mirrored from PowerAgent:
 *  - Fixed L0 `autoSkillsGuidance` (zero dynamic skill list -> 100% KV cache safe)
 *  - `POST_TURN_SKILL_REVIEW_PROMPT` for cache-preserving self-driven async review
 *  - Legacy single-shot summarizer prompt for `legacy_background` mode
 */

export const AUTO_SKILLS_GUIDE_EN = `# Auto-Skills (On-Demand)

In addition to user-managed manual skills, you maintain a separate library of AI-synthesized skills in workspace \`.dsh/auto-skills/\` loaded strictly on demand:
- **Use**: If injected context includes "Suggested Auto-Skills", review them first and call \`auto_skill_load(name)\` to read full instructions before acting. When no suggestion appears for a reusable domain/troubleshooting task, call \`auto_skill_search(query)\` to check if you have solved it before.
- **Create / Update**: When the user corrects your workflow or you complete a reusable multi-step procedure / diagnostic SOP, capture or refine it via \`auto_skill_manage\` (\`create\` | \`patch\` | \`update\` | \`deprecate\`) after calling \`auto_skill_search\` to check duplicates. Keep static environment facts or point-in-time incident snapshots out of skills, and put reusable step-by-step procedures in \`.dsh/auto-skills/\`.
- **Isolation**: User-managed manual skills (\`.dsh/skills/\`, \`.agents/skills/\`, \`~/.dsh/skills/\`) are read-only; \`auto_skill_manage\` only operates on \`.dsh/auto-skills/\`.`;

export const AUTO_SKILLS_GUIDE_ZH = `# 自动技能库（按需加载）

除用户手动维护的常驻技能外，你在当前工作区的 \`.dsh/auto-skills/\` 目录维护一套**按需加载**的 AI 自动沉淀技能库：
- **使用**：若上下文中出现「Suggested Auto-Skills」，优先查看并调用 \`auto_skill_load(name)\` 读取完整步骤后再行动；面对可复用的排错、构建或领域流程但未出现建议时，可主动调用 \`auto_skill_search(query)\` 检索过往经验。
- **沉淀 / 演进**：当用户纠正了你的做法，或你完成了一个多步骤、可复用的诊断 SOP / 命令配方 / 排错流程时，先调用 \`auto_skill_search\` 查重，再通过 \`auto_skill_manage\`（\`create\` | \`patch\` | \`update\` | \`deprecate\`）新建或增量修补自动技能。不要把一次性问答或瞬时状态快照写进技能。
- **严格隔离**：用户手动技能（\`.dsh/skills/\`、\`.agents/skills/\`、\`~/.dsh/skills/\`）完全只读；\`auto_skill_manage\` 仅操作 \`.dsh/auto-skills/\`。`;

/**
 * Exact post-turn review prompt from PowerAgent `pkg/agent/auto_skill_review.go`.
 */
export function buildPostTurnReviewPrompt(prefix = '') {
  const s = `${prefix}auto_skill_search`;
  const l = `${prefix}auto_skill_load`;
  const m = `${prefix}auto_skill_manage`;
  return `[Internal Post-Turn Auto-Skill Review — Not Shown to User]
The user's reply has already been delivered. Review the completed workflow above and decide whether to synthesize or refine a reusable skill in .dsh/auto-skills/:

1. **What belongs in .dsh/auto-skills/**: Reusable multi-step procedures, diagnostic SOPs, verification checklists, command recipes, or user-corrected workflows that will save investigation steps in future sessions (extract ONLY the generalizable step-by-step procedure, not point-in-time snapshots).
2. **What to skip**: One-off questions, simple file edits, pure transient upstream quota/outage checks with no reusable diagnostic method, or workflows already covered by an existing manual/auto skill.
3. **Strict tool boundary**: You may ONLY call ${s}, ${l}, and ${m}. Do NOT call bash, pwsh, read_file, write_file, edit_file, memory tools, or any other tool.
4. **Action**:
   - If worth saving/updating: call ${s} first to avoid duplicates, then call ${m} (prefer patch/update over create; create requires at least 2 concrete triggers), and finish with one concise Chinese line summarizing what was saved.
   - If NOT worth saving: do NOT call ${m}; reply immediately with a single line starting with "SKIP: " followed by a concise Chinese reason (≤28 chars, e.g. "SKIP: 属一次性状态确认，无通用新流程").`;
}

export const LEGACY_SYSTEM_PROMPT = [
  'You are an auto-skill synthesis assistant. After a completed task turn, decide whether to create or update a reusable skill in `.dsh/auto-skills/` or skip.',
  '',
  'Decision rules:',
  '1. skip: existing manual/auto skill already covers it, or the turn is one-off / read-only / non-reusable.',
  '2. update: an existing auto-skill covers the same workflow and should be refined with new steps, commands, or troubleshooting tips.',
  '3. create: no skill covers this reusable multi-step procedure / diagnostic SOP / command recipe.',
  '',
  'Constraints:',
  '- Never fabricate commands, paths, or flags that did not appear in the turn.',
  '- `name`: lowercase kebab-case slug (<=48 chars), e.g. `fix-windows-cgo-build`.',
  '- `description`: concise one-line summary (<=200 chars).',
  '- `triggers`: array of 2-6 concrete search phrases / error signatures / user intents.',
  '- `tags`: array of 1-5 domain tags.',
  '- `body`: executable Markdown without YAML frontmatter (`## When to Use`, `## Steps`, `## Verification / Troubleshooting`), <=120 lines, matching the conversation language.',
  '',
  'Output ONLY one raw JSON object (no markdown fences, no commentary):',
  '{"action":"create|update|skip","name":"...","description":"...","triggers":["...","..."],"tags":["..."],"body":"...","reason":"..."}',
  'When action is "skip", leave name/description/body empty and triggers/tags as [].',
].join('\n');

export function resolveGuideText(lang, prefix = '') {
  const base = lang === 'en' ? AUTO_SKILLS_GUIDE_EN : AUTO_SKILLS_GUIDE_ZH;
  if (!prefix) return base;
  return base
    .replaceAll('auto_skill_search', `${prefix}auto_skill_search`)
    .replaceAll('auto_skill_load', `${prefix}auto_skill_load`)
    .replaceAll('auto_skill_manage', `${prefix}auto_skill_manage`);
}
