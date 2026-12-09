import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { CONFIG_DEFAULTS, createRuntimeConfig } from '../src/config.js';
import { AUTO_SKILLS_API_PREFIX, registerHostRoutes } from '../src/host-routes.js';
import { AutoSkillStore } from '../src/store/auto-store.js';

function makeTempDir() {
  return mkdtempSync(path.join(tmpdir(), 'dsh-auto-skills-routes-'));
}

function invokeRoute(handler, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body ?? {}), 'utf8');
    const req = Readable.from([payload]);
    req.headers = headers;
    const res = {
      statusCode: 0,
      headersSent: false,
      body: '',
      writeHead(code) {
        this.statusCode = code;
        this.headersSent = true;
      },
      end(chunk) {
        this.body = chunk ? String(chunk) : '';
        resolve({ status: this.statusCode, json: JSON.parse(this.body) });
      },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

test('host routes enforce auth, hot-save config, browse without creating dirs, edit, and batch archive/delete', async () => {
  const ws = makeTempDir();
  const cfgDir = makeTempDir();
  try {
    const routes = new Map();
    const store = new AutoSkillStore(ws);
    const runtimeConfig = createRuntimeConfig({ ...CONFIG_DEFAULTS }, { filePath: path.join(cfgDir, 'config.json') });

    const mockCtx = {
      connection: {
        requestRejection(req) {
          return req.headers['x-auth'] === 'ok' ? undefined : 401;
        },
      },
      workspaceRegistry: {
        list: () => [{ id: 'ws-1', title: 'DemoWS', path: ws }],
      },
      llm: {
        listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
        listModels: async () => [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      },
    };
    const webCtx = {
      webServer: {
        register(entry) {
          routes.set(entry.path, entry.handler);
          return () => routes.delete(entry.path);
        },
      },
    };

    const dispose = registerHostRoutes({
      webCtx,
      ctx: mockCtx,
      runtimeConfig,
      storeFor: () => store,
      openedStores: () => new Map([[ws, store]]),
      reviewEngine: { isBusy: () => false, maybeSchedule: async () => ({}) },
    });

    // 1. Unauthenticated request rejected with 401
    const unauth = await invokeRoute(routes.get(`${AUTO_SKILLS_API_PREFIX}/config`), {});
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json.ok, false);

    // 2. Authenticated config read + save
    const cfgRes = await invokeRoute(routes.get(`${AUTO_SKILLS_API_PREFIX}/config`), {}, { 'x-auth': 'ok' });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.json.config.minToolCalls, 20);
    assert.equal(cfgRes.json.providers.length, 1);

    const saveRes = await invokeRoute(
      routes.get(`${AUTO_SKILLS_API_PREFIX}/config/save`),
      { patch: { minToolCalls: 12, dedupeThreshold: 0.8 } },
      { 'x-auth': 'ok' },
    );
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.json.config.minToolCalls, 12);
    assert.equal(saveRes.json.config.dedupeThreshold, 0.8);

    // 3. Browsing empty workspace does NOT create .dsh/auto-skills
    const emptyList = await invokeRoute(
      routes.get(`${AUTO_SKILLS_API_PREFIX}/skills`),
      { path: ws, status: 'active' },
      { 'x-auth': 'ok' },
    );
    assert.equal(emptyList.status, 200);
    assert.equal(emptyList.json.exists, false);
    assert.equal(existsSync(store.rootDir), false);

    // 4. Create 2 skills, read, edit, batch archive, batch restore, batch delete
    store.manage({ action: 'create', name: 's-one', description: 'First skill', triggers: ['t1', 't2'], tags: ['ops'], content: '# One\n\nBody 1' });
    store.manage({ action: 'create', name: 's-two', description: 'Second skill', triggers: ['t3', 't4'], tags: ['ops'], content: '# Two\n\nBody 2' });

    const readRes = await invokeRoute(
      routes.get(`${AUTO_SKILLS_API_PREFIX}/skill/read`),
      { path: ws, name: 's-one' },
      { 'x-auth': 'ok' },
    );
    assert.equal(readRes.status, 200);
    assert.equal(readRes.json.skill.metadata.description, 'First skill');

    const editRes = await invokeRoute(
      routes.get(`${AUTO_SKILLS_API_PREFIX}/skill/write`),
      {
        path: ws,
        name: 's-one',
        mode: 'structured',
        description: 'First skill updated',
        triggers: ['t1', 't2', 't5'],
        tags: ['ops', 'edited'],
        body: '# One\n\nUpdated body',
        expectedRevision: readRes.json.skill.revision,
      },
      { 'x-auth': 'ok' },
    );
    assert.equal(editRes.status, 200);
    assert.equal(editRes.json.result.metadata.description, 'First skill updated');

    const batchArchive = await invokeRoute(
      routes.get(`${AUTO_SKILLS_API_PREFIX}/skill/batch`),
      { path: ws, op: 'archive', names: ['s-one', 's-two'] },
      { 'x-auth': 'ok' },
    );
    assert.equal(batchArchive.status, 200);
    assert.equal(batchArchive.json.succeeded.length, 2);

    const batchDelete = await invokeRoute(
      routes.get(`${AUTO_SKILLS_API_PREFIX}/skill/batch`),
      { path: ws, op: 'delete', names: ['s-one', 's-two'] },
      { 'x-auth': 'ok' },
    );
    assert.equal(batchDelete.status, 200);
    assert.equal(batchDelete.json.succeeded.length, 2);
    assert.equal(store.overview().total, 0);

    dispose();
  } finally {
    rmSync(ws, { recursive: true, force: true });
    rmSync(cfgDir, { recursive: true, force: true });
  }
});
