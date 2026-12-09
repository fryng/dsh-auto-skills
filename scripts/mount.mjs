/**
 * Mount dsh-auto-skills into a DSH profile (developer checkout path).
 *
 *   node scripts/mount.mjs [--profile web] [--dsh-home <path>] [--print-only]
 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_NAME = 'dsh-auto-skills';

function parseArgs(argv) {
  const options = { profile: 'web', dshHome: undefined, printOnly: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--profile') options.profile = argv[++i];
    else if (arg === '--dsh-home') options.dshHome = argv[++i];
    else if (arg === '--print-only') options.printOnly = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  console.log('用法：node scripts/mount.mjs [--profile web] [--dsh-home <DSH_HOME>] [--print-only]');
  process.exit(0);
}

const dshHome = options.dshHome
  ?? process.env.DSH_HOME
  ?? join(dirname(dirname(PLUGIN_DIR)), '.dsh');
const profileDir = join(dshHome, 'profiles', options.profile);
const modulesDir = join(profileDir, 'node_modules');
const linkPath = join(modulesDir, PLUGIN_NAME);
const profileJsonPath = join(profileDir, 'package.json');

if (!existsSync(profileDir)) throw new Error(`profile 目录不存在：${profileDir}`);
if (!existsSync(join(PLUGIN_DIR, 'lib', 'index.js'))) {
  throw new Error(`插件尚未构建：缺少 ${join(PLUGIN_DIR, 'lib', 'index.js')}，请先运行 node build.mjs`);
}
if (!existsSync(join(PLUGIN_DIR, 'lib', 'client.js'))) {
  throw new Error(`插件尚未构建：缺少 ${join(PLUGIN_DIR, 'lib', 'client.js')}，请先运行 node build.mjs`);
}

const steps = [];
if (existsSync(linkPath)) {
  const stat = lstatSync(linkPath);
  steps.push(`跳过：${linkPath} 已存在（${stat.isSymbolicLink() ? '链接/联接' : '实体目录'}），保持原样不动。`);
} else if (options.printOnly) {
  steps.push(`将创建目录联接：${linkPath} → ${PLUGIN_DIR}`);
} else {
  mkdirSync(modulesDir, { recursive: true });
  symlinkSync(PLUGIN_DIR, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  steps.push(`已创建目录联接：${linkPath} → ${PLUGIN_DIR}`);
}

if (!existsSync(profileJsonPath)) throw new Error(`profile 缺少 package.json：${profileJsonPath}`);
const profile = JSON.parse(readFileSync(profileJsonPath, 'utf8'));
profile.dsh ??= {};
profile.dsh.profile ??= {};
if (!Array.isArray(profile.dsh.profile.bundles)) profile.dsh.profile.bundles = [];
const bundles = profile.dsh.profile.bundles;

if (bundles.includes(PLUGIN_NAME)) {
  steps.push(`跳过：dsh.profile.bundles 已包含 ${PLUGIN_NAME}。`);
} else {
  bundles.push(PLUGIN_NAME);
  if (options.printOnly) {
    steps.push(`将把 ${PLUGIN_NAME} 追加到 dsh.profile.bundles：${profileJsonPath}`);
  } else {
    const backup = `${profileJsonPath}.bak-${PLUGIN_NAME}`;
    if (!existsSync(backup)) copyFileSync(profileJsonPath, backup);
    writeFileSync(profileJsonPath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
    steps.push(`已把 ${PLUGIN_NAME} 追加到 dsh.profile.bundles（原文件备份：${backup}）。`);
  }
}

console.log(steps.map((s) => `- ${s}`).join('\n'));
