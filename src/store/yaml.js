/**
 * Zero-dependency YAML frontmatter codec tailored for SKILL.md documents.
 *
 * Handles the exact PowerAgent AutoSkillMetadata schema:
 *   name, description, triggers (string[]), tags (string[]), status,
 *   superseded_by, created_at, updated_at
 * plus graceful fallback for manual SKILL.md files with arbitrary frontmatter.
 */

const FRONTMATTER_RE = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function unquoteScalar(raw) {
  const value = String(raw ?? '').trim();
  if (value === '' || value === 'null' || value === '~') return '';
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function parseInlineArray(raw) {
  const inner = raw.slice(1, -1).trim();
  if (inner === '') return [];
  const items = [];
  let buf = '';
  let quote = '';
  let escaped = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote !== '') {
      if (escaped) {
        buf += ch;
        escaped = false;
      } else if (quote === '"' && ch === '\\') {
        buf += ch;
        escaped = true;
      } else if (ch === quote) {
        buf += ch;
        quote = '';
      } else {
        buf += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === ',') {
      const item = unquoteScalar(buf);
      if (item !== '') items.push(item);
      buf = '';
    } else {
      buf += ch;
    }
  }
  const tail = unquoteScalar(buf);
  if (tail !== '') items.push(tail);
  return items;
}

/**
 * Parse a simple YAML mapping block (top-level keys, scalar values, folded/literal blocks,
 * inline arrays `[a, b]`, and block lists `- item`).
 * @param {string} yamlText
 * @returns {Record<string, string | string[]>}
 */
export function parseFrontmatterYaml(yamlText) {
  const lines = String(yamlText ?? '').split(/\r?\n/);
  const result = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    const field = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (field === null) {
      i += 1;
      continue;
    }
    const key = field[1];
    const rest = field[2].trim();

    // Block scalar (| or >)
    if (/^[|>][+-]?\d*$/.test(rest)) {
      const style = rest[0];
      const blockLines = [];
      i += 1;
      let baseIndent = -1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (nextLine.trim() === '') {
          blockLines.push('');
          i += 1;
          continue;
        }
        const indent = nextLine.match(/^[ \t]*/)?.[0].length ?? 0;
        if (indent === 0) break;
        if (baseIndent === -1) baseIndent = indent;
        blockLines.push(nextLine.slice(Math.min(baseIndent, indent)));
        i += 1;
      }
      while (blockLines.length > 0 && blockLines[blockLines.length - 1] === '') blockLines.pop();
      result[key] = style === '>' ? blockLines.join(' ').trim() : blockLines.join('\n').trim();
      continue;
    }

    // Inline array
    if (rest.startsWith('[') && rest.endsWith(']')) {
      result[key] = parseInlineArray(rest);
      i += 1;
      continue;
    }

    // Empty value: may precede a YAML block sequence (`  - item`)
    if (rest === '') {
      const list = [];
      let j = i + 1;
      let sawList = false;
      while (j < lines.length) {
        const nextLine = lines[j];
        const nextTrimmed = nextLine.trim();
        if (nextTrimmed === '' || nextTrimmed.startsWith('#')) {
          j += 1;
          continue;
        }
        const itemMatch = /^[ \t]+-[ \t]+(.*)$/.exec(nextLine);
        if (itemMatch !== null) {
          sawList = true;
          const item = unquoteScalar(itemMatch[1]);
          if (item !== '') list.push(item);
          j += 1;
          continue;
        }
        break;
      }
      if (sawList) {
        result[key] = list;
        i = j;
      } else {
        result[key] = '';
        i += 1;
      }
      continue;
    }

    // Regular scalar
    result[key] = unquoteScalar(rest);
    i += 1;
  }
  return result;
}

/**
 * Format a YAML scalar safely. Quotes whenever the scalar contains special YAML
 * characters, leading/trailing whitespace, or could be parsed as boolean/number.
 */
function formatYamlScalar(value) {
  const s = String(value ?? '');
  if (s === '') return '""';
  const safePlain = /^[A-Za-z0-9_./@-][A-Za-z0-9_./@ -]*[A-Za-z0-9_./@-]$|^[A-Za-z0-9_./@-]$/.test(s)
    && !/^(true|false|null|yes|no|on|off|~)$/i.test(s)
    && !/^[+-]?\d+(\.\d+)?$/.test(s)
    && !s.includes(': ')
    && !s.includes(' #');
  return safePlain ? s : JSON.stringify(s);
}

/**
 * Extract frontmatter object and body text from a SKILL.md document.
 */
export function splitSkillDocument(raw) {
  const text = String(raw ?? '');
  const match = FRONTMATTER_RE.exec(text);
  if (match === null) {
    return { hasFrontmatter: false, fields: {}, body: text.trim() };
  }
  const fields = parseFrontmatterYaml(match[1]);
  const body = text.slice(match[0].length).trim();
  return { hasFrontmatter: true, fields, body };
}

/**
 * Strip YAML frontmatter if present.
 */
export function stripFrontmatter(raw) {
  const text = String(raw ?? '');
  const match = FRONTMATTER_RE.exec(text);
  return match === null ? text : text.slice(match[0].length);
}

/**
 * Render an AutoSkill SKILL.md document in the exact PowerAgent frontmatter layout.
 */
export function renderAutoSkillDocument(meta, body) {
  const lines = ['---'];
  lines.push(`name: ${formatYamlScalar(meta.name)}`);
  lines.push(`description: ${formatYamlScalar(meta.description ?? '')}`);
  if (Array.isArray(meta.triggers) && meta.triggers.length > 0) {
    lines.push('triggers:');
    for (const trigger of meta.triggers) {
      lines.push(`  - ${formatYamlScalar(trigger)}`);
    }
  }
  if (Array.isArray(meta.tags) && meta.tags.length > 0) {
    lines.push('tags:');
    for (const tag of meta.tags) {
      lines.push(`  - ${formatYamlScalar(tag)}`);
    }
  }
  lines.push(`status: ${formatYamlScalar(meta.status === 'deprecated' ? 'deprecated' : 'active')}`);
  if (typeof meta.superseded_by === 'string' && meta.superseded_by.trim() !== '') {
    lines.push(`superseded_by: ${formatYamlScalar(meta.superseded_by.trim())}`);
  }
  if (typeof meta.created_at === 'string' && meta.created_at.trim() !== '') {
    lines.push(`created_at: ${formatYamlScalar(meta.created_at.trim())}`);
  }
  if (typeof meta.updated_at === 'string' && meta.updated_at.trim() !== '') {
    lines.push(`updated_at: ${formatYamlScalar(meta.updated_at.trim())}`);
  }
  lines.push('---', '');
  lines.push(String(body ?? '').trim(), '');
  return lines.join('\n');
}
