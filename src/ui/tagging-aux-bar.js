import { patchRecord } from '../tagging/property-patch.js';
import { splitTagged } from '../tagging/family-filter.js';
// src/ui/tagging-aux-bar.js
// Docked Auxiliary Sequential Tagging Bar for Cable Tray Viewer (Revit Options Bar style).
// Zero browser prompts — define Fixed prefix + Variable counter, click elements in sequence
// (Click-to-Tag mode) or tag multi-selection in one click, and export Excel (TAG UNICO | ANCHO | LONGITUD).

import {
  formatSequentialTag,
  getNextAvailableSequence,
  allocateSequentialTags,
  compareNaturalTags,
} from '../tagging/sequential-tagger.js';
import {
  deriveEscAccFromUniqueTag,
  parseMaterialDictionaryRows,
  resolveMaterialDescription,
  roundUpMetrado1,
} from '../tagging/material-dictionary.js';
import { getAssignmentKey } from './helpers.js';
import { SUPABASE_SYNC_COMMANDS } from './supabase-sync.js';
import {
  initExcelExportDialog,
  evaluateExcelExportState,
  executeFrozenExcelExport,
} from './excel-export-dialog.js';

let inMemoryDictRules = [];
let inMemoryPattern = { prefix: 'CT01.01.', start: 1, digits: 2 };

function loadSavedDictRules() {
  return [...inMemoryDictRules];
}

function saveDictRules(rules) {
  inMemoryDictRules = Array.isArray(rules) ? [...rules] : [];
}

function loadSavedPattern() {
  return { ...inMemoryPattern };
}

function savePattern(p) {
  if (!p || typeof p !== 'object') return;
  inMemoryPattern = {
    prefix: typeof p.prefix === 'string' && p.prefix.trim() ? p.prefix : 'CT01.01.',
    start: Math.max(1, Number.parseInt(p.start, 10) || 1),
    digits: Math.max(1, Math.min(6, Number.parseInt(p.digits, 10) || 2)),
  };
}

const AUX_BAR_STYLE_ID = 'tray-tagging-aux-bar-styles';
const MAX_TAG_LENGTH = 20;

function ensureTaggingAuxBarStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById?.(AUX_BAR_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = AUX_BAR_STYLE_ID;
  style.textContent = `
#tray-tagging-aux-bar {
  position: fixed;
  top: 154px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 120;
  display: none;
  flex-direction: column;
  width: min(775px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  box-sizing: border-box;
  overflow: hidden;
  background: #ffffff;
  color: #20252b;
  border: 1px solid #c7ccd2;
  border-radius: 6px;
  box-shadow: 0 8px 22px rgba(15, 23, 42, 0.14), 0 1px 4px rgba(15, 23, 42, 0.08);
  font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
  font-size: 11px;
  line-height: 1.25;
}

#tray-tagging-aux-bar *,
#tray-tagging-aux-bar *::before,
#tray-tagging-aux-bar *::after {
  box-sizing: border-box;
}

#tray-tagging-aux-bar .tray-seq-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px 10px 5px;
}

#tray-tagging-aux-bar .tray-seq-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

#tray-tagging-aux-bar .tray-seq-title {
  margin: 0;
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.2;
  color: #111827;
}

#tray-tagging-aux-bar .tray-seq-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 3px;
  background: transparent;
  color: #4b5563;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

#tray-tagging-aux-bar .tray-seq-close:hover {
  background: #f1f5f9;
  color: #111827;
}

#tray-tagging-aux-bar .tray-seq-fields {
  display: grid;
  grid-template-columns: minmax(125px, 1fr) minmax(125px, 1fr) 56px 52px minmax(120px, 0.95fr);
  gap: 4px 7px;
  align-items: start;
}

#tray-tagging-aux-bar .tray-seq-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

#tray-tagging-aux-bar .tray-seq-label {
  font-size: 8.5px;
  font-weight: 700;
  letter-spacing: 0.03em;
  line-height: 1.15;
  text-transform: uppercase;
  color: #5b6470;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

#tray-tagging-aux-bar .tray-seq-input,
#tray-tagging-aux-bar .tray-seq-select {
  width: 100%;
  min-width: 0;
  height: 21px;
  padding: 1px 6px;
  border: 1px solid #c7ccd2;
  border-radius: 3px;
  background: #ffffff;
  color: #111827;
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.2;
}

#tray-tagging-aux-bar .tray-seq-input::placeholder {
  color: #6b7280;
  font-style: italic;
  font-weight: 400;
}

#tray-tagging-aux-bar .tray-seq-input--num {
  font-variant-numeric: tabular-nums;
}

#tray-tagging-aux-bar .tray-seq-select {
  padding-right: 4px;
  cursor: pointer;
}

#tray-tagging-aux-bar .tray-seq-preview {
  display: flex;
  align-items: center;
  min-width: 0;
  min-height: 21px;
  padding: 1px 7px;
  border: 1px solid #d5e4f5;
  border-radius: 3px;
  background: #eff6ff;
  color: #0266c8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.2;
  overflow-wrap: anywhere;
  word-break: break-word;
}

#tray-tagging-aux-bar .tray-seq-preview[data-state="muted"] {
  background: #f8fafc;
  border-color: #d8dee6;
  color: #64748b;
  font-weight: 500;
}

#tray-tagging-aux-bar .tray-seq-preview[data-state="error"] {
  background: #fef2f2;
  border-color: #fca5a5;
  color: #dc2626;
}

#tray-tagging-aux-bar .tray-seq-divider {
  height: 1px;
  background: #e2e8f0;
  margin: 0;
  border: none;
}

#tray-tagging-aux-bar .tray-seq-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 8px;
}

#tray-tagging-aux-bar .tray-seq-actions-left,
#tray-tagging-aux-bar .tray-seq-actions-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

#tray-tagging-aux-bar .tray-seq-actions-left {
  gap: 5px 9px;
}

#tray-tagging-aux-bar .tray-seq-actions-right {
  margin-left: auto;
}

#tray-tagging-aux-bar .tray-seq-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #20252b;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

#tray-tagging-aux-bar .tray-seq-check input[type="checkbox"] {
  width: 12px;
  height: 12px;
  margin: 0;
  accent-color: #0284c7;
  cursor: pointer;
}

#tray-tagging-aux-bar .tray-seq-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 20px;
  padding: 1px 8px;
  border: 1px solid #c7ccd2;
  border-radius: 3px;
  background: #ffffff;
  color: #20252b;
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.2;
  cursor: pointer;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

#tray-tagging-aux-bar .tray-seq-btn:hover:not(:disabled) {
  background: #f8fafc;
  border-color: #94a3b8;
}

#tray-tagging-aux-bar .tray-seq-btn[data-active="true"] {
  background: #eff6ff;
  border-color: #0284c7;
  color: #0369a1;
}

#tray-tagging-aux-bar .tray-seq-btn--toggle {
  font-weight: 600;
  background: #f1f5f9;
  border-color: #cbd5e1;
  color: #475569;
}

#tray-tagging-aux-bar .tray-seq-btn--toggle[data-active="true"] {
  background: #16a34a;
  border-color: #15803d;
  color: #ffffff;
}

#tray-tagging-aux-bar .tray-seq-btn--toggle[data-active="true"]:hover:not(:disabled) {
  background: #15803d;
  border-color: #166534;
}

#tray-tagging-aux-bar .tray-seq-btn--primary {
  background: #0284c7;
  border-color: #0284c7;
  color: #ffffff;
  font-weight: 600;
}

#tray-tagging-aux-bar .tray-seq-btn--primary:hover:not(:disabled) {
  background: #0369a1;
  border-color: #0369a1;
}

#tray-tagging-aux-bar .tray-seq-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

#tray-tagging-aux-bar .tray-seq-props {
  display: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  padding-top: 5px;
  border-top: 1px solid #e2e8f0;
}

#tray-tagging-aux-bar .tray-seq-props-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

#tray-tagging-aux-bar .tray-seq-props-label {
  font-size: 10px;
  font-weight: 600;
  color: #5b6470;
  white-space: nowrap;
}

#tray-tagging-aux-bar .tray-seq-props-input {
  height: 20px;
  padding: 1px 5px;
  border: 1px solid #c7ccd2;
  border-radius: 3px;
  background: #ffffff;
  color: #111827;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.2;
}

#tray-tagging-aux-bar .tray-seq-props-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
}

#tray-tagging-aux-bar .tray-seq-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding: 3px 10px;
  border-top: 1px solid #e2e8f0;
  background: #ffffff;
}

#tray-tagging-aux-bar .tray-seq-selection {
  color: #5b6470;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

#tray-tagging-aux-bar .tray-seq-footer-links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-left: auto;
}

#tray-tagging-aux-bar .tray-seq-link-btn {
  padding: 1px 2px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: #0284c7;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.2;
  cursor: pointer;
  white-space: nowrap;
}

#tray-tagging-aux-bar .tray-seq-link-btn:hover:not(:disabled) {
  color: #0369a1;
  text-decoration: underline;
}

#tray-tagging-aux-bar .tray-seq-link-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  text-decoration: none;
}

#tray-tagging-aux-bar .tray-seq-link-btn[data-busy="true"]:disabled {
  cursor: wait;
}

#tray-tagging-aux-bar .tray-seq-status {
  display: none;
  padding: 3px 10px;
  border-top: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #334155;
  font-size: 10.5px;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

#tray-tagging-aux-bar .tray-seq-status[data-tone="warning"],
#tray-tagging-aux-bar .tray-seq-status[data-tone="error"] {
  background: #fef2f2;
  border-top-color: #fecaca;
  color: #dc2626;
  font-weight: 600;
}

#tray-tagging-aux-bar :is(input:not([type="checkbox"]), select):focus-visible {
  outline: none;
  border-color: #0284c7;
  box-shadow: 0 0 0 1px #0284c7;
}

#tray-tagging-aux-bar :is(button, input[type="checkbox"]):focus-visible {
  outline: 2px solid #0284c7;
  outline-offset: 1px;
}

@media (max-width: 600px) {
  #tray-tagging-aux-bar .tray-seq-fields {
    grid-template-columns: repeat(12, minmax(0, 1fr));
  }
  #tray-tagging-aux-bar .tray-seq-field--prefix {
    grid-column: 1 / 7;
  }
  #tray-tagging-aux-bar .tray-seq-field--system {
    grid-column: 7 / 13;
  }
  #tray-tagging-aux-bar .tray-seq-field--next {
    grid-column: 1 / 4;
  }
  #tray-tagging-aux-bar .tray-seq-field--digits {
    grid-column: 4 / 7;
  }
  #tray-tagging-aux-bar .tray-seq-field--preview {
    grid-column: 7 / 13;
  }
}

@media (max-width: 420px) {
  #tray-tagging-aux-bar .tray-seq-body {
    padding: 4px 8px;
  }
  #tray-tagging-aux-bar .tray-seq-footer,
  #tray-tagging-aux-bar .tray-seq-status {
    padding-left: 8px;
    padding-right: 8px;
  }
  #tray-tagging-aux-bar .tray-seq-field--prefix,
  #tray-tagging-aux-bar .tray-seq-field--system,
  #tray-tagging-aux-bar .tray-seq-field--preview {
    grid-column: 1 / -1;
  }
  #tray-tagging-aux-bar .tray-seq-field--next {
    grid-column: 1 / 7;
  }
  #tray-tagging-aux-bar .tray-seq-field--digits {
    grid-column: 7 / 13;
  }
}
`;
  document.head.appendChild(style);
}

