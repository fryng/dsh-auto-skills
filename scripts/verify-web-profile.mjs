/**
 * Verify dsh-auto-skills mounts inside the REAL DSH `web` profile (resolves the
 * active managed DSH runtime e.g. 0.2.2-rc.5 first, falling back to local node_modules):
 *  - 3 tools registered (`auto_skill_search`, `auto_skill_load`, `auto_skill_manage`)
 *  - Fixed system-prompt section `dsh-auto-skills-guide` present
 *  - Browser client bundle entered `__DSH_BOOT__`
 *  - `/api/dsh-auto-skills/*` rejects unauthenticated calls and answers authenticated ones
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AUTO_SKILLS_API_PREFIX } from '../src/host-routes.js';

function resolveActiveDshModulesDir() {
  const appData = process.platform === 'win32'
    ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
    : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
  const statePath = path.join(appData, 'dsh-desktop', 'dsh-runtime', 'state.json');
  if (existsSync(statePath)) {
    try {
      const state = JSON.parse(readFileSync(statePath, 'utf8'));
      if (typeof state.activeVersion === 'string' && state.activeVersion !== '') {
        const candidate = path.join(appData, 'dsh-desktop', 'dsh-runtime', 'releases', state.activeVersion, 'app', 'node_modules');
        if (existsSync(path.join(candidate, '@deepseek-ai', 'dsh', 'package.json'))) {
          return { version: state.activeVersion, modulesDir: candidate };
        }
      }
    } catch {
      // fall through
    }
  }
  return null;
}

const active = resolveActiveDshModulesDir();
const require = createRequire(active ? path.join(active.modulesDir, '_anchor.js') : import.meta.url);
const dshPkgPath = require.resolve('@deepseek-ai/dsh/package.json');
const dshPkg = JSON.parse(readFileSync(dshPkgPath, 'utf8'));
const profileBootUrl = pathToFileURL(require.resolve('@deepseek-ai/dsh/lib/profile-boot.js')).href;
const appBootUrl = pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href;

const { runProfile } = await import(profileBootUrl);
const { loadLayeredEnv } = await import(appBootUrl);

const say = (line = '') => process.stdout.write(`${line}\n`);
say(`目标 DSH 运行时: v${dshPkg.version} (${path.dirname(dshPkgPath)})`);

const environment = loadLayeredEnv('dsh', process.cwd());
const { ctx, shutdown } = await runProfile({
  environment,
  profile: 'web',
  patchFiles: [],
  args: ['--port', '57996', '--host', '127.0.0.1', '--no-open'],
});

async function mintCookie(connection, origin) {
  let tokenUrl;
  try {
    tokenUrl = connection.authenticatedUrl(`${origin}/`);
  } catch {
    return '';
  }
  const token = new URL(tokenUrl).searchParams.get('token');
  if (token === null) return '';
  const response = await fetch(`${origin}/?token=${encodeURIComponent(token)}`, { redirect: 'manual' });
  const cookies = response.headers.getSetCookie?.() ?? [];
  return cookies.map((entry) => entry.split(';')[0]).join('; ');
}

let failed = false;
try {
  const tools = ctx.get('tools');
  const names = tools.schemas().map((s) => s.name).sort();
  const mine = names.filter((n) => n.startsWith('auto_skill_'));
  say(`web profile 工具总数: ${names.length}`);
  say(`dsh-auto-skills 工具（${mine.length}）: ${mine.join(', ') || '（无）'}`);
  if (mine.length !== 3) {
    failed = true;
    say(`  ✗ 期望 3 个 auto_skill_* 工具，实际 ${mine.length}`);
  }

  const systemPrompt = ctx.get('systemPrompt');
  const assembly = await systemPrompt.assemble();
  const guide = assembly.sections.find((s) => s.name === 'dsh-auto-skills-guide');
  say(`system prompt guide 段: ${guide === undefined ? '缺失' : `${guide.text.length} 字`}`);
  if (guide === undefined) {
    failed = true;
    say('  ✗ guide 段没有进入 web profile 的 system prompt');
  }

  const clientModules = ctx.get('clientModules');
  const bundlePath = clientModules?.clientPath?.('dsh-auto-skills');
  say(`客户端 bundle: ${bundlePath ?? '未进入启动图'}`);
  if (bundlePath === undefined) {
    failed = true;
    say('  ✗ 客户端 bundle 未进入 __DSH_BOOT__ 启动图');
  }

  const origin = ctx.get('webServer')?.getOrigin?.();
  say(`webServer 地址: ${origin ?? '（未暴露）'}`);
  if (origin !== undefined) {
    const cookie = await mintCookie(ctx.get('connection'), origin);
    for (const suffix of ['/config', '/workspaces', '/skills', '/skill/batch']) {
      const anonymous = await fetch(`${origin}${AUTO_SKILLS_API_PREFIX}${suffix}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      say(`  POST ${suffix}（无 cookie）→ ${anonymous.status}`);
      if (anonymous.status === 200 || anonymous.status === 404) {
        failed = true;
        say(`  ✗ ${suffix} 鉴权或路由异常（HTTP ${anonymous.status}）`);
      }
    }
    if (cookie !== '') {
      const cfgResp = await fetch(`${origin}${AUTO_SKILLS_API_PREFIX}/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: '{}',
      });
      const cfgPayload = await cfgResp.json().catch(() => undefined);
      say(`  POST /config（带 cookie）→ ${cfgResp.status} mode=${cfgPayload?.config?.mode ?? '?'} minToolCalls=${cfgPayload?.config?.minToolCalls ?? '?'}`);
      if (cfgResp.status !== 200 || cfgPayload?.ok !== true) failed = true;

      const wsResp = await fetch(`${origin}${AUTO_SKILLS_API_PREFIX}/workspaces`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: '{}',
      });
      const wsPayload = await wsResp.json().catch(() => undefined);
      say(`  POST /workspaces（带 cookie）→ ${wsResp.status} 工作区 ${wsPayload?.items?.length ?? '?'} 个`);
      if (wsResp.status !== 200 || wsPayload?.ok !== true) failed = true;
    }
  }

  say(failed ? '\nweb profile 挂载核验失败 ✗' : '\nweb profile 挂载核验通过 ✓');
} finally {
  await shutdown.shutdown(failed ? 1 : 0);
}
process.exit(failed ? 1 : 0);
