/**
 * Host half of the Auto-Skills Settings UI: same-origin authenticated JSON routes.
 *
 * Mirrors `dsh-memory/src/host-routes.js` security model for DSH 0.2.2+:
 * every route is registered with `kind: 'exact'` under `/api/dsh-auto-skills/*`
 * and calls `connection.requestRejection(req)` directly.
 *
 * Browsing workspaces NEVER creates `.dsh/auto-skills/` on disk.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CONFIG_DEFAULTS, dshHome, knownWorkspacesPath } from './config.js';
import { AUTO_SKILL_STATUS_DEPRECATED, isInside, validateAutoSkillName } from './store/auto-store.js';
import { readService } from './review.js';

export const AUTO_SKILLS_API_PREFIX = '/api/dsh-auto-skills';
const BODY_LIMIT = 2 * 1024 * 1024;

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) {
      req.destroy();
      return undefined;
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function writeJson(res, status, body) {
  if (res.headersSent) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

function fail(res, status, error) {
  writeJson(res, status, { ok: false, error: String(error) });
}

function basenameOf(p) {
  const parts = String(p).split(/[\\/]+/).filter(Boolean);
  return parts.length === 0 ? String(p) : parts[parts.length - 1];
}

/** Remember workspaces that have used auto-skills (for workspace dropdown resilience). */
export function rememberWorkspace(workspacePath) {
  if (typeof workspacePath !== 'string' || !path.isAbsolute(workspacePath)) return;
  const file = knownWorkspacesPath();
  const normalized = path.resolve(workspacePath);
  let list = [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    list = [];
  }
  const key = normalized.toLowerCase();
  const next = [
    { path: normalized, updatedAt: new Date().toISOString() },
    ...list.filter((e) => typeof e?.path === 'string' && e.path.toLowerCase() !== key),
  ].slice(0, 60);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    renameSync(tmp, file);
  } catch {
    // best effort
  }
}

function readKnownWorkspaces() {
  try {
    const parsed = JSON.parse(readFileSync(knownWorkspacesPath(), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e) => typeof e?.path === 'string' && path.isAbsolute(e.path))
      .map((e) => ({ path: path.resolve(e.path), title: basenameOf(e.path), updatedAt: String(e.updatedAt ?? '') }));
  } catch {
    return [];
  }
}

function readRegisteredWorkspacesFromDisk() {
  try {
    const parsed = JSON.parse(readFileSync(path.join(dshHome(), 'storages', 'workspace.json'), 'utf8'));
    const table = parsed?.tables?.workspaces;
    const rows = Array.isArray(table) ? table : (table && typeof table === 'object' ? Object.values(table) : []);
    return rows
      .filter((r) => typeof r?.path === 'string' && path.isAbsolute(r.path.trim()))
      .map((r) => {
        const resolved = path.resolve(r.path.trim());
        return {
          id: typeof r.id === 'string' ? r.id : resolved,
          path: resolved,
          title: typeof r.title === 'string' && r.title.trim() !== '' ? r.title.trim() : basenameOf(resolved),
          updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
        };
      });
  } catch {
    return [];
  }
}

/**
 * Aggregate workspaces from:
 *   1. Host `workspaceRegistry` service (authoritative)
 *   2. `<DSH_HOME>/storages/workspace.json` fallback
 *   3. Known auto-skills history + already-opened stores + live sessions
 */
export function listManagedWorkspaces(ctx, openedStores) {
  const out = [];
  const byKey = new Map();
  const push = (rawPath, title, id, updatedAt = '') => {
    if (typeof rawPath !== 'string' || rawPath.trim() === '' || !path.isAbsolute(rawPath)) return;
    const normalized = path.resolve(rawPath);
    const key = normalized.toLowerCase();
    const existing = byKey.get(key);
    if (existing !== undefined) {
      if (existing.title === existing.path && title) existing.title = title;
      if (!existing.updatedAt && updatedAt) existing.updatedAt = updatedAt;
      return;
    }
    const entry = {
      id: typeof id === 'string' && id !== '' ? id : normalized,
      title: typeof title === 'string' && title.trim() !== '' ? title.trim() : basenameOf(normalized),
      path: normalized,
      updatedAt: typeof updatedAt === 'string' ? updatedAt : '',
    };
    byKey.set(key, entry);
    out.push(entry);
  };

  const registry = readService(ctx, 'workspaceRegistry');
  if (registry !== undefined && typeof registry.list === 'function') {
    for (const ws of registry.list()) push(ws?.path, ws?.title, ws?.id, ws?.updatedAt);
  }
  for (const ws of readRegisteredWorkspacesFromDisk()) push(ws.path, ws.title, ws.id, ws.updatedAt);
  for (const ws of readKnownWorkspaces()) push(ws.path, ws.title, undefined, ws.updatedAt);
  if (openedStores) {
    for (const p of openedStores.keys()) push(p, basenameOf(p), undefined, '');
  }
  const sessions = readService(ctx, 'sessions');
  if (sessions !== undefined && typeof sessions.list === 'function') {
    for (const s of sessions.list()) push(s?.header?.cwd, s?.header?.title, undefined, s?.header?.updatedAt);
  }
  return out;
}

