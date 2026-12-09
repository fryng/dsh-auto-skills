#!/usr/bin/env node
/**
 * Publish the current commit with the GitHub REST API instead of `git push`
 * (useful on networks that reset `github.com:443` while `api.github.com` works).
 *
 *   node scripts/push-api.mjs --dry-run
 *   node scripts/push-api.mjs --create-repo
 *   node scripts/push-api.mjs --branch main --tag v0.1.0
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name, fallback = false) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1] && !args[index + 1].startsWith('--') ? args[index + 1] : true;
};

const dryRun = Boolean(flag('dry-run'));
const createRepo = Boolean(flag('create-repo'));
const branch = String(flag('branch', 'main'));
const tagName = String(flag('tag', ''));
const api = 'https://api.github.com';

function git(...argv) {
  return execFileSync('git', argv, { cwd: root, encoding: 'utf8' }).trim();
}

function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  const url = git('remote', 'get-url', 'origin');
  const host = new URL(url.replace(/^git@([^:]+):/, 'https://$1/')).host;
  const out = execFileSync('git', ['credential', 'fill'], {
    cwd: root,
    input: `protocol=https\nhost=${host}\n\n`,
    encoding: 'utf8',
  });
  const line = out.split(/\r?\n/).find((entry) => entry.startsWith('password='));
  return line ? line.slice('password='.length).trim() : '';
}

function remoteSlug() {
  const url = git('remote', 'get-url', 'origin');
  const match = url.match(/github\.com[:/]+([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) throw new Error(`cannot parse owner/repo from origin: ${url}`);
  return { owner: match[1], repo: match[2], slug: `${match[1]}/${match[2]}` };
}

const { repo, slug } = remoteSlug();
const auth = token();
if (!auth) throw new Error('no credentials: set GITHUB_TOKEN or configure git credential store');
const headers = {
  authorization: `token ${auth}`,
  'user-agent': 'dsh-auto-skills-publish',
  accept: 'application/vnd.github+json',
};

async function call(method, url, body) {
  const response = await fetch(`${api}${url}`, {
    method,
    headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${url} -> ${response.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

const files = git('ls-files').split(/\r?\n/).filter(Boolean);
const message = git('log', '-1', '--pretty=%B');
console.log(`repo:    ${slug}`);
console.log(`branch:  ${branch}`);
console.log(`files:   ${files.length}`);
console.log(`message: ${message.split('\n')[0]}`);

if (dryRun) {
  console.log('dry run: nothing sent');
  process.exit(0);
}

const repoDesc = 'Self-driven auto-skill synthesis & per-workspace management plugin for DeepSeek Harness (DSH)';
if (createRepo) {
  try {
    await call('GET', `/repos/${slug}`);
    console.log('repo exists: updating description');
    await call('PATCH', `/repos/${slug}`, { description: repoDesc });
  } catch (err) {
    if (!String(err.message).includes('-> 404')) throw err;
    console.log(`creating repository ${slug}…`);
    await call('POST', '/user/repos', {
      name: repo,
      description: repoDesc,
      private: false,
      auto_init: false,
    });
    console.log('repository created');
  }
}

let parent = null;
try {
  parent = (await call('GET', `/repos/${slug}/git/ref/heads/${branch}`)).object.sha;
} catch (error) {
  if (!String(error.message).includes('-> 409') && !String(error.message).includes('-> 404')) throw error;
  console.log('empty repository: creating initial commit through Contents API');
  const first = files[0];
  const created = await call('PUT', `/repos/${slug}/contents/${encodeURI(first)}`, {
    message,
    branch,
    content: readFileSync(path.join(root, first)).toString('base64'),
  });
  parent = created.commit.sha;
}
console.log(`parent:  ${parent}`);

const tree = [];
for (const [index, file] of files.entries()) {
  const content = readFileSync(path.join(root, file)).toString('base64');
  const blob = await call('POST', `/repos/${slug}/git/blobs`, { content, encoding: 'base64' });
  tree.push({ path: file, mode: '100644', type: 'blob', sha: blob.sha });
  if ((index + 1) % 10 === 0 || index + 1 === files.length) {
    console.log(`  blobs: ${index + 1}/${files.length}`);
  }
}

const { sha: treeSha } = await call('POST', `/repos/${slug}/git/trees`, { tree });
const { sha: commitSha } = await call('POST', `/repos/${slug}/git/commits`, { message, tree: treeSha, parents: [parent] });
await call('PATCH', `/repos/${slug}/git/refs/heads/${branch}`, { sha: commitSha, force: false });
console.log(`commit:  ${commitSha}`);

if (tagName) {
  try {
    await call('POST', `/repos/${slug}/git/refs`, { ref: `refs/tags/${tagName}`, sha: commitSha });
  } catch {
    await call('PATCH', `/repos/${slug}/git/refs/tags/${tagName}`, { sha: commitSha, force: true });
  }
  console.log(`tag:     ${tagName} -> ${commitSha}`);
}
