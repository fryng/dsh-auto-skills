/**
 * Settings UI panel for dsh-auto-skills:
 *   - Tab 1 (Manage): per-workspace auto-skill viewer, search, status/tag filter,
 *     multi-select batch archive / restore / delete, inline/modal editor, and
 *     recent async review logs.
 *   - Tab 2 (Settings): complete PowerAgent AutoSkillSummaryConfig controls.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  IconArchiveOutlineRegular,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconClockOutlineRegular,
  IconCloseOutlineRegular,
  IconEditOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconInfoOutlineRegular,
  IconPlayOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconSettingsOutlineRegular,
  IconSparkleRegular,
  IconTrashOutlineRegular,
  IconUnarchiveOutlineRegular,
  IconWarningOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';

const SEARCH_DEBOUNCE_MS = 220;

function relativeTime(t, iso, now) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const minutes = Math.floor(Math.max(0, now - ts) / 60000);
  if (minutes < 1) return t('justNow');
  if (minutes < 60) return t('minutesAgo').replace('{n}', String(minutes));
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('hoursAgo').replace('{n}', String(hours));
  const days = Math.floor(hours / 24);
  if (days < 30) return t('daysAgo').replace('{n}', String(days));
  return t('monthsAgo').replace('{n}', String(Math.floor(days / 30)));
}

function shortTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 19);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function Switch({ checked, disabled, onChange, label }) {
  return (
    <button
      type="button"
      className="dasx_switch"
      role="switch"
      aria-checked={checked ? 'true' : 'false'}
      aria-label={label}
      data-on={checked ? 'true' : 'false'}
      disabled={disabled}
      onClick={() => { if (!disabled) onChange(!checked); }}
    >
      <span className="dasx_switchKnob" />
    </button>
  );
}

/**
 * Full-featured viewer/editor modal with Structured <-> Raw SKILL.md toggle.
 */
