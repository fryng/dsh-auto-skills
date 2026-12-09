/**
 * Human-facing slash command `/autoskills` (read-only status + recent reviews).
 */

const MAX_REPLY_CHARS = 4000;

export function registerCommands({ ctx, getCfg, storeFor }) {
  const prefix = getCfg()?.toolPrefix ?? '';
  const disposer = ctx.commands.register({
    name: `${prefix}autoskills`,
    description: '查看当前工作区的自动技能库概况与最近复盘记录（只读）',
    input: { hint: '[记录条数，缺省 8]' },
    handler: (invocation) => runStatus({ invocation, getCfg, storeFor }),
  });
  return () => {
    try { disposer(); } catch { /* ignore */ }
  };
}

function runStatus({ invocation, getCfg, storeFor }) {
  const header = invocation?.agent?.session?.header;
  const workspace = typeof header?.cwd === 'string' && header.cwd !== '' ? header.cwd : undefined;
  if (workspace === undefined) {
    return { kind: 'error', text: '无法确定当前会话的工作区路径。' };
  }
  const store = storeFor(workspace);
  if (store === undefined) {
    return { kind: 'error', text: `工作区 ${workspace} 的自动技能库不可用。` };
  }
  const cfg = getCfg();
  const ov = store.overview();
  const sessionId = typeof header?.id === 'string' ? header.id : '';
  const counter = sessionId ? store.getSessionToolCount(sessionId) : 0;

  const lines = [
    `自动技能目录：${ov.root_dir}`,
    `模式：${cfg.enabled ? cfg.mode : 'off'} · 复盘阈值：${cfg.minToolCalls === 0 ? '仅自主沉淀' : `${counter}/${cfg.minToolCalls}`} · 预取上限：${cfg.prefetchLimit} · 查重阈值：${cfg.dedupeThreshold}`,
    `技能统计：共 ${ov.total} 个（生效 ${ov.active} / 已归档 ${ov.deprecated}）`,
  ];

  if (ov.names.length > 0) {
    lines.push(`技能列表：${ov.names.slice(0, 20).join(', ')}${ov.names.length > 20 ? ` … 等 ${ov.names.length} 个` : ''}`);
  }

  const rawLimit = Number.parseInt(String(invocation?.input ?? invocation?.args ?? '').trim(), 10);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 0 ? Math.min(30, rawLimit) : 8;
  if (limit > 0) {
    const runs = store.listRuns(limit);
    lines.push('');
    if (runs.length === 0) {
      lines.push('暂无自动复盘记录。');
    } else {
      lines.push(`最近 ${runs.length} 条复盘记录：`);
      for (const run of runs) {
        const when = typeof run.at === 'string' ? run.at.replace('T', ' ').slice(0, 19) : '—';
        const skillsText = Array.isArray(run.skills) && run.skills.length > 0
          ? ` [${run.skills.map((s) => `${s.action}:${s.name}`).join(', ')}]`
          : '';
        lines.push(`- ${when}  [${run.status}] (${run.toolCount ?? 0} tools, ${run.durationMs ?? 0}ms)${skillsText} ${run.reason ?? ''}`.trim());
      }
    }
  }

  const text = lines.join('\n');
  return { kind: 'ok', text: text.length <= MAX_REPLY_CHARS ? text : `${text.slice(0, MAX_REPLY_CHARS - 1)}…` };
}
