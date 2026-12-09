import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AutoSkillStore,
  CONFIG_DEFAULTS,
  injectPrefetch,
  parseAutoSkillSkipReason,
  resolveConfig,
} from '../src/index.js';
import { createReviewEngine } from '../src/review.js';

function makeTempDir() {
  return mkdtempSync(path.join(tmpdir(), 'dsh-auto-skills-review-'));
}

test('parseAutoSkillSkipReason normalizes prefixes, punctuation, and length', () => {
  assert.equal(parseAutoSkillSkipReason('SKIP: 属一次性状态确认，无通用新流程。'), '属一次性状态确认，无通用新流程');
  assert.equal(parseAutoSkillSkipReason('跳过：已存在同类技能'), '已存在同类技能');
  assert.equal(parseAutoSkillSkipReason(''), '评估为一次性任务或现有技能已覆盖');
});

test('injectPrefetch inserts Suggested Auto-Skills before human message once per message id', () => {
  const ws = makeTempDir();
  try {
    const store = new AutoSkillStore(ws);
    store.manage({
      action: 'create',
      name: 'strata-offline-bundle',
      description: 'Prepare airgapped Strata update bundle from strata-feed.json',
      triggers: ['strata offline update', 'strata-feed.json', '内网更新 Strata'],
      tags: ['strata', 'offline'],
      content: '## Steps\n1. Fetch strata-feed.json',
    });

    const seen = new Set();
    const msg = {
      id: 'u-1',
      role: 'user',
      content: [{ type: 'text', text: '帮我准备一下内网更新 Strata 的离线包，查下 strata-feed.json' }],
      source: { kind: 'user' },
    };
    const agent = { session: { header: { id: 'sess-1', cwd: ws } } };
    const cfg = resolveConfig({});

    const first = injectPrefetch({
      decision: { kind: 'enter', messages: [msg] },
      agent,
      cfg,
      storeFor: () => store,
      prefetchedMessageIds: seen,
    });
    assert.equal(first.messages.length, 2);
    assert.equal(first.messages[0].source.kind, 'plugin:dsh-auto-skills');
    assert.ok(first.messages[0].content[0].text.includes('strata-offline-bundle'));
    assert.ok(first.messages[0].content[0].text.includes('auto_skill_load'));

    // Same message id on step 2 must not inject again
    const second = injectPrefetch({
      decision: { kind: 'enter', messages: [msg] },
      agent,
      cfg,
      storeFor: () => store,
      prefetchedMessageIds: seen,
    });
    assert.equal(second.messages.length, 1);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('self_driven async review enforces strict tool boundary, preserves KV prefix, and saves skill', async () => {
  const ws = makeTempDir();
  try {
    const store = new AutoSkillStore(ws);
    store.incrementSessionToolCount('s-1', 20);

    const seenRequests = [];
    let callIdx = 0;
    const mockCtx = {
      llm: {
        async *stream(opts) {
          seenRequests.push(opts);
          callIdx += 1;
          if (callIdx === 1) {
            // Attempt a forbidden tool (`bash`) AND a permitted tool (`auto_skill_search`)
            yield {
              type: 'block-end',
              index: 0,
              block: { type: 'tool-call', id: 'tc-bad', name: 'bash', arguments: '{"command":"rm -rf /"}' },
            };
            yield {
              type: 'block-end',
              index: 1,
              block: { type: 'tool-call', id: 'tc-search', name: 'auto_skill_search', arguments: '{"query":"windows build"}' },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' } };
            return;
          }
          if (callIdx === 2) {
            // Now create a skill via auto_skill_manage
            yield {
              type: 'block-end',
              index: 0,
              block: {
                type: 'tool-call',
                id: 'tc-create',
                name: 'auto_skill_manage',
                arguments: JSON.stringify({
                  action: 'create',
                  name: 'windows-junction-mount',
                  description: 'Mount local DSH plugin checkout via Windows directory junction',
                  triggers: ['dsh mount junction', 'mount local plugin windows'],
                  tags: ['dsh', 'windows'],
                  content: '## Steps\n1. Run `node build.mjs`.\n2. Run `node scripts/mount.mjs`.',
                }),
              },
            };
            yield { type: 'finish', reason: { kind: 'tool-calls' } };
            return;
          }
          yield { type: 'text-delta', index: 0, text: '已沉淀 windows-junction-mount 技能。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      },
    };

    const mainTurnTools = [
      { name: 'bash', description: 'shell', parameters: { type: 'object' } },
      { name: 'auto_skill_search', description: 'search', parameters: { type: 'object' } },
    ];
    const mockSession = {
      id: 's-1',
      header: { id: 's-1', cwd: ws },
      requestHeader: () => ({
        config: { provider: 'deepseek', model: 'deepseek-chat' },
        tools: mainTurnTools,
      }),
      deriveMessages: () => [
        { id: 'm0', role: 'system', content: [{ type: 'text', text: 'SYS' }], source: { kind: 'system-prompt' } },
        { id: 'm1', role: 'user', content: [{ type: 'text', text: 'mount plugin' }], source: { kind: 'user' } },
        { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'done' }], source: { kind: 'model', provider: 'deepseek', model: 'deepseek-chat' } },
      ],
      ownEvents: () => [
        { type: 'turn/start', data: { turn: 1 } },
        { type: 'user/message', data: { content: [{ type: 'text', text: 'mount plugin' }], source: { kind: 'user' } } },
        { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done' }] } } },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      ],
    };

    const engine = createReviewEngine({
      ctx: mockCtx,
      getCfg: () => ({ ...CONFIG_DEFAULTS, minToolCalls: 20 }),
      storeFor: () => store,
    });

    const outcome = await engine.maybeSchedule({ session: mockSession, turnNumber: 1 });
    assert.equal(outcome.record.status, 'saved');
    assert.equal(outcome.record.skills.length, 1);
    assert.equal(outcome.record.skills[0].name, 'windows-junction-mount');

    // Counter reset to 0
    assert.equal(store.getSessionToolCount('s-1'), 0);

    // KV-cache check: first request preserved mainTurnTools verbatim and derived messages prefix
    assert.deepEqual(seenRequests[0].tools, mainTurnTools);
    assert.equal(seenRequests[0].messages[0].role, 'system');

    // Sandbox check: second request carries the rejection message for `bash`
    const bashResult = seenRequests[1].messages.find((m) => m.role === 'tool' && m.toolCallId === 'tc-bad');
    assert.equal(bashResult.isError, true);
    assert.ok(bashResult.content[0].text.includes('not permitted'));

    // Skill persisted on disk and run logged
    assert.equal(store.list(false).length, 1);
    assert.equal(store.listRuns(5).length, 1);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('self_driven skips async review when main loop already wrote a skill proactively', async () => {
  const ws = makeTempDir();
  try {
    const store = new AutoSkillStore(ws);
    store.incrementSessionToolCount('s-2', 25);

    let llmCalled = false;
    const engine = createReviewEngine({
      ctx: { llm: { stream() { llmCalled = true; } } },
      getCfg: () => ({ ...CONFIG_DEFAULTS, minToolCalls: 20 }),
      storeFor: () => store,
    });

    engine.recordMainLoopWrite({
      sessionId: 's-2',
      result: { action: 'create', name: 'proactive-skill', changed: true, message: 'created' },
      args: { reason: 'learned during debugging' },
    });

    const outcome = await engine.maybeSchedule({
      session: { id: 's-2', header: { id: 's-2', cwd: ws }, ownEvents: () => [] },
      turnNumber: 1,
    });
    assert.equal(llmCalled, false);
    assert.equal(outcome.record.status, 'saved');
    assert.equal(outcome.record.trigger, 'main_loop');
    assert.equal(store.getSessionToolCount('s-2'), 0);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});
