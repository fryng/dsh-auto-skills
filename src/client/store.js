/**
 * Framework-free observable store for `useSyncExternalStore`.
 *
 * Manages:
 *  - runtime config + provider model catalog
 *  - workspaces list & selected workspace
 *  - per-workspace auto-skills list, filters (status / query / tag), recent runs
 *  - multi-select set (`selectedNames`) with Shift-range selection for batch archive/restore/delete
 *  - modal editor state
 */
import {
  batchSkills,
  fetchConfig,
  fetchSkills,
  fetchWorkspaces,
  openSkillDir,
  readSkill,
  saveConfig,
  triggerReview,
  writeSkill,
} from './api.js';

const STORAGE_WS_KEY = 'dsh-auto-skills:workspace';
const EMPTY_FILTER = Object.freeze({ status: 'active', query: '', tag: '' });

function loadSavedWorkspace() {
  try {
    return typeof window !== 'undefined' ? (window.localStorage.getItem(STORAGE_WS_KEY) || '') : '';
  } catch {
    return '';
  }
}

function saveWorkspacePref(wsPath) {
  try {
    if (typeof window !== 'undefined' && wsPath) {
      window.localStorage.setItem(STORAGE_WS_KEY, wsPath);
    }
  } catch {
    // ignore storage quota errors
  }
}

function initialState() {
  return {
    phase: 'boot', // 'boot' | 'skills' | 'ready' | 'error'
    tab: 'manage', // 'manage' | 'settings'
    config: null,
    configPath: '',
    providers: [],
    dataDir: '.dsh/auto-skills',
    workspaces: [],
    selectedWorkspace: loadSavedWorkspace(),
    exists: false,
    rootDir: '',
    items: [],
    stats: { total: 0, active: 0, archived: 0, tags: [] },
    runs: [],
    reviewBusy: false,
    filter: EMPTY_FILTER,
    selectedNames: [],
    lastClickedName: '',
    busyAction: '',
    editor: null, // null | { name, path, metadata, body, raw, revision, backups, stats }
    toast: '',
    error: '',
  };
}

