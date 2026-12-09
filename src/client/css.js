/**
 * Theme-safe stylesheet for the Auto-Skills settings section.
 * Uses only `--dsw-alias-*` tokens so light and dark themes blend seamlessly.
 */
export const CSS_TAG_ID = 'dsh-auto-skills/auto-skills-section.css';

const css = `
.dasx_root{display:flex;flex-direction:column;gap:14px;max-width:780px;color:var(--dsw-alias-label-primary)}
.dasx_root,.dasx_root *,.dasx_root *::before,.dasx_root *::after{box-sizing:border-box}
.dasx_top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dasx_headRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dasx_head{margin:0;font-size:18px;font-weight:600;line-height:26px}
.dasx_intro{margin:4px 0 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
.dasx_pill{display:inline-flex;align-items:center;gap:5px;padding:1px 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-2)}
.dasx_pill[data-on=true]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary);background:transparent}
.dasx_pillDot{width:6px;height:6px;border-radius:50%;background:currentColor}

/* top tabs */
.dasx_tabs{display:inline-flex;padding:2px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);flex:none}
.dasx_tab{display:inline-flex;align-items:center;gap:5px;padding:4px 12px;border:0;border-radius:8px;background:0 0;font:inherit;font-size:12.5px;line-height:20px;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background .12s ease,color .12s ease}
.dasx_tab:hover{color:var(--dsw-alias-label-primary)}
.dasx_tab[data-active=true]{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:var(--dsw-shadow-lv1)}

/* notice & cards */
.dasx_notice{display:flex;gap:8px;align-items:flex-start;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-left:2px solid var(--dsw-alias-state-business-primary);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill);font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-secondary)}
.dasx_noticeIcon{flex:none;display:flex;padding-top:2px;color:var(--dsw-alias-state-business-primary)}
.dasx_panel{display:flex;flex-direction:column;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill);overflow:hidden}
.dasx_row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 14px;border-top:.5px solid var(--dsw-alias-border-l1)}
.dasx_row:first-child{border-top:0}
.dasx_rowCopy{min-width:0;flex:1}
.dasx_rowTitle{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.dasx_rowDesc{margin:2px 0 0;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.dasx_fieldBlock{display:flex;flex-direction:column;gap:5px;padding:12px 14px;border-top:.5px solid var(--dsw-alias-border-l1)}
.dasx_fieldBlock:first-child{border-top:0}
.dasx_grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.dasx_label{font-size:12.5px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-primary)}
.dasx_hint{margin:0;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-tertiary)}

/* switch */
.dasx_switch{flex:none;position:relative;width:40px;height:22px;padding:0;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-3);cursor:pointer;transition:background .15s ease,border-color .15s ease}
.dasx_switch[data-on=true]{background:var(--dsw-alias-state-business-primary);border-color:transparent}
.dasx_switch:disabled{opacity:.5;cursor:default}
.dasx_switchKnob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.28);transition:transform .15s ease}
.dasx_switch[data-on=true] .dasx_switchKnob{transform:translateX(18px)}

/* inputs */
.dasx_input,.dasx_select,.dasx_textarea{width:100%;padding:6px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-base);font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);outline:none;transition:border-color .12s ease,box-shadow .12s ease}
.dasx_input:focus,.dasx_select:focus,.dasx_textarea:focus{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 3px var(--dsw-alias-state-business-tertiary)}
.dasx_input:disabled,.dasx_select:disabled{opacity:.55;cursor:not-allowed}
.dasx_input[type=number]{font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12.5px}
.dasx_textarea{min-height:90px;resize:vertical;font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12.5px;line-height:1.55}

/* fold */
.dasx_fold{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill);overflow:hidden}
.dasx_foldHead{display:flex;align-items:center;gap:8px;width:100%;padding:10px 14px;border:0;background:transparent;font:inherit;font-size:12.5px;font-weight:500;color:var(--dsw-alias-label-secondary);cursor:pointer;text-align:left}
.dasx_foldHead:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dasx_foldMeta{margin-left:auto;font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary)}
.dasx_foldBody{border-top:.5px solid var(--dsw-alias-border-l1)}

/* workspaces */
.dasx_wsRow{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.dasx_ws{display:inline-flex;align-items:center;gap:7px;max-width:280px;padding:5px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-settings-card-fill);font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:border-color .12s ease,background .12s ease,color .12s ease}
.dasx_ws:hover{border-color:var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary)}
.dasx_ws[data-active=true]{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-label-primary)}
.dasx_wsName{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dasx_wsCount{flex:none;font-size:11px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}
.dasx_ws[data-active=true] .dasx_wsCount{color:var(--dsw-alias-state-business-primary)}
.dasx_wsDot{flex:none;width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}
.dasx_wsDot[data-ready=true]{background:var(--dsw-alias-state-success-primary)}

/* path bar */
.dasx_pathRow{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dasx_path{display:flex;align-items:center;gap:6px;min-width:0;flex:1;font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dasx_pathText{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.dasx_pathActions{display:flex;align-items:center;gap:6px;flex:none}

/* toolbar & filters */
.dasx_filters{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.dasx_search{position:relative;flex:1 1 220px;min-width:0}
.dasx_searchIcon{position:absolute;left:10px;top:50%;transform:translateY(-50%);display:flex;color:var(--dsw-alias-label-tertiary);pointer-events:none}
.dasx_searchInput{width:100%;height:34px;padding:0 28px 0 31px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);font:inherit;font-size:13px;color:var(--dsw-alias-label-primary);outline:none;transition:border-color .12s ease,box-shadow .12s ease}
.dasx_searchInput::placeholder{color:var(--dsw-alias-label-dimmed)}
.dasx_searchInput:focus{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 3px var(--dsw-alias-state-business-tertiary)}
.dasx_clear{position:absolute;right:6px;top:50%;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:50%;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dasx_clear:hover{color:var(--dsw-alias-label-primary)}
.dasx_seg{display:inline-flex;flex:none;padding:2px;border-radius:9px;background:var(--dsw-alias-bg-layer-2)}
.dasx_segBtn{padding:3px 9px;border:0;border-radius:7px;background:0 0;font:inherit;font-size:11.5px;line-height:18px;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:background .12s ease,color .12s ease}
.dasx_segBtn:hover{color:var(--dsw-alias-label-primary)}
.dasx_segBtn[data-active=true]{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-shadow-lv1)}
.dasx_chips{display:flex;flex-wrap:wrap;gap:5px}
.dasx_chip{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border:.5px solid transparent;border-radius:999px;background:var(--dsw-alias-bg-layer-2);font:inherit;font-size:11.5px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dasx_chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dasx_chip[data-active=true]{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.dasx_chipN{font-variant-numeric:tabular-nums;opacity:.75}

/* batch selection bar */
.dasx_batchBar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:7px 11px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.dasx_batchBar[data-active=true]{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary)}
.dasx_batchLeft{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dasx_batchRight{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dasx_check{width:15px;height:15px;margin:0;accent-color:var(--dsw-alias-state-business-primary);cursor:pointer;flex:none}

/* skill list & cards */
.dasx_list{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}
.dasx_card{display:flex;align-items:flex-start;gap:10px;padding:11px 12px 10px;border:.5px solid var(--dsw-alias-border-l2);border-left:2px solid var(--dsw-alias-state-business-primary);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill);transition:border-color .12s ease,background .12s ease}
.dasx_card:hover{border-color:var(--dsw-alias-border-l3)}
.dasx_card[data-selected=true]{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary)}
.dasx_card[data-archived=true]{border-left-color:var(--dsw-alias-state-idle-primary);background:var(--dsw-alias-bg-layer-1);opacity:.82}
.dasx_cardCheck{padding-top:3px}
.dasx_cardBody{min-width:0;flex:1;display:flex;flex-direction:column;gap:6px}
.dasx_cardHead{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.dasx_skillName{font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);cursor:pointer}
.dasx_skillName:hover{color:var(--dsw-alias-state-business-primary);text-decoration:underline}
.dasx_badge{padding:0 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:6px;font-size:10.5px;line-height:17px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.dasx_badge[data-kind=active]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.dasx_badge[data-kind=archived]{border-color:var(--dsw-alias-state-idle-primary);color:var(--dsw-alias-label-tertiary)}
.dasx_desc{margin:0;font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-secondary);word-break:break-word}
.dasx_tags{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.dasx_triggerChip{padding:1px 6px;border-radius:5px;background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.dasx_tagChip{padding:1px 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary)}
.dasx_foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dasx_actions{display:flex;align-items:center;gap:4px;margin-left:auto}

/* buttons */
.dasx_btn{display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border:.5px solid transparent;border-radius:7px;background:0 0;font:inherit;font-size:11.5px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease,border-color .12s ease}
.dasx_btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dasx_btn:disabled{opacity:.45;cursor:default}
.dasx_btn[data-tone=outline]{border-color:var(--dsw-alias-border-l3)}
.dasx_btn[data-tone=solid]{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-primary);color:#fff;padding:4px 12px}
.dasx_btn[data-tone=solid]:hover{opacity:.9;background:var(--dsw-alias-state-business-primary);color:#fff}
.dasx_btn[data-tone=danger]{color:var(--dsw-alias-state-error-primary)}
.dasx_btn[data-tone=danger]:hover{background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.dasx_btn[data-tone=arm]{border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-state-error-primary);color:#fff}
.dasx_btn[data-tone=arm]:hover{opacity:.92;background:var(--dsw-alias-state-error-primary);color:#fff}

/* runs */
.dasx_run{display:flex;align-items:baseline;gap:8px;padding:8px 14px;border-top:.5px solid var(--dsw-alias-border-l1);font-size:12px;line-height:18px}
.dasx_run:first-child{border-top:0}
.dasx_runTime{flex:none;font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary)}
.dasx_runChip{flex:none;padding:0 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;font-size:10.5px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.dasx_runChip[data-status=saved]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.dasx_runChip[data-status=error]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.dasx_runText{min-width:0;flex:1;color:var(--dsw-alias-label-secondary);word-break:break-word}
.dasx_runMeta{flex:none;font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:10.5px;color:var(--dsw-alias-label-tertiary)}

/* modal editor */
.dasx_overlay{position:fixed;inset:0;z-index:9200;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.52);backdrop-filter:blur(2px)}
.dasx_modal{display:flex;flex-direction:column;width:min(860px,100%);max-height:88vh;border:.5px solid var(--dsw-alias-border-l3);border-radius:14px;background:var(--dsw-alias-bg-base);box-shadow:var(--dsw-shadow-lv3,0 18px 60px rgba(0,0,0,.35));overflow:hidden}
.dasx_modalHead{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.dasx_modalTitle{margin:0;font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dasx_modalSub{padding:6px 16px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;color:var(--dsw-alias-label-tertiary);display:flex;justify-content:space-between;gap:10px}
.dasx_modalBody{flex:1 1 auto;overflow:auto;padding:14px 16px;display:flex;flex-direction:column;gap:12px}
.dasx_modalFoot{display:flex;align-items:center;gap:8px;padding:10px 16px;border-top:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.dasx_spacer{margin-left:auto}
.dasx_errText{font-size:12px;color:var(--dsw-alias-state-error-primary)}

/* states */
.dasx_skel{height:68px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-skeleton);animation:dasxPulse 1.5s ease-in-out infinite}
@keyframes dasxPulse{0%,100%{opacity:.55}50%{opacity:.9}}
.dasx_empty{display:flex;flex-direction:column;align-items:center;gap:6px;padding:28px 16px;border:.5px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);text-align:center}
.dasx_emptyIcon{display:flex;color:var(--dsw-alias-label-dimmed)}
.dasx_emptyText{margin:0;font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-tertiary);max-width:440px}
.dasx_banner{display:flex;align-items:center;gap:8px;padding:8px 11px;border-radius:9px;background:var(--dsw-alias-state-error-primary);color:#fff;font-size:12px}
.dasx_toast{position:sticky;bottom:0;align-self:flex-start;display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-base);font-size:12px;line-height:18px;box-shadow:var(--dsw-shadow-lv2)}
`;

export function installStyles(documentLike) {
  if (!documentLike) return;
  if (documentLike.querySelector(`style[data-plugin-css=${JSON.stringify(CSS_TAG_ID)}]`) !== null) return;
  const tag = documentLike.createElement('style');
  tag.dataset.plugin = 'dsh-auto-skills';
  tag.dataset.pluginCss = CSS_TAG_ID;
  tag.textContent = css;
  documentLike.head.appendChild(tag);
}