function SkillEditorModal({ t, skill, onClose, onSave }) {
  const [mode, setMode] = useState('structured'); // 'structured' | 'raw'
  const [description, setDescription] = useState(skill.metadata?.description ?? '');
  const [triggersText, setTriggersText] = useState((skill.metadata?.triggers ?? []).join('\n'));
  const [tagsText, setTagsText] = useState((skill.metadata?.tags ?? []).join(', '));
  const [body, setBody] = useState(skill.body ?? '');
  const [raw, setRaw] = useState(skill.raw ?? '');
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  const handleSave = async () => {
    if (saving) return;
    setErrMsg('');
    setSaving(true);
    try {
      if (mode === 'raw') {
        await onSave({ mode: 'raw', raw });
      } else {
        const triggers = triggersText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        const tags = tagsText.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
        await onSave({ mode: 'structured', description, triggers, tags, body });
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      } else if ((ev.key === 's' || ev.key === 'Enter') && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div
      className="dasx_overlay"
      onMouseDown={(ev) => { if (ev.target === ev.currentTarget) onClose(); }}
    >
      <div className="dasx_modal" role="dialog" aria-modal="true" aria-label={skill.name}>
        <div className="dasx_modalHead">
          <IconSparkleRegular size={15} />
          <h3 className="dasx_modalTitle">{skill.name}</h3>
          <div className="dasx_seg" style={{ marginLeft: 'auto' }}>
            <button
              type="button"
              className="dasx_segBtn"
              data-active={mode === 'structured' ? 'true' : 'false'}
              onClick={() => setMode('structured')}
            >
              {t('editorStructured')}
            </button>
            <button
              type="button"
              className="dasx_segBtn"
              data-active={mode === 'raw' ? 'true' : 'false'}
              onClick={() => setMode('raw')}
            >
              {t('editorRaw')}
            </button>
          </div>
          <button type="button" className="dasx_btn" onClick={onClose} aria-label={t('cancel')}>
            <IconCloseOutlineRegular size={14} />
          </button>
        </div>

        <div className="dasx_modalSub">
          <span title={skill.path}>{skill.path}</span>
          <span>{t('backupsCount').replace('{n}', String((skill.backups ?? []).length))}</span>
        </div>

        <div className="dasx_modalBody">
          {mode === 'structured' ? (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <label className="dasx_label">{t('fieldDescription')}</label>
                <input
                  className="dasx_input"
                  value={description}
                  spellCheck={false}
                  onChange={(ev) => setDescription(ev.target.value)}
                />
              </div>
              <div className="dasx_grid2">
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <label className="dasx_label">{t('fieldTriggers')}</label>
                  <textarea
                    className="dasx_textarea"
                    style={{ minHeight: '78px' }}
                    value={triggersText}
                    spellCheck={false}
                    onChange={(ev) => setTriggersText(ev.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <label className="dasx_label">{t('fieldTags')}</label>
                  <textarea
                    className="dasx_textarea"
                    style={{ minHeight: '78px' }}
                    value={tagsText}
                    spellCheck={false}
                    onChange={(ev) => setTagsText(ev.target.value)}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
                <label className="dasx_label">{t('fieldBody')}</label>
                <textarea
                  className="dasx_textarea"
                  style={{ minHeight: '260px' }}
                  value={body}
                  spellCheck={false}
                  onChange={(ev) => setBody(ev.target.value)}
                />
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
              <label className="dasx_label">{t('fieldRaw')}</label>
              <textarea
                className="dasx_textarea"
                style={{ minHeight: '420px' }}
                value={raw}
                spellCheck={false}
                onChange={(ev) => setRaw(ev.target.value)}
              />
            </div>
          )}
        </div>

        <div className="dasx_modalFoot">
          {errMsg !== '' ? (
            <span className="dasx_errText">{errMsg}</span>
          ) : (
            <span className="dasx_hint">{t('shortcutSave')}</span>
          )}
          <span className="dasx_spacer" />
          <button type="button" className="dasx_btn" onClick={onClose} disabled={saving}>
            {t('cancel')}
          </button>
          <button type="button" className="dasx_btn" data-tone="solid" onClick={() => void handleSave()} disabled={saving}>
            {saving ? t('saving') : t('save')}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Single auto-skill row with checkbox, metadata, and armed archive/delete controls.
 */
function SkillCard({ t, item, selected, busy, now, onToggle, onEdit, onArchive, onRestore, onDelete }) {
  const [armed, setArmed] = useState(''); // '' | 'archive' | 'delete'
  const archived = item.status === 'deprecated';

  useEffect(() => {
    if (armed === '') return undefined;
    const timer = setTimeout(() => setArmed(''), 4000);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <li
      className="dasx_card"
      data-selected={selected ? 'true' : 'false'}
      data-archived={archived ? 'true' : 'false'}
    >
      <div className="dasx_cardCheck">
        <input
          type="checkbox"
          className="dasx_check"
          checked={selected}
          aria-label={item.name}
          onChange={() => {}}
          onClick={(ev) => onToggle(item.name, ev.shiftKey)}
        />
      </div>

      <div className="dasx_cardBody">
        <div className="dasx_cardHead">
          <span className="dasx_skillName" onClick={() => onEdit(item.name)} title={item.path}>
            {item.name}
          </span>
          <span className="dasx_badge" data-kind={archived ? 'archived' : 'active'}>
            {archived ? t('badgeArchived') : t('badgeActive')}
          </span>
          <div className="dasx_actions">
            <button type="button" className="dasx_btn" onClick={() => onEdit(item.name)} disabled={busy}>
              <IconEditOutlineRegular size={13} />
              {t('edit')}
            </button>
            {archived ? (
              <button type="button" className="dasx_btn" onClick={() => onRestore(item.name)} disabled={busy}>
                <IconUnarchiveOutlineRegular size={13} />
                {t('restore')}
              </button>
            ) : (
              <button
                type="button"
                className="dasx_btn"
                data-tone={armed === 'archive' ? 'arm' : undefined}
                disabled={busy}
                onClick={() => {
                  if (armed !== 'archive') { setArmed('archive'); return; }
                  setArmed('');
                  onArchive(item.name);
                }}
              >
                <IconArchiveOutlineRegular size={13} />
                {armed === 'archive' ? t('confirmArchive') : t('archive')}
              </button>
            )}
            <button
              type="button"
              className="dasx_btn"
              data-tone={armed === 'delete' ? 'arm' : 'danger'}
              disabled={busy}
              onClick={() => {
                if (armed !== 'delete') { setArmed('delete'); return; }
                setArmed('');
                onDelete(item.name);
              }}
            >
              <IconTrashOutlineRegular size={13} />
              {armed === 'delete' ? t('confirmDelete') : t('del')}
            </button>
          </div>
        </div>

        <p className="dasx_desc">{item.description || '—'}</p>

        {((item.triggers?.length ?? 0) > 0 || (item.tags?.length ?? 0) > 0) && (
          <div className="dasx_tags">
            {(item.triggers ?? []).slice(0, 6).map((tr) => (
              <span key={`tr:${tr}`} className="dasx_triggerChip" title={t('triggersLabel')}>
                {tr}
              </span>
            ))}
            {(item.tags ?? []).slice(0, 6).map((tg) => (
              <span key={`tg:${tg}`} className="dasx_tagChip">
                #{tg}
              </span>
            ))}
          </div>
        )}

        <div className="dasx_foot">
          <span>{item.stats?.loadCount ?? 0} {t('loads')}</span>
          <span>·</span>
          <span>{item.stats?.prefetchHits ?? 0} {t('prefetches')}</span>
          <span>·</span>
          <span>v{item.stats?.revision ?? 1}</span>
          {item.updatedAt && (
            <>
              <span>·</span>
              <span title={item.updatedAt}>{t('updated')} {relativeTime(t, item.updatedAt, now)}</span>
            </>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * PowerAgent AutoSkillSummaryConfig panel.
 */
function SettingsPane({ t, config, configPath, providers, onSavePatch }) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [draftMinTools, setDraftMinTools] = useState(String(config.minToolCalls));
  const [draftPrefetch, setDraftPrefetch] = useState(String(config.prefetchLimit));
  const [draftDedupe, setDraftDedupe] = useState(String(config.dedupeThreshold));
  const [draftMinScore, setDraftMinScore] = useState(String(config.prefetchMinScore));

  useEffect(() => {
    setDraftMinTools(String(config.minToolCalls));
    setDraftPrefetch(String(config.prefetchLimit));
    setDraftDedupe(String(config.dedupeThreshold));
    setDraftMinScore(String(config.prefetchMinScore));
  }, [config.minToolCalls, config.prefetchLimit, config.dedupeThreshold, config.prefetchMinScore]);

  const active = Boolean(config.enabled) && config.mode !== 'off';
  const modelGroups = useMemo(
    () => (providers ?? []).filter((p) => Array.isArray(p.models) && p.models.length > 0),
    [providers],
  );

  const commitInt = (key, rawVal, min, max, fallback) => {
    const parsed = Number(rawVal);
    const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.trunc(parsed))) : fallback;
    if (config[key] !== next) void onSavePatch({ [key]: next });
  };

  const commitFloat = (key, rawVal, min, max, fallback) => {
    const parsed = Number(rawVal);
    const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed * 100) / 100)) : fallback;
    if (config[key] !== next) void onSavePatch({ [key]: next });
  };

  return (
    <>
      <div className="dasx_notice">
        <span className="dasx_noticeIcon"><IconInfoOutlineRegular size={15} /></span>
        <span>{t('noticeBanner')}</span>
      </div>

      <div className="dasx_panel">
        <div className="dasx_row">
          <div className="dasx_rowCopy">
            <div className="dasx_rowTitle">{t('enableTitle')}</div>
            <p className="dasx_rowDesc">{t('enableDesc')}</p>
          </div>
          <Switch
            checked={active}
            label={t('enableTitle')}
            onChange={(next) => {
              void onSavePatch({
                enabled: next,
                mode: next ? (config.mode === 'off' ? 'self_driven' : config.mode) : 'off',
              });
            }}
          />
        </div>

        <div className="dasx_fieldBlock">
          <label className="dasx_label" htmlFor="dasx-mode">{t('modeLabel')}</label>
          <select
            id="dasx-mode"
            className="dasx_select"
            disabled={!active}
            value={config.mode}
            onChange={(ev) => void onSavePatch({ mode: ev.target.value, enabled: ev.target.value !== 'off' })}
          >
            <option value="self_driven">{t('modeSelfDriven')}</option>
            <option value="legacy_background">{t('modeLegacy')}</option>
          </select>
          <p className="dasx_hint">{t('modeHint')}</p>
        </div>

        <div className="dasx_fieldBlock">
          <label className="dasx_label" htmlFor="dasx-min-tools">{t('minToolCallsLabel')}</label>
          <input
            id="dasx-min-tools"
            className="dasx_input"
            type="number"
            min={0}
            max={200}
            step={1}
            disabled={!active}
            value={draftMinTools}
            onChange={(ev) => setDraftMinTools(ev.target.value)}
            onBlur={() => commitInt('minToolCalls', draftMinTools, 0, 200, 20)}
            onKeyDown={(ev) => { if (ev.key === 'Enter') ev.currentTarget.blur(); }}
          />
          <p className="dasx_hint">{t('minToolCallsHint')}</p>
        </div>

        <div className="dasx_fieldBlock">
          <div className="dasx_grid2">
            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
              <label className="dasx_label" htmlFor="dasx-prefetch">{t('prefetchLimitLabel')}</label>
              <input
                id="dasx-prefetch"
                className="dasx_input"
                type="number"
                min={0}
                max={10}
                step={1}
                disabled={!active}
                value={draftPrefetch}
                onChange={(ev) => setDraftPrefetch(ev.target.value)}
                onBlur={() => commitInt('prefetchLimit', draftPrefetch, 0, 10, 3)}
                onKeyDown={(ev) => { if (ev.key === 'Enter') ev.currentTarget.blur(); }}
              />
              <p className="dasx_hint">{t('prefetchLimitHint')}</p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
              <label className="dasx_label" htmlFor="dasx-dedupe">{t('dedupeThresholdLabel')}</label>
              <input
                id="dasx-dedupe"
                className="dasx_input"
                type="number"
                min={0.5}
                max={0.95}
                step={0.02}
                disabled={!active}
                value={draftDedupe}
                onChange={(ev) => setDraftDedupe(ev.target.value)}
                onBlur={() => commitFloat('dedupeThreshold', draftDedupe, 0.5, 0.95, 0.72)}
                onKeyDown={(ev) => { if (ev.key === 'Enter') ev.currentTarget.blur(); }}
              />
              <p className="dasx_hint">{t('dedupeThresholdHint')}</p>
            </div>
          </div>
        </div>
      </div>

      <div className="dasx_fold">
        <button
          type="button"
          className="dasx_foldHead"
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          {advancedOpen ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
          <span>{t('advancedTitle')}</span>
          <span className="dasx_foldMeta">{t('advancedHint')}</span>
        </button>
        {advancedOpen && (
          <div className="dasx_foldBody">
            <div className="dasx_fieldBlock">
              <label className="dasx_label" htmlFor="dasx-model">{t('modelLabel')}</label>
              <select
                id="dasx-model"
                className="dasx_select"
                disabled={!active}
                value={config.model || ''}
                onChange={(ev) => void onSavePatch({ model: ev.target.value })}
              >
                <option value="">{t('modelFollow')}</option>
                {modelGroups.map((group) => (
                  <optgroup key={group.provider} label={group.label}>
                    {group.models.map((m) => (
                      <option key={`${group.provider}/${m.id}`} value={`${group.provider}/${m.id}`}>
                        {m.name || m.id} · {group.provider}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <p className="dasx_hint">{config.model ? t('modelHintPinned') : t('modelHintFollow')}</p>
            </div>

            <div className="dasx_fieldBlock">
              <div className="dasx_grid2">
                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <label className="dasx_label" htmlFor="dasx-effort">{t('reasoningEffortLabel')}</label>
                  <select
                    id="dasx-effort"
                    className="dasx_select"
                    disabled={!active}
                    value={config.reasoningEffort || ''}
                    onChange={(ev) => void onSavePatch({ reasoningEffort: ev.target.value })}
                  >
                    <option value="">{t('effortAuto')}</option>
                    <option value="off">{t('effortOff')}</option>
                    <option value="low">{t('effortLow')}</option>
                    <option value="medium">{t('effortMedium')}</option>
                    <option value="high">{t('effortHigh')}</option>
                  </select>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <label className="dasx_label" htmlFor="dasx-lang">{t('promptLangLabel')}</label>
                  <select
                    id="dasx-lang"
                    className="dasx_select"
                    value={config.promptLang || 'zh'}
                    onChange={(ev) => void onSavePatch({ promptLang: ev.target.value })}
                  >
                    <option value="zh">{t('langZh')}</option>
                    <option value="en">{t('langEn')}</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="dasx_fieldBlock">
              <label className="dasx_label" htmlFor="dasx-min-score">{t('prefetchMinScoreLabel')}</label>
              <input
                id="dasx-min-score"
                className="dasx_input"
                type="number"
                min={0.5}
                max={20}
                step={0.1}
                disabled={!active}
                value={draftMinScore}
                onChange={(ev) => setDraftMinScore(ev.target.value)}
                onBlur={() => commitFloat('prefetchMinScore', draftMinScore, 0.5, 20, 3.2)}
                onKeyDown={(ev) => { if (ev.key === 'Enter') ev.currentTarget.blur(); }}
              />
              <p className="dasx_hint">{t('prefetchMinScoreHint')}</p>
            </div>

            {configPath && (
              <div className="dasx_fieldBlock">
                <span className="dasx_hint">
                  {t('configPathLabel')}: <code>{configPath}</code>
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * Root Settings section component.
 */
export function AutoSkillsSection(props) {
  const { t, useAutoSkillsPanel } = props;
  const state = useAutoSkillsPanel((value) => value);

  const [term, setTerm] = useState('');
  const [runsOpen, setRunsOpen] = useState(false);
  const [batchArmed, setBatchArmed] = useState(''); // '' | 'archive' | 'delete'
  const [now, setNow] = useState(() => Date.now());
  const booted = useRef(false);

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    void props.bootstrap();
  }, [props]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const handle = setTimeout(() => {
      const trimmed = term.trim();
      if (trimmed === state.filter.query) return;
      props.setFilter({ query: trimmed });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [term, state.filter.query, props]);

  useEffect(() => {
    if (state.toast === '') return undefined;
    const timer = setTimeout(() => props.clearToast(), 2600);
    return () => clearTimeout(timer);
  }, [state.toast, props]);

  useEffect(() => {
    if (batchArmed === '') return undefined;
    const timer = setTimeout(() => setBatchArmed(''), 4000);
    return () => clearTimeout(timer);
  }, [batchArmed]);

  // Reset armed state when selection changes
  useEffect(() => {
    setBatchArmed('');
  }, [state.selectedNames.length]);

  const selectedSet = useMemo(() => new Set(state.selectedNames), [state.selectedNames]);
  const visibleNames = useMemo(() => state.items.map((item) => item.name), [state.items]);
  const allVisibleSelected = visibleNames.length > 0 && visibleNames.every((n) => selectedSet.has(n));

  const selectedItems = useMemo(
    () => state.items.filter((item) => selectedSet.has(item.name)),
    [state.items, selectedSet],
  );
  const selectedActiveNames = useMemo(
    () => selectedItems.filter((item) => item.status !== 'deprecated').map((item) => item.name),
    [selectedItems],
  );
  const selectedArchivedNames = useMemo(
    () => selectedItems.filter((item) => item.status === 'deprecated').map((item) => item.name),
    [selectedItems],
  );

  const isEnabled = Boolean(state.config?.enabled) && state.config?.mode !== 'off';
  const busy = state.busyAction !== '';

  return (
    <div className="dasx_root">
      <div className="dasx_top">
        <div style={{ minWidth: 0, flex: '1 1 320px' }}>
          <div className="dasx_headRow">
            <h2 className="dasx_head">{t('title')}</h2>
            {state.config && (
              <span className="dasx_pill" data-on={isEnabled ? 'true' : 'false'}>
                <span className="dasx_pillDot" />
                {isEnabled ? t('statusOn') : t('statusOff')}
              </span>
            )}
          </div>
          <p className="dasx_intro">{t('intro')}</p>
        </div>

        <div className="dasx_tabs" role="tablist">
          <button
            type="button"
            role="tab"
            className="dasx_tab"
            data-active={state.tab === 'manage' ? 'true' : 'false'}
            aria-selected={state.tab === 'manage'}
            onClick={() => props.setTab('manage')}
          >
            <IconSparkleRegular size={13} />
            {t('tabManage')}
          </button>
          <button
            type="button"
            role="tab"
            className="dasx_tab"
            data-active={state.tab === 'settings' ? 'true' : 'false'}
            aria-selected={state.tab === 'settings'}
            onClick={() => props.setTab('settings')}
          >
            <IconSettingsOutlineRegular size={13} />
            {t('tabSettings')}
          </button>
        </div>
      </div>

      {state.error !== '' && (
        <div className="dasx_banner" role="alert">
          <IconWarningOutlineRegular size={14} />
          <span>{state.error}</span>
          <button type="button" className="dasx_btn" style={{ color: '#fff', marginLeft: 'auto' }} onClick={() => void props.bootstrap()}>
            {t('retry')}
          </button>
        </div>
      )}

      {state.phase === 'boot' && <p className="dasx_hint">{t('loadingWorkspaces')}</p>}

      {state.tab === 'settings' && state.config && (
        <SettingsPane
          t={t}
          config={state.config}
          configPath={state.configPath}
          providers={state.providers}
          onSavePatch={(patch) => props.saveConfigPatch(patch)}
        />
      )}

      {state.tab === 'manage' && state.phase !== 'boot' && (
        <>
          {state.workspaces.length === 0 ? (
            <div className="dasx_empty">
              <span className="dasx_emptyIcon"><IconSparkleRegular size={22} /></span>
              <p className="dasx_emptyText">{t('noWorkspace')}</p>
            </div>
          ) : (
            <>
              {/* Workspace selector pills */}
              <div className="dasx_wsRow" role="tablist" aria-label={t('workspaces')}>
                {state.workspaces.map((ws) => (
                  <button
                    key={ws.path}
                    type="button"
                    role="tab"
                    className="dasx_ws"
                    data-active={ws.path === state.selectedWorkspace ? 'true' : 'false'}
                    aria-selected={ws.path === state.selectedWorkspace}
                    title={ws.path}
                    onClick={() => props.selectWorkspace(ws.path)}
                  >
                    <span className="dasx_wsDot" data-ready={ws.exists && ws.total > 0 ? 'true' : 'false'} />
                    <span className="dasx_wsName">{ws.title}</span>
                    <span className="dasx_wsCount">
                      {ws.exists ? (ws.archived > 0 ? `${ws.active}/${ws.total}` : String(ws.active)) : '–'}
                    </span>
                  </button>
                ))}
              </div>

              {/* Path + quick actions */}
              <div className="dasx_pathRow">
                <div className="dasx_path">
                  <IconFolderOpenOutlineRegular size={13} />
                  <span className="dasx_pathText" title={state.rootDir || `${state.selectedWorkspace}/${state.dataDir}`}>
                    {state.dataDir}
                  </span>
                  {!state.exists && <span>· {t('noLibrary')}</span>}
                </div>
                <div className="dasx_pathActions">
                  <button type="button" className="dasx_btn" data-tone="outline" onClick={() => void props.openDir('')} disabled={busy}>
                    <IconFolderOpenOutlineRegular size={13} />
                    {t('openDir')}
                  </button>
                  <button
                    type="button"
                    className="dasx_btn"
                    data-tone="outline"
                    onClick={() => void props.triggerReview()}
                    disabled={busy || state.reviewBusy}
                  >
                    <IconPlayOutlineRegular size={13} />
                    {state.reviewBusy ? t('running') : t('runNow')}
                  </button>
                  <button type="button" className="dasx_btn" data-tone="outline" onClick={() => void props.refresh()} disabled={busy}>
                    <IconRefreshOutlineRegular size={13} />
                    {t('refresh')}
                  </button>
                </div>
              </div>

              {/* Search + status filter */}
              <div className="dasx_filters">
                <div className="dasx_search">
                  <span className="dasx_searchIcon"><IconSearchOutlineRegular size={13} /></span>
                  <input
                    className="dasx_searchInput"
                    value={term}
                    placeholder={t('searchPlaceholder')}
                    aria-label={t('searchPlaceholder')}
                    spellCheck={false}
                    onChange={(ev) => setTerm(ev.target.value)}
                  />
                  {term !== '' && (
                    <button type="button" className="dasx_clear" onClick={() => setTerm('')} aria-label={t('cancel')}>
                      <IconCloseOutlineRegular size={11} />
                    </button>
                  )}
                </div>

                <div className="dasx_seg" role="group" aria-label={t('filterStatus')}>
                  {[
                    ['active', 'statusActive', state.stats.active],
                    ['archived', 'statusArchived', state.stats.archived],
                    ['all', 'statusAll', state.stats.total],
                  ].map(([val, key, count]) => (
                    <button
                      key={val}
                      type="button"
                      className="dasx_segBtn"
                      data-active={state.filter.status === val ? 'true' : 'false'}
                      aria-pressed={state.filter.status === val}
                      onClick={() => props.setFilter({ status: val })}
                    >
                      {t(key)} ({count ?? 0})
                    </button>
                  ))}
                </div>
              </div>

              {/* Tag filter chips */}
              {(state.stats.tags?.length ?? 0) > 0 && (
                <div className="dasx_chips">
                  <button
                    type="button"
                    className="dasx_chip"
                    data-active={state.filter.tag === '' ? 'true' : 'false'}
                    onClick={() => props.setFilter({ tag: '' })}
                  >
                    {t('allTags')}
                  </button>
                  {state.stats.tags.map((tg) => (
                    <button
                      key={tg.name}
                      type="button"
                      className="dasx_chip"
                      data-active={state.filter.tag === tg.name ? 'true' : 'false'}
                      onClick={() => props.setFilter({ tag: state.filter.tag === tg.name ? '' : tg.name })}
                    >
                      #{tg.name}
                      <span className="dasx_chipN">{tg.count}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Multi-select batch bar */}
              {state.phase === 'ready' && state.items.length > 0 && (
                <div className="dasx_batchBar" data-active={state.selectedNames.length > 0 ? 'true' : 'false'}>
                  <label className="dasx_batchLeft" style={{ cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      className="dasx_check"
                      checked={allVisibleSelected}
                      onChange={() => props.toggleSelectAll()}
                    />
                    <span>
                      {state.selectedNames.length > 0
                        ? t('selectedCount').replace('{n}', String(state.selectedNames.length))
                        : `${t('selectAll')} (${state.items.length})`}
                    </span>
                  </label>

                  {state.selectedNames.length > 0 && (
                    <div className="dasx_batchRight">
                      {selectedActiveNames.length > 0 && (
                        <button
                          type="button"
                          className="dasx_btn"
                          data-tone={batchArmed === 'archive' ? 'arm' : 'outline'}
                          disabled={busy}
                          onClick={() => {
                            if (batchArmed !== 'archive') { setBatchArmed('archive'); return; }
                            setBatchArmed('');
                            void props.runBatch('archive', selectedActiveNames);
                          }}
                        >
                          <IconArchiveOutlineRegular size={13} />
                          {batchArmed === 'archive'
                            ? t('confirmBatchArchive').replace('{n}', String(selectedActiveNames.length))
                            : `${t('batchArchive')} (${selectedActiveNames.length})`}
                        </button>
                      )}
                      {selectedArchivedNames.length > 0 && (
                        <button
                          type="button"
                          className="dasx_btn"
                          data-tone="outline"
                          disabled={busy}
                          onClick={() => void props.runBatch('restore', selectedArchivedNames)}
                        >
                          <IconUnarchiveOutlineRegular size={13} />
                          {t('batchRestore')} ({selectedArchivedNames.length})
                        </button>
                      )}
                      <button
                        type="button"
                        className="dasx_btn"
                        data-tone={batchArmed === 'delete' ? 'arm' : 'danger'}
                        disabled={busy}
                        onClick={() => {
                          if (batchArmed !== 'delete') { setBatchArmed('delete'); return; }
                          setBatchArmed('');
                          void props.runBatch('delete', state.selectedNames);
                        }}
                      >
                        <IconTrashOutlineRegular size={13} />
                        {batchArmed === 'delete'
                          ? t('confirmBatchDelete').replace('{n}', String(state.selectedNames.length))
                          : `${t('batchDelete')} (${state.selectedNames.length})`}
                      </button>
                      <button type="button" className="dasx_btn" onClick={() => props.clearSelection()}>
                        {t('clearSelection')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Loading skeleton */}
              {state.phase === 'skills' && (
                <ul className="dasx_list" aria-hidden="true">
                  {[0, 1, 2].map((i) => <li key={i} className="dasx_skel" />)}
                </ul>
              )}

              {/* Empty state */}
              {state.phase === 'ready' && state.items.length === 0 && (
                <div className="dasx_empty">
                  <span className="dasx_emptyIcon"><IconSparkleRegular size={22} /></span>
                  <p className="dasx_emptyText">
                    {state.filter.query !== '' || state.filter.tag !== ''
                      ? t('noMatch')
                      : state.filter.status === 'archived'
                        ? t('noSkillsArchived')
                        : t('noSkillsActive')}
                  </p>
                </div>
              )}

              {/* Skill cards */}
              {state.phase === 'ready' && state.items.length > 0 && (
                <ul className="dasx_list">
                  {state.items.map((item) => (
                    <SkillCard
                      key={item.name}
                      t={t}
                      item={item}
                      selected={selectedSet.has(item.name)}
                      busy={busy}
                      now={now}
                      onToggle={(n, shift) => props.toggleSelect(n, shift)}
                      onEdit={(n) => void props.openEditor(n)}
                      onArchive={(n) => void props.runBatch('archive', [n])}
                      onRestore={(n) => void props.runBatch('restore', [n])}
                      onDelete={(n) => void props.runBatch('delete', [n])}
                    />
                  ))}
                </ul>
              )}

              {/* Recent review runs fold */}
              <div className="dasx_fold">
                <button type="button" className="dasx_foldHead" onClick={() => setRunsOpen((v) => !v)}>
                  {runsOpen ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
                  <IconClockOutlineRegular size={13} />
                  <span>{t('runsTitle')}</span>
                  <span className="dasx_foldMeta">{state.runs.length}</span>
                </button>
                {runsOpen && (
                  <div className="dasx_foldBody">
                    {state.runs.length === 0 ? (
                      <div className="dasx_run">
                        <span className="dasx_hint">{t('runsEmpty')}</span>
                      </div>
                    ) : (
                      state.runs.map((run, idx) => (
                        <div key={`${run.at}-${idx}`} className="dasx_run">
                          <span className="dasx_runTime">{shortTimestamp(run.at)}</span>
                          <span className="dasx_runChip" data-status={run.status}>
                            {run.status === 'saved' ? t('runSaved') : run.status === 'error' ? t('runError') : t('runSkipped')}
                          </span>
                          <span className="dasx_runText">
                            {run.reason || '—'}
                            {Array.isArray(run.skills) && run.skills.length > 0 && (
                              <> ({run.skills.map((s) => `${s.action}:${s.name}`).join(', ')})</>
                            )}
                          </span>
                          <span className="dasx_runMeta">
                            {t('runTools').replace('{n}', String(run.toolCount ?? 0))}
                            {run.durationMs > 0 ? ` · ${(run.durationMs / 1000).toFixed(1)}s` : ''}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}

      {state.editor && (
        <SkillEditorModal
          t={t}
          skill={state.editor}
          onClose={() => props.closeEditor()}
          onSave={(payload) => props.saveEditor(payload)}
        />
      )}

      {state.toast !== '' && (
        <div className="dasx_toast" role="status">
          <IconCheckOutlineRegular size={12} />
          <span>{state.toast}</span>
        </div>
      )}
    </div>
  );
}
