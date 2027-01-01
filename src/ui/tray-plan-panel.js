// src/ui/tray-plan-panel.js
// Compact nonmodal Plan View panel matching Section 3 of spec/tray-plan-view.md.
// Owns form inputs, live range preview, validation feedback, active range badge,
// datum-switch prompt, and keyboard behavior (Enter applies; Escape closes open
// dropdown first, then exits Plan View).

const PANEL_STYLE_ID = 'tray-plan-view-panel-styles';

function ensurePanelStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById?.(PANEL_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PANEL_STYLE_ID;
  style.textContent = `
#tray-plan-view-panel {
  position: fixed;
  top: 154px;
  right: 18px;
  z-index: 122;
  display: none;
  flex-direction: column;
  width: min(312px, calc(100vw - 24px));
  background: #ffffff;
  color: #1e293b;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.16), 0 1px 4px rgba(15, 23, 42, 0.08);
  font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
  font-size: 11.5px;
  line-height: 1.3;
}
#tray-plan-view-panel .tpv-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  border-bottom: 1px solid #e2e8f0;
  font-weight: 700;
  font-size: 12px;
}
#tray-plan-view-panel .tpv-close {
  background: transparent;
  border: none;
  color: #64748b;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  padding: 0 4px;
}
#tray-plan-view-panel .tpv-close:hover { color: #0f172a; }
#tray-plan-view-panel .tpv-body {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
}
#tray-plan-view-panel .tpv-row {
  display: grid;
  grid-template-columns: 98px 1fr;
  align-items: center;
  gap: 6px;
}
#tray-plan-view-panel .tpv-row-split {
  display: grid;
  grid-template-columns: 56px 1fr 56px 1fr;
  align-items: center;
  gap: 5px;
}
#tray-plan-view-panel .tpv-label {
  color: #475569;
  font-size: 11px;
  font-weight: 600;
}
#tray-plan-view-panel .tpv-datum {
  font-weight: 600;
  color: #0f172a;
}
#tray-plan-view-panel .tpv-input,
#tray-plan-view-panel .tpv-select {
  width: 100%;
  box-sizing: border-box;
  height: 24px;
  padding: 2px 6px;
  border: 1px solid #cbd5e1;
  border-radius: 3px;
  font: 500 11.5px/1.2 inherit;
  color: #0f172a;
  background: #ffffff;
  font-variant-numeric: tabular-nums;
}
#tray-plan-view-panel .tpv-input:focus,
#tray-plan-view-panel .tpv-select:focus {
  outline: none;
  border-color: #0284c7;
}
#tray-plan-view-panel .tpv-range {
  font-weight: 600;
  color: #0369a1;
  font-variant-numeric: tabular-nums;
}
#tray-plan-view-panel .tpv-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  padding-top: 4px;
}
#tray-plan-view-panel .tpv-btn {
  height: 24px;
  padding: 0 10px;
  border: 1px solid #cbd5e1;
  border-radius: 3px;
  background: #ffffff;
  color: #1e293b;
  font: 600 11px/1 inherit;
  cursor: pointer;
}
#tray-plan-view-panel .tpv-btn:hover:not(:disabled) { background: #f1f5f9; }
#tray-plan-view-panel .tpv-btn:disabled { opacity: 0.45; cursor: not-allowed; }
#tray-plan-view-panel .tpv-btn--primary {
  background: #0284c7;
  border-color: #0284c7;
  color: #ffffff;
}
#tray-plan-view-panel .tpv-btn--primary:hover:not(:disabled) { background: #0369a1; }
#tray-plan-view-panel .tpv-banner {
  display: none;
  font-size: 11px;
  padding: 5px 7px;
  border-radius: 3px;
}
#tray-plan-view-panel .tpv-banner--active {
  background: #eff6ff;
  border: 1px solid #93c5fd;
  color: #1e40af;
}
#tray-plan-view-panel .tpv-banner--error {
  background: #fef2f2;
  border: 1px solid #fca5a5;
  color: #991b1b;
}
#tray-plan-view-panel .tpv-banner--warn {
  background: #fffbeb;
  border: 1px solid #fcd34d;
  color: #92400e;
}
`;
  document.head.appendChild(style);
}