async function listModelDirectory(ctx) {
  const llm = readService(ctx, 'llm');
  if (llm === undefined || typeof llm.listProviders !== 'function') return [];
  const providers = [];
  for (const provider of llm.listProviders()) {
    const id = String(provider?.id ?? '');
    if (id === '') continue;
    let models = [];
    try {
      models = (await llm.listModels?.(id)) ?? [];
    } catch {
      models = [];
    }
    providers.push({
      provider: id,
      label: String(provider?.name ?? id),
      models: models
        .map((m) => ({ id: String(m?.id ?? m?.model ?? ''), name: String(m?.name ?? m?.id ?? m?.model ?? '') }))
        .filter((m) => m.id !== ''),
    });
  }
  return providers;
}

function serializeSkillRow(entry) {
  return {
    name: entry.name,
    description: entry.description ?? '',
    triggers: Array.isArray(entry.triggers) ? entry.triggers : [],
    tags: Array.isArray(entry.tags) ? entry.tags : [],
    status: entry.status === AUTO_SKILL_STATUS_DEPRECATED ? AUTO_SKILL_STATUS_DEPRECATED : 'active',
    supersededBy: entry.superseded_by ?? '',
    createdAt: entry.created_at ?? '',
    updatedAt: entry.updated_at ?? '',
    path: entry.path,
    relativePath: entry.relativePath,
    headings: Array.isArray(entry.headings) ? entry.headings : [],
    stats: {
      prefetchHits: Number(entry.stats?.prefetch_hits ?? 0) || 0,
      loadCount: Number(entry.stats?.load_count ?? 0) || 0,
      lastUsedAt: entry.stats?.last_used_at ?? '',
      revision: Number(entry.stats?.revision ?? 1) || 1,
    },
  };
}

/**
 * Register all `/api/dsh-auto-skills/*` routes and return a single disposer.
 */