export function initTaggingAuxBar(ctx, dom, api) {
  const container = dom.container;
  if (!container || typeof document === 'undefined') return null;
  ensureTaggingAuxBarStyles();

  const saved = loadSavedPattern();
  let isOpen = false;
  let clickToTagActive = false;
  let planViewSuspended = false;
  let hideTaggedActive = false;
  let prefix = saved.prefix;
  let currentSeq = saved.start;
  let digits = saved.digits;
  let statusText = '';
  const undoStack = []; // Array<{ prevSeq, nextSeq, entries: Array<{ key, modelId, localId, previous, applied }> }>
  const redoStack = [];

  const mountTarget = document.getElementById('app') || document.body || container;
  const host = document.createElement('section');
  host.id = 'tray-tagging-aux-bar';
  host.className = 'tray-seq-bar';
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', 'Sequential Tagging');

  function positionBelowRibbon() {
    const ribbonEl = document.getElementById('ribbon');
    const bottom = ribbonEl ? Math.ceil(ribbonEl.getBoundingClientRect().bottom) : 148;
    host.style.top = `${Math.max(12, bottom + 8)}px`;
  }

  // Stop clicks/wheel inside bar from leaking to Three.js canvas / highlighter
  for (const ev of ['pointerdown', 'pointerup', 'click', 'dblclick', 'wheel', 'contextmenu']) {
    host.addEventListener(ev, (e) => e.stopPropagation());
  }

  const body = document.createElement('div');
  body.className = 'tray-seq-body';

  // Header
  const header = document.createElement('div');
  header.className = 'tray-seq-header';

  const titleEl = document.createElement('h2');
  titleEl.className = 'tray-seq-title';
  titleEl.textContent = 'Sequential Tagging';

  const btnClose = document.createElement('button');
  btnClose.type = 'button';
  btnClose.className = 'tray-seq-close';
  btnClose.textContent = '×';
  btnClose.title = 'Close Tagging Bar';
  btnClose.setAttribute('aria-label', 'Close Sequential Tagging');

  header.append(titleEl, btnClose);

  // Inputs grid
  const fieldsGrid = document.createElement('div');
  fieldsGrid.className = 'tray-seq-fields';

  const makeField = (modifier, labelText, control, { labelId = '' } = {}) => {
    const wrap = document.createElement('div');
    wrap.className = `tray-seq-field tray-seq-field--${modifier}`;
    const label = control.id ? document.createElement('label') : document.createElement('span');
    label.className = 'tray-seq-label';
    label.textContent = labelText;
    if (control.id) label.htmlFor = control.id;
    if (labelId) label.id = labelId;
    wrap.append(label, control);
    return { wrap, label };
  };

  const prefixInput = document.createElement('input');
  prefixInput.id = 'tray-sequential-prefix';
  prefixInput.type = 'text';
  prefixInput.className = 'tray-seq-input';
  prefixInput.maxLength = Math.max(1, MAX_TAG_LENGTH - digits);
  prefixInput.value = prefix;
  prefixInput.placeholder = 'CT01.01.';
  prefixInput.autocomplete = 'off';
  prefixInput.title = `Unique tag prefix (max ${MAX_TAG_LENGTH} chars total including sequence)`;

  const systemInput = document.createElement('input');
  systemInput.id = 'tray-sequential-system-tag';
  systemInput.type = 'text';
  systemInput.className = 'tray-seq-input';
  systemInput.maxLength = MAX_TAG_LENGTH;
  systemInput.placeholder = 'Optional';
  systemInput.autocomplete = 'off';
  systemInput.title = `Fill empty system tags only (max ${MAX_TAG_LENGTH} chars). Leave blank to keep systems unchanged.`;

  const startInput = document.createElement('input');
  startInput.id = 'tray-sequential-start';
  startInput.type = 'number';
  startInput.min = '1';
  startInput.className = 'tray-seq-input tray-seq-input--num';
  startInput.value = String(currentSeq);
  startInput.title = 'Next sequence number';

  const digitsSelect = document.createElement('select');
  digitsSelect.id = 'tray-sequential-digits';
  digitsSelect.className = 'tray-seq-select';
  digitsSelect.title = 'Sequence zero-padding digits';
  for (const d of [1, 2, 3, 4]) {
    const opt = document.createElement('option');
    opt.value = String(d);
    opt.textContent = String(d);
    if (d === digits) opt.selected = true;
    digitsSelect.appendChild(opt);
  }

  const nextPreview = document.createElement('output');
  nextPreview.id = 'tray-sequential-preview';
  nextPreview.className = 'tray-seq-preview';
  nextPreview.setAttribute('aria-labelledby', 'tray-sequential-preview-label');
  nextPreview.setAttribute('aria-live', 'polite');

  const prefixField = makeField('prefix', 'Unique tag prefix', prefixInput);
  const systemField = makeField('system', 'System tag', systemInput);
  const nextField = makeField('next', 'Next #', startInput);
  const digitsField = makeField('digits', 'Digits', digitsSelect);
  const previewWrap = document.createElement('div');
  previewWrap.className = 'tray-seq-field tray-seq-field--preview';
  const previewLabel = document.createElement('span');
  previewLabel.id = 'tray-sequential-preview-label';
  previewLabel.className = 'tray-seq-label';
  previewLabel.textContent = 'Next unique tag';
  previewWrap.append(previewLabel, nextPreview);

  fieldsGrid.append(
    prefixField.wrap,
    systemField.wrap,
    nextField.wrap,
    digitsField.wrap,
    previewWrap,
  );

  const divider = document.createElement('hr');
  divider.className = 'tray-seq-divider';

  // Actions row
  const actionsRow = document.createElement('div');
  actionsRow.className = 'tray-seq-actions';

  const actionsLeft = document.createElement('div');
  actionsLeft.className = 'tray-seq-actions-left';

  const actionsRight = document.createElement('div');
  actionsRight.className = 'tray-seq-actions-right';

  const btnClickMode = document.createElement('button');
  btnClickMode.id = 'tray-sequential-click-mode';
  btnClickMode.type = 'button';
  btnClickMode.className = 'tray-seq-btn tray-seq-btn--toggle';
  btnClickMode.title = 'Toggle Click-to-Tag mode (ON: click elements in 3D to tag; OFF: click freely without tagging)';
  btnClickMode.setAttribute('aria-pressed', 'false');

  const chkLabelsToggle = document.createElement('input');
  chkLabelsToggle.id = 'tray-sequential-labels-toggle';
  chkLabelsToggle.type = 'checkbox';
  const lblLabelsToggle = document.createElement('label');
  lblLabelsToggle.className = 'tray-seq-check';
  lblLabelsToggle.htmlFor = chkLabelsToggle.id;
  lblLabelsToggle.title = 'Toggle 3D floating tag labels visibility (keeps 3D elements visible)';
  const lblLabelsToggleText = document.createElement('span');
  lblLabelsToggleText.textContent = 'Labels';
  lblLabelsToggle.append(chkLabelsToggle, lblLabelsToggleText);

  const btnPropsToggle = document.createElement('button');
  btnPropsToggle.type = 'button';
  btnPropsToggle.className = 'tray-seq-btn';
  btnPropsToggle.textContent = 'Props';
  btnPropsToggle.title = 'Assign PLANO and SUB_TIPO properties to selected elements';
  btnPropsToggle.setAttribute('aria-expanded', 'false');

  const btnFindTags = document.createElement('button');
  btnFindTags.type = 'button';
  btnFindTags.className = 'tray-seq-btn';
  btnFindTags.textContent = 'Find';
  btnFindTags.title = 'Open Buscador de TAGs (Ctrl+F)';

  const btnUndo = document.createElement('button');
  btnUndo.type = 'button';
  btnUndo.className = 'tray-seq-btn';
  btnUndo.textContent = 'Undo';
  btnUndo.title = 'Undo last tag change (Ctrl+Z)';

  const btnClearSelected = document.createElement('button');
  btnClearSelected.type = 'button';
  btnClearSelected.className = 'tray-seq-btn';
  btnClearSelected.title = 'Remove tags from currently selected elements (Delete key; undoable with Ctrl+Z)';

  const btnTagSelected = document.createElement('button');
  btnTagSelected.type = 'button';
  btnTagSelected.className = 'tray-seq-btn tray-seq-btn--primary';

  actionsLeft.append(btnClickMode, lblLabelsToggle, btnPropsToggle, btnFindTags);
  actionsRight.append(btnUndo, btnClearSelected, btnTagSelected);
  actionsRow.append(actionsLeft, actionsRight);

  // Collapsible PLANO, REV, SUB_TIPO, ESC/ACC, TENSION & TIPO DE MATERIAL bulk property assignment drawer
  let propsDrawerOpen = false;
  let customDictRules = loadSavedDictRules();
  const propsRow = document.createElement('div');
  propsRow.className = 'tray-seq-props';

  const planoListId = 'tray-plano-datalist';
  const revListId = 'tray-rev-datalist';
  const subTipoListId = 'tray-subtipo-datalist';
  const tensionListId = 'tray-tension-datalist';
  const tipoMatListId = 'tray-tipomat-datalist';
  const planoDatalist = document.createElement('datalist');
  planoDatalist.id = planoListId;
  const revDatalist = document.createElement('datalist');
  revDatalist.id = revListId;
  const subTipoDatalist = document.createElement('datalist');
  subTipoDatalist.id = subTipoListId;
  const tensionDatalist = document.createElement('datalist');
  tensionDatalist.id = tensionListId;
  const tipoMatDatalist = document.createElement('datalist');
  tipoMatDatalist.id = tipoMatListId;

  const makePropsField = (labelText, inputEl) => {
    const wrap = document.createElement('span');
    wrap.className = 'tray-seq-props-field';
    const lbl = document.createElement('label');
    lbl.className = 'tray-seq-props-label';
    lbl.htmlFor = inputEl.id;
    lbl.textContent = labelText;
    wrap.append(lbl, inputEl);
    return wrap;
  };

  const planoInput = document.createElement('input');
  planoInput.id = 'tray-seq-prop-plano';
  planoInput.type = 'text';
  planoInput.className = 'tray-seq-props-input';
  planoInput.style.width = '176px';
  planoInput.setAttribute('list', planoListId);
  planoInput.placeholder = 'e.g. E-301';
  planoInput.title = 'PLANO (IFC Property)';

  const revInput = document.createElement('input');
  revInput.id = 'tray-seq-prop-rev';
  revInput.type = 'text';
  revInput.className = 'tray-seq-props-input';
  revInput.style.width = '48px';
  revInput.setAttribute('list', revListId);
  revInput.placeholder = 'e.g. 0';
  revInput.title = 'REV (IFC Property — Revision beside PLANO)';

  const btnApplyPlano = document.createElement('button');
  btnApplyPlano.type = 'button';
  btnApplyPlano.className = 'tray-seq-btn';
  btnApplyPlano.textContent = 'Set PLANO';

  const subTipoInput = document.createElement('input');
  subTipoInput.id = 'tray-seq-prop-subtipo';
  subTipoInput.type = 'text';
  subTipoInput.className = 'tray-seq-props-input';
  subTipoInput.style.width = '108px';
  subTipoInput.setAttribute('list', subTipoListId);
  subTipoInput.placeholder = 'e.g. CURVA 90';
  subTipoInput.title = 'SUB_TIPO (IFC Property) — entered manually';

  const btnApplySubTipo = document.createElement('button');
  btnApplySubTipo.type = 'button';
  btnApplySubTipo.className = 'tray-seq-btn';
  btnApplySubTipo.textContent = 'Set SUB_TIPO';

  const escAccInput = document.createElement('input');
  escAccInput.id = 'tray-seq-prop-escacc';
  escAccInput.type = 'text';
  escAccInput.className = 'tray-seq-props-input';
  escAccInput.style.width = '88px';
  escAccInput.placeholder = 'Bandeja / Accesorio';
  escAccInput.title = 'ESC/ACC (IFC Property) — auto-filled from .01. (Bandeja) / .02. (Accesorio) in Unique Tag, editable';

  const tensionInput = document.createElement('input');
  tensionInput.id = 'tray-seq-prop-tension';
  tensionInput.type = 'text';
  tensionInput.className = 'tray-seq-props-input';
  tensionInput.style.width = '78px';
  tensionInput.setAttribute('list', tensionListId);
  tensionInput.placeholder = 'MT / BT / CTRL';
  tensionInput.title = 'TENSION (IFC Property — type MT, BT, CTRL, INST and press Enter)';

  const tipoMaterialInput = document.createElement('input');
  tipoMaterialInput.id = 'tray-seq-prop-material';
  tipoMaterialInput.type = 'text';
  tipoMaterialInput.className = 'tray-seq-props-input';
  tipoMaterialInput.style.width = '98px';
  tipoMaterialInput.setAttribute('list', tipoMatListId);
  tipoMaterialInput.placeholder = 'FRP / GALV.';
  tipoMaterialInput.title = 'TIPO DE MATERIAL (IFC Property — type FRP or GALVANIZADO and press Enter)';

  const btnApplyBothProps = document.createElement('button');
  btnApplyBothProps.type = 'button';
  btnApplyBothProps.className = 'tray-seq-btn tray-seq-btn--primary';
  btnApplyBothProps.textContent = 'Apply Props';
  btnApplyBothProps.title = 'Apply filled IFC properties (PLANO, REV, SUB_TIPO, ESC/ACC, TENSION, TIPO DE MATERIAL) to selected elements';

  const dictFileInput = document.createElement('input');
  dictFileInput.type = 'file';
  dictFileInput.accept = '.xlsx,.xls';
  dictFileInput.style.display = 'none';

  const btnDictUpload = document.createElement('button');
  btnDictUpload.type = 'button';
  btnDictUpload.className = 'tray-seq-btn';
  btnDictUpload.title = 'Upload local Excel dictionary (SUB_TIPO -> DESCRIPCION DE MATERIAL) used when exporting Excel schedule';

  btnDictUpload.addEventListener('click', () => dictFileInput.click());
  dictFileInput.addEventListener('change', async (e) => {
    const file = e.target?.files?.[0];
    if (!file) return;
    try {
      const [{ readWorkbook }, buf] = await Promise.all([
        import('excel-io'),
        file.arrayBuffer(),
      ]);
      const wb = readWorkbook(new Uint8Array(buf));
      const rows = wb.readSheet();
      const parsed = parseMaterialDictionaryRows(rows);
      if (!parsed.length) {
        statusText = `No valid SUB_TIPO -> DESCRIPCION DE MATERIAL rows found in ${file.name}.`;
        syncUi();
        return;
      }
      customDictRules = parsed;
      saveDictRules(customDictRules);
      statusText = `Loaded ${parsed.length} material description rules from ${file.name} (applied on Excel export).`;
      syncUi();
    } catch (err) {
      statusText = `Could not parse dictionary Excel: ${err?.message || err}`;
      syncUi();
    } finally {
      dictFileInput.value = '';
    }
  });

  const propsActions = document.createElement('span');
  propsActions.className = 'tray-seq-props-actions';
  propsActions.append(btnApplyBothProps, btnDictUpload);

  propsRow.append(
    makePropsField('PLANO:', planoInput),
    makePropsField('REV:', revInput),
    btnApplyPlano,
    makePropsField('SUB_TIPO:', subTipoInput),
    btnApplySubTipo,
    makePropsField('ESC/ACC:', escAccInput),
    makePropsField('TENSION:', tensionInput),
    makePropsField('MATERIAL:', tipoMaterialInput),
    propsActions,
    dictFileInput,
    planoDatalist,
    revDatalist,
    subTipoDatalist,
    tensionDatalist,
    tipoMatDatalist,
  );

  body.append(header, fieldsGrid, divider, actionsRow, propsRow);

  // Footer
  const footer = document.createElement('div');
  footer.className = 'tray-seq-footer';

  const selectionCountEl = document.createElement('span');
  selectionCountEl.className = 'tray-seq-selection';

  const footerLinks = document.createElement('div');
  footerLinks.className = 'tray-seq-footer-links';

  const btnSyncDb = document.createElement('button');
  btnSyncDb.type = 'button';
  btnSyncDb.className = 'tray-seq-link-btn';
  btnSyncDb.textContent = SUPABASE_SYNC_COMMANDS.fromDb.label;
  btnSyncDb.title = SUPABASE_SYNC_COMMANDS.fromDb.auxTooltip;

  const btnPushDb = document.createElement('button');
  btnPushDb.type = 'button';
  btnPushDb.className = 'tray-seq-link-btn';
  btnPushDb.textContent = SUPABASE_SYNC_COMMANDS.toDb.label;
  btnPushDb.title = SUPABASE_SYNC_COMMANDS.toDb.auxTooltip;

  const btnExportExcel = document.createElement('button');
  btnExportExcel.type = 'button';
  btnExportExcel.className = 'tray-seq-link-btn';
  btnExportExcel.textContent = 'Export Excel';
  btnExportExcel.title = 'Export TAG UNICO, ANCHO, LONGITUD to Excel (.xlsx)';

  footerLinks.append(btnSyncDb, btnPushDb, btnExportExcel);
  footer.append(selectionCountEl, footerLinks);

  const statusLine = document.createElement('div');
  statusLine.className = 'tray-seq-status';
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  host.append(body, footer, statusLine);
  mountTarget.appendChild(host);
  window.addEventListener('resize', () => {
    if (isOpen) positionBelowRibbon();
  });
  window.addEventListener('rc:ribbon-collapse-changed', () => {
    if (isOpen) positionBelowRibbon();
  });

  function getAllExistingTagStrings() {
    const effective = api.getEffectiveTaggedElements?.() || [];
    return effective.map((e) => e.elementTag || '').filter(Boolean);
  }

  function getSelectedCount() {
    const map = api.getSelectedModelIdMap?.() || {};
    let total = 0;
    for (const ids of Object.values(map)) {
      total += ids instanceof Set ? ids.size : Array.isArray(ids) ? ids.length : 0;
    }
    return total;
  }

  function getSelectedTaggedEntries() {
    const map = api.getSelectedModelIdMap?.() || {};
    const selectedKeys = new Set();
    for (const [modelId, ids] of Object.entries(map)) {
      const list = ids instanceof Set ? Array.from(ids) : Array.isArray(ids) ? ids : [];
      for (const localId of list) selectedKeys.add(getAssignmentKey(modelId, Number(localId)));
    }
    if (selectedKeys.size === 0) return [];
    const effective = api.getEffectiveTaggedElements?.() || [];
    return effective.filter((item) => selectedKeys.has(getAssignmentKey(item.modelId, item.localId)));
  }

  function syncUi() {
    if (isOpen) positionBelowRibbon();
    host.style.display = isOpen ? 'flex' : 'none';
    const nextSeq = getNextAvailableSequence({
      prefix,
      startSequence: currentSeq,
      digits,
      existingTags: getAllExistingTagStrings(),
    });
    const hasPrefix = Boolean(prefix.trim());
    const hasSystem = Boolean(systemInput.value.trim());
    const generatedPreview = hasPrefix ? formatSequentialTag(prefix, nextSeq, digits) : '';
    const previewTooLong = generatedPreview.length > MAX_TAG_LENGTH;
    const previewText = hasPrefix
      ? generatedPreview
      : hasSystem ? 'System only' : 'Enter prefix';
    prefixInput.maxLength = Math.max(1, MAX_TAG_LENGTH - digits);
    nextPreview.textContent = previewText;
    nextPreview.title = previewTooLong
      ? `${previewText} (exceeds ${MAX_TAG_LENGTH}-character limit)`
      : previewText;
    nextPreview.dataset.state = previewTooLong ? 'error' : hasPrefix ? 'ready' : 'muted';

    btnClickMode.textContent = planViewSuspended
      ? 'Click: Suspended (Plan)'
      : clickToTagActive
        ? 'Click: ON'
        : 'Click: OFF';
    btnClickMode.dataset.active = !planViewSuspended && clickToTagActive ? 'true' : 'false';
    btnClickMode.setAttribute('aria-pressed', !planViewSuspended && clickToTagActive ? 'true' : 'false');
    btnClickMode.disabled = planViewSuspended;
    chkLabelsToggle.checked = Boolean(ctx.isFloatingLabelsActive);

    const selCount = getSelectedCount();
    selectionCountEl.textContent = `${selCount} element${selCount === 1 ? '' : 's'} selected`;
    btnTagSelected.textContent = `Tag selection (${selCount})`;
    btnTagSelected.disabled = planViewSuspended || selCount === 0 || (!hasPrefix && !hasSystem) || previewTooLong;

    const selTaggedCount = getSelectedTaggedEntries().length;
    btnClearSelected.textContent = `Clear (${selTaggedCount})`;
    btnClearSelected.disabled = planViewSuspended || selTaggedCount === 0;

    btnUndo.disabled = undoStack.length === 0;

    btnPropsToggle.dataset.active = propsDrawerOpen ? 'true' : 'false';
    btnPropsToggle.setAttribute('aria-expanded', propsDrawerOpen ? 'true' : 'false');
    propsRow.style.display = propsDrawerOpen ? 'flex' : 'none';

    btnApplyPlano.textContent = `Set PLANO (${selCount})`;
    btnApplySubTipo.textContent = `Set SUB_TIPO (${selCount})`;
    btnApplyBothProps.textContent = `Apply Props (${selCount})`;
    btnDictUpload.textContent = customDictRules.length > 0
      ? `Dict: ${customDictRules.length} (.xlsx)`
      : 'Dict (.xlsx)';
    for (const b of [btnApplyPlano, btnApplySubTipo, btnApplyBothProps]) {
      b.disabled = selCount === 0;
    }

    // Refresh autocomplete datalists from current assignments
    if (propsDrawerOpen) {
      const planos = new Set();
      const revs = new Set();
      const subTipos = new Set();
      const tensiones = new Set(['MT', 'BT', 'CTRL', 'INST']);
      const tiposMat = new Set(['FRP', 'GALVANIZADO']);
      const allAnnotated = api.getAllAnnotatedElements?.() || Array.from(ctx.tagAssignments.values());
      for (const a of allAnnotated) {
        if (!a || a.delete === true) continue;
        if (a.plano) planos.add(a.plano);
        if (a.rev) revs.add(a.rev);
        if (a.subTipo) subTipos.add(a.subTipo);
        if (a.tension) tensiones.add(a.tension);
        if (a.tipoMaterial) tiposMat.add(a.tipoMaterial);
      }
      const fillDatalist = (dl, values) => {
        dl.innerHTML = '';
        for (const v of Array.from(values).sort()) {
          const o = document.createElement('option');
          o.value = v;
          dl.appendChild(o);
        }
      };
      fillDatalist(planoDatalist, planos);
      fillDatalist(revDatalist, revs);
      fillDatalist(subTipoDatalist, subTipos);
      fillDatalist(tensionDatalist, tensiones);
      fillDatalist(tipoMatDatalist, tiposMat);
    }

    const hasModels = (ctx.loadedModels?.length ?? 0) > 0;
    btnExportExcel.disabled = !hasModels;

    const syncBusy = !SUPABASE_SYNC_COMMANDS.fromDb.enabled(api);
    for (const dbBtn of [btnSyncDb, btnPushDb]) {
      dbBtn.disabled = syncBusy;
      dbBtn.dataset.busy = syncBusy ? 'true' : 'false';
    }

    const trimmedStatus = String(statusText || '').trim();
    const isRedStatus =
      trimmedStatus.startsWith('Already tagged') ||
      trimmedStatus.includes(`${MAX_TAG_LENGTH}-character limit`);
    statusLine.textContent = trimmedStatus;
    statusLine.dataset.tone = isRedStatus ? 'warning' : 'info';
    statusLine.style.display = trimmedStatus ? 'block' : 'none';
  }

  async function syncHideTaggedFilterLayer() {
    if (!ctx.engine?.visibility?.setFilterLayer) return;
    if (!hideTaggedActive) {
      await ctx.engine.visibility.clearFilterLayer('tagged');
    } else {
      const effective = api.getEffectiveTaggedElements?.() || [];
      const taggedMap = {};
      for (const item of effective) {
        if (!item.modelId || item.localId === undefined) continue;
        if (!taggedMap[item.modelId]) taggedMap[item.modelId] = new Set();
        taggedMap[item.modelId].add(Number(item.localId));
      }
      await ctx.engine.visibility.setFilterLayer('tagged', taggedMap);
    }
    await api.refreshFloatingLabels?.();
    api.reviztoToolbar?.update?.();
  }

  async function toggleHideTagged() {
    hideTaggedActive = !hideTaggedActive;
    await syncHideTaggedFilterLayer();
    const count = (api.getEffectiveTaggedElements?.() || []).length;
    statusText = hideTaggedActive
      ? `Hidden ${count} tagged element${count === 1 ? '' : 's'} (untagged remain visible).`
      : 'Restored visibility of all tagged elements.';
    syncUi();
    return hideTaggedActive;
  }

  let noticeTimer;
  function alreadyTagged(tag) {
    clearTimeout(noticeTimer);
    const text = 'Already tagged · ' + tag;
    statusText = text;
    syncUi();
    noticeTimer = setTimeout(() => {
      if (statusText !== text) return;
      statusText = '';
      syncUi();
    }, 3000);
  }

  function commitElements(selection) {
    if (!selection?.length) return false;
    const system = systemInput.value.trim().slice(0, MAX_TAG_LENGTH);
    if (!prefix.trim() && !system) {
      statusText = 'Enter a fixed prefix or a system tag.';
      syncUi();
      return false;
    }

    // Read once per element. Both field checks use the same pre-edit snapshot.
    const rows = new Map();
    for (const el of selection) {
      const key = getAssignmentKey(el.modelId, el.localId);
      if (rows.has(key)) continue;
      const previous = ctx.tagAssignments.get(key) ?? null;
      const base = api.getEffectiveElementRecord?.(el.modelId, el.localId) ?? previous ?? el;
      rows.set(key, {key, el, previous, base});
    }
    const ordered = [...rows.values()];
    const empty = {free: [], tags: []};
    const unique = prefix.trim() ? splitTagged(ordered, row => row.base) : empty;
    const systems = system ? splitTagged(ordered, row => row.base, 'systemTag') : empty;
    const protectedFields = [];
    if (unique.tags.length) protectedFields.push(unique.tags.length + ' unique');
    if (systems.tags.length) protectedFields.push(systems.tags.length + ' system');
    if (!unique.free.length && !systems.free.length) {
      alreadyTagged(system ? protectedFields.join(', ') :
        unique.tags.length === 1 ? unique.tags[0] : unique.tags.length + ' skipped');
      return false;
    }

    const result = unique.free.length ? allocateSequentialTags({
      elements: unique.free.map(row => row.el),
      prefix, startSequence: currentSeq, digits,
      existingTags: getAllExistingTagStrings(),
    }) : {valid: true, assignments: [], nextSequence: currentSeq};
    if (!result.valid) {
      statusText = result.error;
      syncUi();
      return false;
    }
    const overLimit = result.assignments.find((a) => String(a.elementTag || '').length > MAX_TAG_LENGTH);
    if (overLimit) {
      statusText = `Tag "${overLimit.elementTag}" exceeds ${MAX_TAG_LENGTH}-character limit (${overLimit.elementTag.length}/${MAX_TAG_LENGTH}).`;
      syncUi();
      return false;
    }
    if (result.assignments.length && api.rejectTagConflict?.(result.assignments)) return false;
    result.assignments.forEach((assignment, i) => { unique.free[i].generated = assignment; });
    for (const row of systems.free) row.fillSystem = true;

    // A combined assignment is a single undoable edit, even in a mixed selection.
    const snapshotEntries = [];
    for (const {key, el, previous, base, generated, fillSystem} of ordered) {
      if (!generated && !fillSystem) continue;
      const patch = {};
      if (generated) patch.elementTag = generated.elementTag;
      if (fillSystem) patch.systemTag = system;
      const applied = patchRecord(el, {...previous, ...base}, patch);
      if (generated) {
        applied.sequenceNumber = generated.sequenceNumber;
        applied.schemeVersion = generated.schemeVersion;
        applied.escAcc ??= deriveEscAccFromUniqueTag(generated.elementTag) ?? '';
        applied.excelRowIndex = ctx.selectedExcelRowIndex;
      }
      snapshotEntries.push({key, modelId: el.modelId, localId: el.localId, previous, applied});
    }
    redoStack.length = 0;
    for (const {key, applied} of snapshotEntries) ctx.tagAssignments.set(key, applied);
    undoStack.push({ prevSeq: currentSeq, nextSeq: result.nextSequence, entries: snapshotEntries });
    if (undoStack.length > 50) undoStack.shift();

    currentSeq = result.nextSequence;
    startInput.value = String(currentSeq);
    savePattern({ prefix, start: currentSeq, digits });

    if (system) {
      const summary = [];
      if (protectedFields.length) summary.push('Already tagged · ' + protectedFields.join(', ') + ' skipped');
      if (unique.free.length) summary.push(unique.free.length + ' unique assigned');
      if (systems.free.length) summary.push('System ' + system + ' assigned to ' + systems.free.length);
      statusText = summary.join(' · ');
    } else if (unique.tags.length) {
      statusText = 'Already tagged · ' + unique.tags.length + ' skipped · ' + unique.free.length + ' newly tagged';
    } else {
      const first = result.assignments[0];
      statusText = result.assignments.length === 1
        ? 'Tagged #' + first.localId + ' → ' + first.elementTag
        : 'Tagged ' + result.assignments.length + ' elements (' + first.elementTag + ' → ' + result.assignments.at(-1).elementTag + ')';
    }
    commitProjection({ clearSelectionWhenHidden: true });
    return true;
  }

  function undoLast() {
    const batch = undoStack.pop();
    if (!batch) return false;
    redoStack.push(batch);
    if (redoStack.length > 50) redoStack.shift();

    for (const item of batch.entries) {
      if (item.previous) ctx.tagAssignments.set(item.key, item.previous);
      else ctx.tagAssignments.delete(item.key);
    }
    currentSeq = batch.prevSeq;
    startInput.value = String(currentSeq);
    savePattern({ prefix, start: currentSeq, digits });
    statusText = `Undid ${batch.entries.length} tag change${batch.entries.length === 1 ? '' : 's'} (counter back to ${currentSeq}).`;
    const singleUndone = batch.entries.length === 1 ? batch.entries[0] : null;
    commitProjection({ tone: 'success', selectAfter: singleUndone });
    return true;
  }

  function commitProjection({ tone = 'success', clearSelectionWhenHidden = false, selectAfter = null } = {}) {
    api.renderExcelTable?.();
    api.updateTagAssignmentUi?.(statusText, tone);
    api.refreshValidationReportIfOpen?.();
    api.refreshTaggedTrayHighlights?.();
    api.refreshSelectedPropertiesTag?.();
    api.refreshRibbon?.();
    api.tagFinder?.refresh?.();
    api.sessionAutosave?.scheduleSave?.();
    api.supabaseSync?.captureKnownTags?.();

    if (hideTaggedActive) {
      const revision = ctx.selectionRevision;
      void syncHideTaggedFilterLayer().then(() => {
        if (ctx.selectionRevision !== revision) return;
        if (clearSelectionWhenHidden) {
          void api.applySelectionMap({}, { source: 'hide-tagged' });
        } else if (selectAfter?.modelId && selectAfter?.localId !== undefined) {
          void api.selectElementFromUi?.(selectAfter.modelId, Number(selectAfter.localId), {
            source: 'undo',
            additive: false,
            zoom: false,
          });
        }
      });
    } else {
      api.reviztoToolbar?.update?.();
    }
    syncUi();
  }

  function unassignElements(elements) {
    if (!elements || elements.length === 0) return false;
    api.supabaseSync?.captureKnownTags?.();
    const prevSeq = currentSeq;
    const snapshotEntries = [];
    for (const item of elements) {
      if (!item?.modelId || item.localId === undefined) continue;
      const key = getAssignmentKey(item.modelId, item.localId);
      const prev = ctx.tagAssignments.has(key) ? { ...ctx.tagAssignments.get(key) } : null;
      const base = api.getEffectiveElementRecord?.(item.modelId, item.localId) ?? prev ?? item;
      if (base.delete || !String(base.elementTag ?? '').trim()) continue;
      const applied = patchRecord(item, { ...prev, ...base }, { elementTag: '' });
      snapshotEntries.push({
        key,
        modelId: item.modelId,
        localId: Number(item.localId),
        previous: prev,
        applied,
      });
      ctx.tagAssignments.set(key, applied);
    }
    if (!snapshotEntries.length) return false;

    // Recalculate next available sequence from 1 so deleting the latest tag (e.g. .01)
    // reclaims that sequence number instead of climbing 02 -> 03 -> 04.
    currentSeq = getNextAvailableSequence({
      prefix,
      startSequence: 1,
      digits,
      existingTags: getAllExistingTagStrings(),
    });
    startInput.value = String(currentSeq);
    savePattern({ prefix, start: currentSeq, digits });

    redoStack.length = 0;
    undoStack.push({ type: 'unassign', prevSeq, nextSeq: currentSeq, entries: snapshotEntries });
    if (undoStack.length > 50) undoStack.shift();

    statusText = `Cleared tag${snapshotEntries.length === 1 ? '' : 's'} from ${snapshotEntries.length} element${snapshotEntries.length === 1 ? '' : 's'} (next #${currentSeq}; Ctrl+Z to undo).`;
    commitProjection({ tone: 'success' });
    return true;
  }

  function clearSelectedTags() {
    if (!api.selectionConfirmed()) return false;
    const tagged = getSelectedTaggedEntries();
    if (!tagged.length) {
      statusText = 'No tagged elements in current selection.';
      syncUi();
      return false;
    }
    return unassignElements(tagged);
  }

  function setElementsUniqueTag(elements, { elementTag = '' } = {}) {
    if (!elements?.length) return false;
    const cleanTag = String(elementTag ?? '').trim();
    if (!cleanTag || cleanTag === '-') return unassignElements(elements);
    const { free, tags } = splitTagged(elements, el => api.getEffectiveElementRecord(el.modelId, el.localId) ?? el);
    if (!free.length) {
      alreadyTagged(tags.length === 1 ? tags[0] : tags.length + ' skipped');
      return false;
    }
    const applied = setElementsProperties(free, { elementTag: cleanTag });
    if (applied && tags.length) alreadyTagged(tags.length + ' skipped');
    return applied;
  }

  function editElementTag(element, opts = {}) {
    if (!element?.modelId || element.localId === undefined) return false;
    // Explicit edits can replace a value. Assignment commands only fill empty fields.
    return setElementsProperties([element], { elementTag: opts.elementTag ?? '' });
  }

  function applySyncedElementProperties(updates = [], { summaryText = '', tagChanges = [], indexed = null } = {}) {
    const safeUpdates = Array.isArray(updates) ? updates : [];
    const safeTagChanges = Array.isArray(tagChanges) ? tagChanges : [];
    if (safeUpdates.length === 0 && safeTagChanges.length === 0) {
      if (summaryText) {
        statusText = summaryText;
        api.updateTagAssignmentUi?.(statusText, 'success');
        syncUi();
      }
      return { appliedCount: 0 };
    }

    const byKey = new Map();
    for (const u of safeUpdates) {
      if (!u?.modelId || u.localId === undefined || !u.after) continue;
      const localId = Number(u.localId);
      const key = getAssignmentKey(u.modelId, localId);
      byKey.set(key, { modelId: u.modelId, localId, ifcGlobalId: u.ifcGlobalId || '', uniqueTag: u.uniqueTag, after: u.after });
    }
    for (const tc of safeTagChanges) {
      if (!tc?.modelId || tc.localId === undefined) continue;
      const localId = Number(tc.localId);
      const key = getAssignmentKey(tc.modelId, localId);
      const existingEntry = byKey.get(key) || { modelId: tc.modelId, localId, ifcGlobalId: tc.ifcGlobalId || '', after: {} };
      existingEntry.afterTag = String(tc.afterTag ?? '').trim();
      existingEntry.hasTagChange = true;
      byKey.set(key, existingEntry);
    }

    const snapshotEntries = [];
    for (const [key, u] of byKey.entries()) {
      const prev = ctx.tagAssignments.has(key) ? { ...ctx.tagAssignments.get(key) } : null;
      const base = api.getEffectiveElementRecord?.(u.modelId, u.localId) || prev || indexed?.get(u.ifcGlobalId);
      const isGlobalIdSync = Boolean(u.ifcGlobalId || u.hasTagChange);
      const cleanTag = String(base?.elementTag || u.uniqueTag || '').trim();
      if (!isGlobalIdSync && (base?.delete || (base && !base.elementTag))) continue;

      const patch = {
        subTipo: u.after?.subTipo ?? undefined,
        escAcc: u.after?.escAcc ?? undefined,
        tension: u.after?.tension ?? undefined,
      };
      if (u.hasTagChange) {
        patch.elementTag = u.afterTag;
      }
      const applied = patchRecord(
        { modelId: u.modelId, localId: u.localId, globalId: u.ifcGlobalId || base?.globalId || '' },
        base || {
          elementTag: u.hasTagChange ? u.afterTag : cleanTag,
        },
        patch,
      );
      snapshotEntries.push({
        key,
        modelId: u.modelId,
        localId: u.localId,
        previous: prev,
        applied,
      });
    }

    if (!snapshotEntries.length) return { appliedCount: 0 };

    // Validate IFC-wide UNIQUE TAG uniqueness before committing any confirmed tag changes
    if (safeTagChanges.length > 0 && api.rejectTagConflict?.(snapshotEntries.map((e) => e.applied))) {
      return { appliedCount: 0, rejected: true };
    }

    for (const entry of snapshotEntries) {
      ctx.tagAssignments.set(entry.key, entry.applied);
    }

    redoStack.length = 0;
    undoStack.push({
      type: 'supabase-sync',
      prevSeq: currentSeq,
      nextSeq: currentSeq,
      entries: snapshotEntries,
    });
    if (undoStack.length > 50) undoStack.shift();

    statusText =
      summaryText ||
      `Synchronized SUB_TIPO, TENSION, ESC/ACC across ${snapshotEntries.length} element${snapshotEntries.length === 1 ? '' : 's'} (Ctrl+Z to undo).`;
    commitProjection({ tone: 'success' });
    return { appliedCount: snapshotEntries.length };
  }

  function setElementsProperties(elements, patch = {}) {
    if (api.selectionConfirmed?.() === false) return false;
    const entries = [];
    for (const el of elements || []) {
      if (!el?.modelId || !Number.isInteger(Number(el.localId))) return false;
      const key = getAssignmentKey(el.modelId, el.localId);
      const previous = ctx.tagAssignments.get(key) || null;
      const base = { ...previous, ...api.getEffectiveElementRecord(el.modelId, el.localId) };
      // Keep a supplied selection value when no saved or pending record exists.
      if (base.systemTag === undefined && el.systemTag !== undefined) base.systemTag = el.systemTag;
      if (base.elementTag === undefined && el.elementTag !== undefined) base.elementTag = el.elementTag;
      const applied = patchRecord(el, base, patch);
      if (Object.keys(patch).every(k => (applied[k] ?? '') === (base[k] ?? ''))) continue;
      entries.push({ key, modelId: el.modelId, localId: Number(el.localId), previous, applied });
    }
    if (!entries.length) return false;
    if (patch.elementTag !== undefined && api.rejectTagConflict?.(entries.map(e => e.applied))) return false;
    for (const {key, applied} of entries) {
      ctx.tagAssignments.set(key, applied);
    }
    redoStack.length = 0;
    undoStack.push({ type: 'props', prevSeq: currentSeq, nextSeq: currentSeq, entries });
    if (undoStack.length > 50) undoStack.shift();
    statusText = 'Updated ' + entries.length + ' · Ctrl+Z to undo';
    commitProjection({ tone: 'success' });
    return true;
  }

  function redoLast() {
    const batch = redoStack.pop();
    if (!batch) return false;
    undoStack.push(batch);
    if (undoStack.length > 50) undoStack.shift();

    for (const item of batch.entries) {
      // Replaying a clear restores the same one-click protection as the original
      // edit, even when unassignment removes the pending record entirely.
      if (item.applied) ctx.tagAssignments.set(item.key, { ...item.applied });
      else ctx.tagAssignments.delete(item.key);
    }
    currentSeq = batch.nextSeq ?? currentSeq;
    startInput.value = String(currentSeq);
    savePattern({ prefix, start: currentSeq, digits });
    statusText = `Redid ${batch.entries.length} tag change${batch.entries.length === 1 ? '' : 's'} (next #${currentSeq}).`;
    commitProjection({ tone: 'success', clearSelectionWhenHidden: batch.type !== 'unassign' });
    return true;
  }

  const excelExportDialog = initExcelExportDialog(ctx, api, {
    getCustomDictRules: () => customDictRules,
    onStatus: (msg, tone = 'info') => {
      statusText = msg;
      api.updateTagAssignmentUi?.(msg, tone);
      syncUi();
    },
  });

  async function exportExcelSchedule(options = {}) {
    if (options && options.headless === true) {
      const evaluated = evaluateExcelExportState(ctx, api, options);
      return executeFrozenExcelExport(ctx, api, evaluated, {
        customDictRules,
        returnBytes: Boolean(options.returnBytes),
        onProgress: (msg) => {
          statusText = msg;
          syncUi();
        },
      });
    }
    return excelExportDialog.open(options);
  }

  // Input handlers
  systemInput.addEventListener('input', () => {
    if (systemInput.value.length > MAX_TAG_LENGTH) {
      systemInput.value = systemInput.value.slice(0, MAX_TAG_LENGTH);
    }
    syncUi();
  });
  prefixInput.addEventListener('input', () => {
    const maxPrefixLen = Math.max(1, MAX_TAG_LENGTH - digits);
    if (prefixInput.value.length > maxPrefixLen) {
      prefixInput.value = prefixInput.value.slice(0, maxPrefixLen);
    }
    prefix = prefixInput.value;
    if (!prefix.trim()) {
      // Switching to system-only mode must not reset the unique-tag counter.
      syncUi();
      return;
    }
    // Automatically start a new prefix at its first available sequence (e.g., 01)
    // so changing prefix never skips 01 due to a previous sequence's counter.
    currentSeq = getNextAvailableSequence({
      prefix,
      startSequence: 1,
      digits,
      existingTags: getAllExistingTagStrings(),
    });
    startInput.value = String(currentSeq);
    savePattern({ prefix, start: currentSeq, digits });
    syncUi();
  });
  startInput.addEventListener('input', () => {
    currentSeq = Math.max(1, Number.parseInt(startInput.value, 10) || 1);
    savePattern({ prefix, start: currentSeq, digits });
    syncUi();
  });
  digitsSelect.addEventListener('change', () => {
    digits = Math.max(1, Math.min(6, Number.parseInt(digitsSelect.value, 10) || 2));
    const maxPrefixLen = Math.max(1, MAX_TAG_LENGTH - digits);
    prefixInput.maxLength = maxPrefixLen;
    if (prefix.length > maxPrefixLen) {
      prefix = prefix.slice(0, maxPrefixLen);
      prefixInput.value = prefix;
    }
    savePattern({ prefix, start: currentSeq, digits });
    syncUi();
  });
  btnClickMode.addEventListener('click', () => {
    clickToTagActive = !clickToTagActive;
    statusText = '';
    syncUi();
  });
  chkLabelsToggle.addEventListener('change', async () => {
    const next = Boolean(chkLabelsToggle.checked);
    await api.setFloatingLabelsActive?.(next);
    statusText = '';
    syncUi();
  });
  btnTagSelected.addEventListener('click', async () => {
    const ordered = await api.getCurrentSelectionElements?.();
    if (!ordered?.length) {
      statusText = 'Select one or more elements in 3D first.';
      syncUi();
      return;
    }
    commitElements(ordered);
  });
  btnClearSelected.addEventListener('click', () => clearSelectedTags());
  btnPropsToggle.addEventListener('click', () => {
    propsDrawerOpen = !propsDrawerOpen;
    syncUi();
    if (propsDrawerOpen) planoInput.focus();
  });
  btnFindTags.addEventListener('click', () => {
    api.tagFinder?.toggle?.();
  });
  btnSyncDb.addEventListener('click', () => {
    void SUPABASE_SYNC_COMMANDS.fromDb.run(api);
  });
  btnSyncDb.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    SUPABASE_SYNC_COMMANDS.settings.run(api);
  });
  btnPushDb.addEventListener('click', () => {
    void SUPABASE_SYNC_COMMANDS.toDb.run(api);
  });
  btnPushDb.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    SUPABASE_SYNC_COMMANDS.settings.run(api);
  });
  btnApplyPlano.addEventListener('click', async () => {
    const selected = await api.getCurrentSelectionElements?.();
    if (!selected?.length) return;
    const patch = { plano: planoInput.value };
    if (revInput.value.trim()) patch.rev = revInput.value;
    setElementsProperties(selected, patch);
  });
  btnApplySubTipo.addEventListener('click', async () => {
    const selected = await api.getCurrentSelectionElements?.();
    if (!selected?.length) return;
    setElementsProperties(selected, { subTipo: subTipoInput.value });
  });
  btnApplyBothProps.addEventListener('click', async () => {
    const selected = await api.getCurrentSelectionElements?.();
    if (!selected?.length) return;
    const patch = {};
    if (planoInput.value.trim()) patch.plano = planoInput.value;
    if (revInput.value.trim()) patch.rev = revInput.value;
    if (subTipoInput.value.trim()) patch.subTipo = subTipoInput.value;
    if (escAccInput.value.trim()) patch.escAcc = escAccInput.value;
    if (tensionInput.value.trim()) patch.tension = tensionInput.value;
    if (tipoMaterialInput.value.trim()) patch.tipoMaterial = tipoMaterialInput.value;
    if (Object.keys(patch).length === 0) {
      patch.plano = planoInput.value;
      patch.rev = revInput.value;
      patch.subTipo = subTipoInput.value;
    }
    setElementsProperties(selected, patch);
  });
  planoInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); btnApplyPlano.click(); }
  });
  revInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); btnApplyPlano.click(); }
  });
  subTipoInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); btnApplySubTipo.click(); }
  });
  for (const inp of [escAccInput, tensionInput, tipoMaterialInput]) {
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); btnApplyBothProps.click(); }
    });
  }
  btnUndo.addEventListener('click', () => undoLast());
  btnExportExcel.addEventListener('click', () => { exportExcelSchedule(); });
  btnClose.addEventListener('click', () => {
    isOpen = false;
    syncUi();
  });

  // Hook called by selection.js whenever user selects an element
  function onElementSelected(identity, multiList = [], { source = 'viewport' } = {}) {
    if (!isOpen) return;
    if (planViewSuspended || api.planView?.isActive?.()) {
      syncUi();
      return;
    }
    if (source === 'viewport' && clickToTagActive && identity && (!multiList || multiList.length <= 1)) {
      commitElements([identity]);
    } else {
      syncUi();
    }
  }

  const barApi = {
    open({ clickMode = clickToTagActive } = {}) {
      isOpen = true;
      clickToTagActive = clickMode;
      statusText = '';
      syncUi();
      prefixInput.focus();
      prefixInput.select();
    },
    close() {
      isOpen = false;
      syncUi();
    },
    toggle() {
      if (isOpen) this.close();
      else this.open();
    },
    isOpen: () => isOpen,
    isClickToTagActive: () => isOpen && clickToTagActive && !planViewSuspended,
    setPlanViewSuspended(suspended) {
      planViewSuspended = Boolean(suspended);
      syncUi();
    },
    onElementSelected,
    exportExcelSchedule,
    undoLast,
    redoLast,
    clearSelectedTags,
    unassignElements,
    editElementTag,
    setElementsUniqueTag,
    setElementsProperties,
    applySyncedElementProperties,
    setStatusMessage(msg) {
      if (typeof msg === 'string' && msg.trim()) {
        statusText = msg.trim();
        syncUi();
      }
    },
    toggleHideTagged,
    syncHideTaggedFilterLayer,
    isHideTaggedActive: () => hideTaggedActive,
    getTaggedCount: () => (api.getEffectiveTaggedElements?.() || []).length,
    getSelectedTaggedCount: () => getSelectedTaggedEntries().length,
    getPattern: () => ({ prefix, start: currentSeq, digits }),
    applyPattern(nextPattern) {
      if (!nextPattern) return;
      if (Number.isFinite(Number(nextPattern.digits))) {
        digits = Math.max(1, Math.min(6, Number.parseInt(nextPattern.digits, 10) || 2));
        digitsSelect.value = String(digits);
      }
      if (typeof nextPattern.prefix === 'string' && nextPattern.prefix.trim()) {
        const maxPrefixLen = Math.max(1, MAX_TAG_LENGTH - digits);
        prefix = nextPattern.prefix.slice(0, maxPrefixLen);
        prefixInput.value = prefix;
      }
      if (Number.isFinite(Number(nextPattern.start))) {
        currentSeq = Math.max(1, Number.parseInt(nextPattern.start, 10) || 1);
        startInput.value = String(currentSeq);
      }
      savePattern({ prefix, start: currentSeq, digits });
      syncUi();
    },
    syncUi,
  };

  api.taggingAuxBar = barApi;
  api.onElementSelectedForTagging = onElementSelected;
  api.excelExportDialog = excelExportDialog;
  api.openExcelExportDialog = (opts) => excelExportDialog.open(opts);
  api.exportTrayScheduleExcel = exportExcelSchedule;
  api.exportTagMappingTable = exportExcelSchedule;
  api.editElementTag = editElementTag;
  api.setElementsUniqueTag = setElementsUniqueTag;
  api.setElementsProperties = setElementsProperties;
  api.applySyncedElementProperties = applySyncedElementProperties;
  return barApi;
}