export function createTrayPlanPanel(ctx, controller, api) {
  ensurePanelStyles();
  const mountTarget = document.getElementById?.('app') || document.body;

  let open = false;
  let dropdownFocused = false;

  const panel = document.createElement('div');
  panel.id = 'tray-plan-view-panel';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Plan View');

  for (const ev of ['pointerdown', 'pointerup', 'click', 'dblclick', 'wheel', 'contextmenu']) {
    panel.addEventListener(ev, (e) => e.stopPropagation());
  }

  // Header
  const header = document.createElement('div');
  header.className = 'tpv-header';
  const title = document.createElement('span');
  title.textContent = 'Plan View';
  const btnClose = document.createElement('button');
  btnClose.type = 'button';
  btnClose.className = 'tpv-close';
  btnClose.textContent = '×';
  btnClose.setAttribute('aria-label', 'Exit Plan View');
  header.appendChild(title);
  header.appendChild(btnClose);

  // Body
  const body = document.createElement('div');
  body.className = 'tpv-body';

  // Active status indicator
  const activeBanner = document.createElement('div');
  activeBanner.className = 'tpv-banner tpv-banner--active';
  activeBanner.setAttribute('role', 'status');

  // Datum row
  const datumRow = document.createElement('div');
  datumRow.className = 'tpv-row';
  const datumLbl = document.createElement('span');
  datumLbl.className = 'tpv-label';
  datumLbl.textContent = 'Reference';
  const datumVal = document.createElement('span');
  datumVal.className = 'tpv-datum';
  datumVal.textContent = 'Project Base Point';
  datumRow.appendChild(datumLbl);
  datumRow.appendChild(datumVal);

  // Datum switch prompt (shown only if Shared / IFC Survey is active)
  const datumSwitchBox = document.createElement('div');
  datumSwitchBox.className = 'tpv-banner tpv-banner--warn';
  const datumSwitchText = document.createElement('span');
  datumSwitchText.textContent = 'Plan View requires Project Base Point. ';
  const btnSwitchDatum = document.createElement('button');
  btnSwitchDatum.type = 'button';
  btnSwitchDatum.className = 'tpv-btn';
  btnSwitchDatum.textContent = 'Switch to Project Base Point';
  btnSwitchDatum.addEventListener('click', () => {
    api.setCoordMode?.('project');
    sync();
  });
  datumSwitchBox.appendChild(datumSwitchText);
  datumSwitchBox.appendChild(btnSwitchDatum);

  // Elevation row
  const elevRow = document.createElement('div');
  elevRow.className = 'tpv-row';
  const elevLbl = document.createElement('label');
  elevLbl.className = 'tpv-label';
  elevLbl.htmlFor = 'tpv-elevation';
  elevLbl.textContent = 'Elevation (m)';
  const elevInput = document.createElement('input');
  elevInput.id = 'tpv-elevation';
  elevInput.type = 'text';
  elevInput.className = 'tpv-input';
  elevInput.placeholder = 'e.g. 9.500';
  elevInput.autocomplete = 'off';
  elevRow.appendChild(elevLbl);
  elevRow.appendChild(elevInput);

  // Below / Above row
  const offsetRow = document.createElement('div');
  offsetRow.className = 'tpv-row-split';
  const belowLbl = document.createElement('label');
  belowLbl.className = 'tpv-label';
  belowLbl.htmlFor = 'tpv-below';
  belowLbl.textContent = 'Below (m)';
  const belowInput = document.createElement('input');
  belowInput.id = 'tpv-below';
  belowInput.type = 'text';
  belowInput.className = 'tpv-input';
  belowInput.value = '0.500';
  belowInput.autocomplete = 'off';

  const aboveLbl = document.createElement('label');
  aboveLbl.className = 'tpv-label';
  aboveLbl.htmlFor = 'tpv-above';
  aboveLbl.textContent = 'Above (m)';
  const aboveInput = document.createElement('input');
  aboveInput.id = 'tpv-above';
  aboveInput.type = 'text';
  aboveInput.className = 'tpv-input';
  aboveInput.value = '0.500';
  aboveInput.autocomplete = 'off';
  offsetRow.appendChild(belowLbl);
  offsetRow.appendChild(belowInput);
  offsetRow.appendChild(aboveLbl);
  offsetRow.appendChild(aboveInput);

  // Visible range row
  const rangeRow = document.createElement('div');
  rangeRow.className = 'tpv-row';
  const rangeLbl = document.createElement('span');
  rangeLbl.className = 'tpv-label';
  rangeLbl.textContent = 'Visible range';
  const rangeVal = document.createElement('span');
  rangeVal.className = 'tpv-range';
  rangeVal.textContent = '—';
  rangeRow.appendChild(rangeLbl);
  rangeRow.appendChild(rangeVal);

  // Tags row
  const tagsRow = document.createElement('div');
  tagsRow.className = 'tpv-row';
  const tagsLbl = document.createElement('label');
  tagsLbl.className = 'tpv-label';
  tagsLbl.htmlFor = 'tpv-tag-mode';
  tagsLbl.textContent = 'Tags';
  const tagSelect = document.createElement('select');
  tagSelect.id = 'tpv-tag-mode';
  tagSelect.className = 'tpv-select';
  for (const [val, label] of [
    ['unique', 'Unique Tag'],
    ['system', 'System Tag'],
    ['both', 'Both'],
    ['off', 'Off'],
  ]) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    tagSelect.appendChild(opt);
  }
  tagsRow.appendChild(tagsLbl);
  tagsRow.appendChild(tagSelect);

  // Feedback banners
  const errorBanner = document.createElement('div');
  errorBanner.className = 'tpv-banner tpv-banner--error';
  errorBanner.setAttribute('role', 'alert');

  const warnBanner = document.createElement('div');
  warnBanner.className = 'tpv-banner tpv-banner--warn';
  warnBanner.setAttribute('role', 'status');

  // Action buttons
  const actionsRow = document.createElement('div');
  actionsRow.className = 'tpv-actions';
  const btnApply = document.createElement('button');
  btnApply.type = 'button';
  btnApply.className = 'tpv-btn tpv-btn--primary';
  btnApply.textContent = 'Apply';
  const btnFit = document.createElement('button');
  btnFit.type = 'button';
  btnFit.className = 'tpv-btn';
  btnFit.textContent = 'Fit plan';
  btnFit.disabled = true;
  const btnExit = document.createElement('button');
  btnExit.type = 'button';
  btnExit.className = 'tpv-btn';
  btnExit.textContent = 'Exit';
  actionsRow.appendChild(btnApply);
  actionsRow.appendChild(btnFit);
  actionsRow.appendChild(btnExit);

  body.appendChild(activeBanner);
  body.appendChild(datumRow);
  body.appendChild(datumSwitchBox);
  body.appendChild(elevRow);
  body.appendChild(offsetRow);
  body.appendChild(rangeRow);
  body.appendChild(tagsRow);
  body.appendChild(errorBanner);
  body.appendChild(warnBanner);
  body.appendChild(actionsRow);

  panel.appendChild(header);
  panel.appendChild(body);
  mountTarget?.appendChild(panel);

  function syncDraftFromInputs() {
    controller.updateDraft({
      elevation: elevInput.value,
      below: belowInput.value,
      above: aboveInput.value,
    });
  }

  for (const inp of [elevInput, belowInput, aboveInput]) {
    inp.addEventListener('input', syncDraftFromInputs);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void controller.apply();
      }
    });
  }

  tagSelect.addEventListener('focus', () => { dropdownFocused = true; });
  tagSelect.addEventListener('blur', () => { dropdownFocused = false; });
  tagSelect.addEventListener('change', () => {
    void controller.setTagMode(tagSelect.value);
  });

  btnApply.addEventListener('click', () => {
    void controller.apply();
  });
  btnFit.addEventListener('click', () => {
    controller.fit();
  });
  const handleExit = async () => {
    await controller.exit();
    open = false;
    panel.style.display = 'none';
  };
  btnExit.addEventListener('click', () => { void handleExit(); });
  btnClose.addEventListener('click', () => { void handleExit(); });

  function sync() {
    const st = controller.getState();
    panel.style.display = open ? 'flex' : 'none';

    if (document.activeElement !== elevInput) elevInput.value = st.draft.elevation ?? '';
    if (document.activeElement !== belowInput) belowInput.value = st.draft.below ?? '0.500';
    if (document.activeElement !== aboveInput) aboveInput.value = st.draft.above ?? '0.500';
    tagSelect.value = st.draft.tagMode || 'unique';

    datumVal.textContent = st.coordMode === 'shared' ? 'Shared (IFC Survey)' : 'Project Base Point';
    datumSwitchBox.style.display = st.datumRequiresSwitch ? 'block' : 'none';

    rangeVal.textContent = st.draftPreview || '—';
    btnApply.disabled = Boolean(st.datumRequiresSwitch || st.draftError || st.phase === 'applying');
    btnApply.textContent = st.unappliedChanges && st.active ? 'Apply *' : 'Apply';
    btnFit.disabled = !st.canFit;

    if (st.active && st.applied) {
      activeBanner.textContent = `Plan active · ${st.applied.lowerM >= 0 ? '+' : '−'}${Math.abs(st.applied.lowerM).toFixed(3)} to ${st.applied.upperM >= 0 ? '+' : '−'}${Math.abs(st.applied.upperM).toFixed(3)} m · Project Base Point`;
      activeBanner.style.display = 'block';
    } else {
      activeBanner.style.display = 'none';
    }

    const errMsg = st.error || (st.draft.elevation !== '' ? st.draftError : '');
    errorBanner.textContent = errMsg;
    errorBanner.style.display = errMsg ? 'block' : 'none';

    warnBanner.textContent = st.warning || '';
    warnBanner.style.display = st.warning ? 'block' : 'none';
  }

  const unsub = controller.onStateChange(() => sync());

  function openPanel() {
    open = true;
    controller.enter();
    sync();
    elevInput.focus?.();
  }

  function closePanel() {
    return handleExit();
  }

  function handleEscape() {
    if (!open) return false;
    if (dropdownFocused || document.activeElement === tagSelect) {
      tagSelect.blur?.();
      dropdownFocused = false;
      return true;
    }
    void handleExit();
    return true;
  }

  return {
    open: openPanel,
    close: closePanel,
    toggle() {
      if (open) void closePanel();
      else openPanel();
    },
    isOpen: () => open,
    handleEscape,
    sync,
    dispose() {
      unsub?.();
      panel.remove?.();
    },
  };
}
