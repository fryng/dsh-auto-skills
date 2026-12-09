/**
 * Registers the `settings.section` slot entry (id: 'auto-skills', order: 26).
 */
import { installStyles } from './css.js';
import { NS, dictFor } from './locale.js';
import { AutoSkillsSection } from './section.jsx';
import { createAutoSkillsStore } from './store.js';

const SECTION_ORDER = 26;

export function apply(ctx) {
  installStyles(typeof document === 'undefined' ? undefined : document);

  const t = ctx.locale.bind(NS);
  ctx.effect(
    () => ctx.locale.register(NS, { zh: dictFor('zh'), en: dictFor('en') }),
    'dsh-auto-skills: section dictionaries',
  );

  const store = createAutoSkillsStore({ t });

  const injected = () => ({
    hooks: {
      autoSkillsPanel: store,
    },
    bootstrap: () => store.bootstrap(),
    refresh: () => store.refresh(),
    setTab: (tab) => store.setTab(tab),
    saveConfigPatch: (patch) => store.saveConfigPatch(patch),
    selectWorkspace: (wsPath) => store.selectWorkspace(wsPath),
    setFilter: (patch) => store.setFilter(patch),
    toggleSelect: (name, shiftKey) => store.toggleSelect(name, shiftKey),
    toggleSelectAll: () => store.toggleSelectAll(),
    clearSelection: () => store.clearSelection(),
    openEditor: (name) => store.openEditor(name),
    closeEditor: () => store.closeEditor(),
    saveEditor: (payload) => store.saveEditor(payload),
    runBatch: (op, names, opts) => store.runBatch(op, names, opts),
    openDir: (name) => store.openDir(name),
    triggerReview: () => store.triggerReview(),
    clearToast: () => store.clearToast(),
  });

  ctx.effect(
    () =>
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: 'auto-skills',
            order: SECTION_ORDER,
            label: () => ctx.locale.bind(NS)('nav'),
            locale: NS,
            inject: injected,
          },
          AutoSkillsSection,
        ),
      ),
    'dsh-auto-skills: settings section',
  );
}