export function createAutoSkillsStore({ t }) {
  let state = initialState();
  const listeners = new Set();

  const emit = () => {
    for (const fn of listeners) fn();
  };

  const set = (patch) => {
    let changed = false;
    for (const key of Object.keys(patch)) {
      if (state[key] !== patch[key]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    state = { ...state, ...patch };
    emit();
  };

  const errText = (err) => {
    const kind = typeof err?.kind === 'string' ? err.kind : 'unknown';
    if (kind === 'forbidden') return t('errorForbidden');
    if (kind === 'timeout') return t('errorTimeout');
    if (kind === 'unavailable') return t('errorUnavailable');
    if (kind === 'rejected' && typeof err?.message === 'string' && err.message !== 'rejected') {
      return err.message;
    }
    return t('loadFailed');
  };

  async function bootstrap() {
    set({ phase: 'boot', error: '' });
    let cfgPayload;
    let wsPayload;
    try {
      [cfgPayload, wsPayload] = await Promise.all([fetchConfig(), fetchWorkspaces()]);
    } catch (err) {
      set({ phase: 'error', error: errText(err) });
      return;
    }

    const workspaces = Array.isArray(wsPayload.items) ? wsPayload.items : [];
    const dataDir = typeof wsPayload.dataDir === 'string' ? wsPayload.dataDir : '.dsh/auto-skills';
    const preferred = [
      state.selectedWorkspace,
      workspaces.find((w) => w.exists && w.total > 0)?.path,
      workspaces.find((w) => w.exists)?.path,
      workspaces[0]?.path,
    ].filter((p) => typeof p === 'string' && p !== '');
    const selectedWorkspace = preferred.find((p) => workspaces.some((w) => w.path === p)) ?? '';
    saveWorkspacePref(selectedWorkspace);

    set({
      config: cfgPayload.config ?? null,
      configPath: cfgPayload.configPath ?? '',
      providers: Array.isArray(cfgPayload.providers) ? cfgPayload.providers : [],
      dataDir,
      workspaces,
      selectedWorkspace,
      selectedNames: [],
      lastClickedName: '',
    });

    if (selectedWorkspace === '') {
      set({ phase: 'ready', items: [], runs: [], exists: false });
      return;
    }
    await loadSkills();
  }

  async function loadSkills() {
    if (!state.selectedWorkspace) return;
    set({ phase: 'skills', error: '' });
    try {
      const payload = await fetchSkills({
        path: state.selectedWorkspace,
        status: state.filter.status,
        query: state.filter.query,
        tag: state.filter.tag,
      });
      const items = Array.isArray(payload.items) ? payload.items : [];
      const visibleSet = new Set(items.map((item) => item.name));
      const keptSelection = state.selectedNames.filter((name) => visibleSet.has(name));
      set({
        phase: 'ready',
        exists: payload.exists === true,
        rootDir: payload.rootDir ?? '',
        items,
        stats: payload.stats ?? { total: 0, active: 0, archived: 0, tags: [] },
        runs: Array.isArray(payload.runs) ? payload.runs : [],
        reviewBusy: payload.busy === true,
        selectedNames: keptSelection,
      });
    } catch (err) {
      set({ phase: 'error', error: errText(err) });
    }
  }

  async function refreshWorkspacesOnly() {
    try {
      const wsPayload = await fetchWorkspaces();
      if (Array.isArray(wsPayload.items)) set({ workspaces: wsPayload.items });
    } catch {
      // keep existing workspace chips
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    bootstrap,
    async refresh() {
      await refreshWorkspacesOnly();
      await loadSkills();
    },
    setTab(tab) {
      set({ tab: tab === 'settings' ? 'settings' : 'manage' });
    },

    async saveConfigPatch(patch) {
      if (state.config) set({ config: { ...state.config, ...patch } });
      try {
        const res = await saveConfig(patch);
        set({ config: res.config, toast: t('configSaved') });
      } catch (err) {
        set({ toast: errText(err) });
      }
    },

    selectWorkspace(wsPath) {
      if (!wsPath || wsPath === state.selectedWorkspace) return;
      saveWorkspacePref(wsPath);
      set({
        selectedWorkspace: wsPath,
        selectedNames: [],
        lastClickedName: '',
        items: [],
        runs: [],
        error: '',
      });
      void loadSkills();
    },

    setFilter(patch) {
      const next = { ...state.filter, ...patch };
      set({ filter: next, selectedNames: [], lastClickedName: '' });
      void loadSkills();
    },

    toggleSelect(name, shiftKey = false) {
      const current = new Set(state.selectedNames);
      if (shiftKey && state.lastClickedName && state.lastClickedName !== name) {
        const order = state.items.map((item) => item.name);
        const a = order.indexOf(state.lastClickedName);
        const b = order.indexOf(name);
        if (a !== -1 && b !== -1) {
          const [start, end] = a < b ? [a, b] : [b, a];
          const shouldSelect = !current.has(name);
          for (let i = start; i <= end; i += 1) {
            if (shouldSelect) current.add(order[i]);
            else current.delete(order[i]);
          }
          set({ selectedNames: [...current], lastClickedName: name });
          return;
        }
      }
      if (current.has(name)) current.delete(name);
      else current.add(name);
      set({ selectedNames: [...current], lastClickedName: name });
    },

    toggleSelectAll() {
      const visible = state.items.map((item) => item.name);
      if (visible.length === 0) return;
      const allSelected = visible.every((n) => state.selectedNames.includes(n));
      set({ selectedNames: allSelected ? [] : visible, lastClickedName: '' });
    },

    clearSelection() {
      if (state.selectedNames.length === 0) return;
      set({ selectedNames: [], lastClickedName: '' });
    },

    async openEditor(name) {
      if (!state.selectedWorkspace) return;
      set({ busyAction: `read:${name}` });
      try {
        const res = await readSkill({ path: state.selectedWorkspace, name });
        set({ editor: res.skill });
      } catch (err) {
        set({ toast: errText(err) });
      } finally {
        set({ busyAction: '' });
      }
    },

    closeEditor() {
      set({ editor: null });
    },

    async saveEditor(payload) {
      if (!state.selectedWorkspace || !state.editor) return;
      const res = await writeSkill({
        path: state.selectedWorkspace,
        name: state.editor.name,
        expectedRevision: state.editor.revision,
        ...payload,
      });
      set({ editor: null, toast: t('saved') });
      await refreshWorkspacesOnly();
      await loadSkills();
      return res;
    },

    async runBatch(op, names, opts = {}) {
      if (!state.selectedWorkspace || !Array.isArray(names) || names.length === 0) return;
      set({ busyAction: `batch:${op}` });
      try {
        const res = await batchSkills({
          path: state.selectedWorkspace,
          op,
          names,
          permanent: opts.permanent === true,
          reason: opts.reason,
        });
        const okCount = Array.isArray(res.succeeded) ? res.succeeded.length : 0;
        const failCount = Array.isArray(res.failed) ? res.failed.length : 0;
        let msg;
        if (failCount > 0) {
          msg = t('partialFail').replace('{ok}', String(okCount)).replace('{fail}', String(failCount));
        } else if (op === 'archive') {
          msg = t('archivedDone').replace('{n}', String(okCount));
        } else if (op === 'restore') {
          msg = t('restoredDone').replace('{n}', String(okCount));
        } else {
          msg = t('deletedDone').replace('{n}', String(okCount));
        }
        set({ selectedNames: [], lastClickedName: '', toast: msg });
        await refreshWorkspacesOnly();
        await loadSkills();
      } catch (err) {
        set({ toast: errText(err) });
      } finally {
        set({ busyAction: '' });
      }
    },

    async openDir(name = '') {
      if (!state.selectedWorkspace) return;
      try {
        await openSkillDir({ path: state.selectedWorkspace, name });
      } catch (err) {
        set({ toast: errText(err) });
      }
    },

    async triggerReview() {
      if (!state.selectedWorkspace) return;
      set({ busyAction: 'review' });
      try {
        await triggerReview({ path: state.selectedWorkspace });
        set({ toast: t('reviewStarted'), reviewBusy: true });
        setTimeout(() => { void loadSkills(); }, 2500);
      } catch (err) {
        set({ toast: errText(err) });
      } finally {
        set({ busyAction: '' });
      }
    },

    clearToast() {
      if (state.toast !== '') set({ toast: '' });
    },
  };
}
