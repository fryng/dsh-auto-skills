import test from 'node:test';
import assert from 'node:assert/strict';
import { dictFor } from '../src/client/locale.js';
import { createAutoSkillsStore } from '../src/client/store.js';

test('client store supports workspace switching, multi-select / shift-range selection, and batch actions', async () => {
  const dict = dictFor('zh');
  const t = (k) => dict[k] ?? k;

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body ?? '{}');
    calls.push({ url, body });
    if (url.endsWith('/config')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          config: { enabled: true, mode: 'self_driven', minToolCalls: 20, prefetchLimit: 3, dedupeThreshold: 0.72 },
          providers: [],
        }),
      };
    }
    if (url.endsWith('/workspaces')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          dataDir: '.dsh/auto-skills',
          items: [
            { id: '1', title: 'ProjectA', path: '/ws/a', exists: true, active: 3, archived: 0, total: 3 },
            { id: '2', title: 'ProjectB', path: '/ws/b', exists: false, active: 0, archived: 0, total: 0 },
          ],
        }),
      };
    }
    if (url.endsWith('/skills')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          exists: body.path === '/ws/a',
          rootDir: `${body.path}/.dsh/auto-skills`,
          items: body.path === '/ws/a'
            ? [
                { name: 'a-skill', description: 'A', status: 'active', triggers: ['a1'], tags: [] },
                { name: 'b-skill', description: 'B', status: 'active', triggers: ['b1'], tags: [] },
                { name: 'c-skill', description: 'C', status: 'active', triggers: ['c1'], tags: [] },
              ]
            : [],
          stats: { total: 3, active: 3, archived: 0, tags: [] },
          runs: [],
          busy: false,
        }),
      };
    }
    if (url.endsWith('/skill/batch')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          op: body.op,
          succeeded: body.names.map((name) => ({ name })),
          failed: [],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  try {
    const store = createAutoSkillsStore({ t });
    await store.bootstrap();

    let snap = store.getSnapshot();
    assert.equal(snap.phase, 'ready');
    assert.equal(snap.selectedWorkspace, '/ws/a');
    assert.equal(snap.items.length, 3);

    // Shift-range select from a-skill to c-skill selects all 3
    store.toggleSelect('a-skill', false);
    store.toggleSelect('c-skill', true);
    snap = store.getSnapshot();
    assert.deepEqual(snap.selectedNames.sort(), ['a-skill', 'b-skill', 'c-skill']);

    // Toggle select all clears when all selected
    store.toggleSelectAll();
    assert.deepEqual(store.getSnapshot().selectedNames, []);

    // Select 2 items and run batch archive
    store.toggleSelect('a-skill', false);
    store.toggleSelect('b-skill', false);
    await store.runBatch('archive', ['a-skill', 'b-skill']);

    const batchCall = calls.find((c) => c.url.endsWith('/skill/batch'));
    assert.ok(batchCall);
    assert.equal(batchCall.body.op, 'archive');
    assert.deepEqual(batchCall.body.names, ['a-skill', 'b-skill']);
    assert.deepEqual(store.getSnapshot().selectedNames, []);
    assert.ok(store.getSnapshot().toast.includes('2'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