export function registerHostRoutes({ webCtx, ctx, runtimeConfig, storeFor, openedStores, reviewEngine, logger }) {
  const connection = readService(ctx, 'connection');
  const releases = [];

  const guard = (req, res) => {
    if (connection === undefined || typeof connection.requestRejection !== 'function') {
      fail(res, 503, '自动技能管理：本进程没有 connection 服务，无法校验请求来源');
      return false;
    }
    const rejection = connection.requestRejection(req);
    if (rejection !== undefined) {
      fail(res, rejection, rejection === 401 ? 'unauthorized' : 'forbidden');
      return false;
    }
    return true;
  };

  const resolveWorkspace = (body, res) => {
    const requested = typeof body?.path === 'string' ? body.path.trim() : '';
    const workspaces = listManagedWorkspaces(ctx, openedStores());
    const found = workspaces.find((w) => w.path === requested || w.path.toLowerCase() === requested.toLowerCase());
    if (found === undefined) {
      fail(res, 404, '自动技能管理：未知的工作区');
      return undefined;
    }
    return found;
  };

  const route = (suffix, handler) => {
    releases.push(
      webCtx.webServer.register({
        kind: 'exact',
        path: `${AUTO_SKILLS_API_PREFIX}${suffix}`,
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          const body = await readJson(req);
          if (body === undefined) return fail(res, 400, '请求体必须是合法 JSON（且小于 2 MiB）');
          try {
            await handler(body, res);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            logger?.warn?.(`dsh-auto-skills: ${suffix} 失败 —— ${msg}`);
            fail(res, 500, msg);
          }
        },
      }),
    );
  };

  // 1. Get config + models
  route('/config', async (_body, res) => {
    const providers = await listModelDirectory(ctx);
    writeJson(res, 200, {
      ok: true,
      config: runtimeConfig.get(),
      defaults: CONFIG_DEFAULTS,
      configPath: runtimeConfig.filePath,
      providers,
    });
  });

  // 2. Save config (hot-applied immediately)
  route('/config/save', async (body, res) => {
    const patch = body?.patch && typeof body.patch === 'object' ? body.patch : body;
    const saved = runtimeConfig.save(patch);
    // Sync dedupeThreshold into already-opened workspace stores
    for (const store of openedStores().values()) {
      store.setDedupeThreshold(saved.dedupeThreshold);
    }
    writeJson(res, 200, { ok: true, config: saved });
  });

  // 3. List workspaces with auto-skill counts (read-only, never materializes dirs)
  route('/workspaces', async (_body, res) => {
    const cfg = runtimeConfig.get();
    const items = listManagedWorkspaces(ctx, openedStores()).map((ws) => {
      const rootDir = path.join(ws.path, cfg.dataDir);
      if (!existsSync(rootDir)) {
        return {
          id: ws.id,
          title: ws.title,
          path: ws.path,
          exists: false,
          active: 0,
          archived: 0,
          total: 0,
        };
      }
      const store = storeFor(ws.path);
      const ov = store ? store.overview() : { active: 0, deprecated: 0, total: 0 };
      return {
        id: ws.id,
        title: ws.title,
        path: ws.path,
        exists: true,
        active: ov.active,
        archived: ov.deprecated,
        total: ov.total,
      };
    });
    writeJson(res, 200, { ok: true, dataDir: cfg.dataDir, items });
  });

  // 4. List skills & recent runs for one workspace (with status/query/tag filters)
  route('/skills', async (body, res) => {
    const ws = resolveWorkspace(body, res);
    if (ws === undefined) return;
    const cfg = runtimeConfig.get();
    const rootDir = path.join(ws.path, cfg.dataDir);
    if (!existsSync(rootDir)) {
      writeJson(res, 200, {
        ok: true,
        exists: false,
        rootDir,
        items: [],
        stats: { total: 0, active: 0, archived: 0, tags: [] },
        runs: [],
        busy: reviewEngine.isBusy(ws.path),
      });
      return;
    }

    const store = storeFor(ws.path);
    const allEntries = store.list(true);
    const tagCounts = new Map();
    let activeCount = 0;
    let archivedCount = 0;
    for (const e of allEntries) {
      if (e.status === AUTO_SKILL_STATUS_DEPRECATED) archivedCount += 1;
      else activeCount += 1;
      for (const tg of e.tags ?? []) {
        tagCounts.set(tg, (tagCounts.get(tg) ?? 0) + 1);
      }
    }

    const statusFilter = typeof body.status === 'string' ? body.status : 'active';
    const tagFilter = typeof body.tag === 'string' ? body.tag.trim().toLowerCase() : '';
    const query = typeof body.query === 'string' ? body.query.trim() : '';

    let rows;
    if (query !== '') {
      const hits = store.search({
        text: query,
        tag: tagFilter,
        limit: 200,
        includeDeprecated: statusFilter !== 'active',
      });
      const entryByName = new Map(allEntries.map((e) => [e.name, e]));
      rows = hits
        .map((h) => {
          const entry = entryByName.get(h.name);
          if (!entry) return null;
          if (statusFilter === 'archived' && entry.status !== AUTO_SKILL_STATUS_DEPRECATED) return null;
          if (statusFilter === 'active' && entry.status === AUTO_SKILL_STATUS_DEPRECATED) return null;
          return { ...serializeSkillRow(entry), score: h.score, matchedTriggers: h.matched_triggers ?? [] };
        })
        .filter(Boolean);
    } else {
      rows = allEntries
        .filter((e) => {
          if (statusFilter === 'active' && e.status === AUTO_SKILL_STATUS_DEPRECATED) return false;
          if (statusFilter === 'archived' && e.status !== AUTO_SKILL_STATUS_DEPRECATED) return false;
          if (tagFilter !== '' && !(e.tags ?? []).some((t) => t.toLowerCase() === tagFilter)) return false;
          return true;
        })
        .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')) || a.name.localeCompare(b.name))
        .map(serializeSkillRow);
    }

    const tags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 30)
      .map(([name, count]) => ({ name, count }));

    writeJson(res, 200, {
      ok: true,
      exists: true,
      rootDir,
      items: rows,
      stats: { total: allEntries.length, active: activeCount, archived: archivedCount, tags },
      runs: store.listRuns(30),
      busy: reviewEngine.isBusy(ws.path),
    });
  });

  // 5. Read one skill for viewing / editing
  route('/skill/read', async (body, res) => {
    const ws = resolveWorkspace(body, res);
    if (ws === undefined) return;
    const store = storeFor(ws.path);
    const data = store.readForEditor(body?.name);
    writeJson(res, 200, { ok: true, skill: data });
  });

  // 6. Save edits (structured fields OR raw SKILL.md)
  route('/skill/write', async (body, res) => {
    const ws = resolveWorkspace(body, res);
    if (ws === undefined) return;
    const store = storeFor(ws.path);
    const expectedRevision = typeof body?.expectedRevision === 'string' ? body.expectedRevision : '';
    let result;
    if (body?.mode === 'raw' && typeof body?.raw === 'string') {
      result = store.saveRaw(body.name, body.raw, expectedRevision);
    } else {
      result = store.saveStructured(
        body?.name,
        {
          description: body?.description,
          triggers: body?.triggers,
          tags: body?.tags,
          body: body?.body,
        },
        expectedRevision,
      );
    }
    writeJson(res, 200, { ok: true, result });
  });

  // 7. Single or multi-select batch archive / restore / delete
  route('/skill/batch', async (body, res) => {
    const ws = resolveWorkspace(body, res);
    if (ws === undefined) return;
    const op = typeof body?.op === 'string' ? body.op.trim().toLowerCase() : '';
    if (!['archive', 'restore', 'delete'].includes(op)) {
      return fail(res, 400, `未知操作：${op}`);
    }
    const names = Array.isArray(body?.names)
      ? body.names
      : (typeof body?.name === 'string' && body.name.trim() !== '' ? [body.name] : []);
    if (names.length === 0) {
      return fail(res, 400, '请至少选择一个技能');
    }
    const store = storeFor(ws.path);
    const outcome = store.batch(op, names, {
      reason: typeof body?.reason === 'string' ? body.reason : undefined,
      permanent: body?.permanent === true,
    });
    writeJson(res, 200, { ok: true, ...outcome });
  });

  // 8. Open workspace auto-skills directory (or specific skill dir) in OS file manager
  route('/skill/open-dir', async (body, res) => {
    const ws = resolveWorkspace(body, res);
    if (ws === undefined) return;
    const cfg = runtimeConfig.get();
    const rootDir = path.join(ws.path, cfg.dataDir);
    let target = rootDir;
    if (typeof body?.name === 'string' && body.name.trim() !== '') {
      const cleanName = validateAutoSkillName(body.name);
      target = path.join(rootDir, cleanName);
    }
    if (!isInside(ws.path, target)) return fail(res, 400, '技能路径越界');
    mkdirSync(target, { recursive: true });
    const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawn(cmd, [target], { detached: true, stdio: 'ignore' });
    child.unref();
    writeJson(res, 200, { ok: true, path: target });
  });

  // 9. Manually trigger a post-turn review on the latest active session of this workspace
  route('/review/trigger', async (body, res) => {
    const ws = resolveWorkspace(body, res);
    if (ws === undefined) return;
    const sessions = readService(ctx, 'sessions');
    const list = typeof sessions?.list === 'function' ? sessions.list() : [];
    const candidates = list.filter(
      (s) => typeof s?.header?.cwd === 'string'
        && path.resolve(s.header.cwd).toLowerCase() === ws.path.toLowerCase()
        && s.header?.origin !== 'subagent',
    );
    const session = candidates[candidates.length - 1];
    if (session === undefined) {
      return fail(res, 404, '当前工作区暂无活跃主会话可供复盘（请先在该工作区完成一轮对话）');
    }
    void reviewEngine.maybeSchedule({ session, force: true, trigger: 'manual' }).catch((err) => {
      logger?.warn?.(`dsh-auto-skills: 手动复盘失败：${err instanceof Error ? err.message : String(err)}`);
    });
    writeJson(res, 200, { ok: true, started: true, sessionId: String(session.id ?? '') });
  });

  return () => {
    for (const release of releases) {
      try { release(); } catch { /* ignore */ }
    }
  };
}
