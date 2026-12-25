import { compareExamples, familyPreview, sameSelection } from '../tagging/family-filter.js';
import { buildModelIdMapFromItems } from '../tagging/tag-search.js';

export function createFamilyPanel(ctx, api, button, badge) {
  const index = ctx.engine.modelIndex;
  const node = (tag, text = '', css = '') => {
    const el = document.createElement(tag);
    el.textContent = text;
    el.style.cssText = css;
    return el;
  };
  const root = node('div', '', 'display:none;flex-direction:column;gap:8px;min-height:0;overflow:auto');
  const use = button('Use selection', 'Compare one or more examples in the viewport');
  const reference = node('strong', '', 'overflow-wrap:anywhere;color:#7dd3fc');
  const hint = node('div', '', 'color:#cbd5e1');
  const list = node('div', '', 'overflow:auto;min-height:95px;max-height:32vh');
  const summary = node('div', '', 'overflow-wrap:anywhere;max-height:80px;overflow:auto');
  const select = button('Select matches', 'Replace viewport selection with this group', true);
  const input = node('input', '', 'background:#0f172a;color:white;border:1px solid #64748b;border-radius:4px;padding:6px');
  input.placeholder = 'New SUB_TIPO';
  input.setAttribute('aria-label', 'New SUB_TIPO');
  const sync = button('Sync SUB_TIPO', 'Update the selected family as one undoable edit', true);
  const message = node('div', '', 'color:#5eead4');
  message.setAttribute('role', 'status');
  for (const b of [use,select,sync]) b.style.flex = 'none';
  root.append(use,reference,hint,list,summary,select,input,sync,message);

  let seeds = [], preview, busy = false;
  const keys = new Set();
  const selection = () => ctx.highlighter?.selection?.select ?? ctx.currentSelectionMap ?? {};
  function analyze(initialize = false) {
    const records = index?.getRecords() || [];
    if (index?.getStatus().indexing) return { error: 'Indexing model properties…' };
    const live = new Set(records);
    const ref = seeds[0];
    if (seeds.some(r => !live.has(r))) return { error: 'Reference unavailable. Select examples again.' };
    if (seeds.some(r => r.ifcClassUpper !== ref.ifcClassUpper)) {
      return { error: 'Choose examples of one IFC class. Compare fittings and segments separately.' };
    }
    if (!ref) return { error: 'Select one or more examples in 3D, then click Use selection.' };
    const candidates = records.filter(r => r.ifcClassUpper === ref.ifcClassUpper);
    const rows = candidates.map(r => {
      const a = api.getEffectiveElementRecord(r.modelId, r.localId);
      return { ...r, type: r.ifcClass, plano: a?.plano, subTipo: a?.subTipo,
        tipoMaterial: a?.tipoMaterial, tension: a?.tension, escAcc: a?.escAcc, systemTag: a?.systemTag };
    });
    const lookup = new Map(candidates.map((r,i) => [r,rows[i]]));
    const examples = seeds.map(r => lookup.get(r));
    const source = examples[0];
    const fields = compareExamples(rows, examples);
    if (initialize) {
      keys.clear();
      for (const f of fields) {
        if (f.shared && ['Family','Type'].includes(f.key) && f.value !== ref.ifcClass) keys.add(f.key);
      }
      input.value = fields.find(f => f.shared && f.key === 'SUB_TIPO')?.value || '';
    }
    const valid = [...keys].every(key => fields.some(f => f.key === key && f.shared));
    const matches = valid ? familyPreview(rows,source,[...keys]).matches : [];
    return { source, fields, matches, total: rows.length };
  }

  function updateButtons() {
    const matches = preview?.matches || [];
    const value = input.value.trim();
    const count = matches.filter(r => (r.subTipo || '') !== value).length;
    select.textContent = 'Select matches (' + matches.length + ')';
    select.disabled = busy || !matches.length;
    sync.disabled = busy || ctx.selectionPending || !value || !count || !sameSelection(matches, selection());
    sync.textContent = value ? 'Sync SUB_TIPO (' + count + ' changes)' : 'Sync SUB_TIPO';
    for (const b of [select,sync]) b.style.opacity = b.disabled ? '.45' : '1';
  }

  function render(initialize = false) {
    preview = analyze(initialize);
    const { source, fields, matches, error } = preview;
    badge.textContent = String(matches?.length || 0);
    reference.textContent = error || (seeds.length + (seeds.length === 1 ? ' example · ' : ' examples · ') + source.ifcClass + ' · ' + preview.total + ' in visible models');
    for (const el of [hint,list,summary,select,input,sync]) el.hidden = !!error;
    if (error) return;
    hint.textContent = 'Check shared values to narrow the group. Counts show matches per property.';
    const offset = list.scrollTop;
    list.replaceChildren();
    const ordered = [...fields].sort((a,b) => Number(keys.has(b.key)) - Number(keys.has(a.key)));
    for (const {key,value,shared,count} of ordered) {
      const row = node('label', '', 'display:grid;grid-template-columns:auto 1fr auto;gap:6px;align-items:center;padding:5px 0;border-bottom:1px solid #334155');
      const check = node('input');
      check.type = 'checkbox';
      check.checked = keys.has(key);
      check.disabled = !check.checked && !shared;
      check.onchange = () => {
        if (check.checked) keys.add(key); else keys.delete(key);
        message.textContent = '';
        render();
      };
      const state = shared ? count + ' / ' + preview.total : 'Varies';
      row.append(check, node('span', key + ' · ' + (shared ? value : 'mixed'), 'overflow-wrap:anywhere'),
        node('small', state, !shared ? 'color:#fbbf24' : 'color:#5eead4'));
      list.append(row);
    }
    list.scrollTop = offset;
    const groups = new Map();
    for (const r of matches) groups.set(r.subTipo || 'Unassigned', (groups.get(r.subTipo || 'Unassigned') || 0) + 1);
    summary.textContent = matches.length
      ? 'SUB_TIPO · ' + [...groups].map(([k,n]) => k + ' (' + n + ')').join(' · ')
      : 'Check at least one populated property.';
    updateButtons();
  }

  function capture() {
    const map = selection();
    const ids = Object.entries(map).flatMap(([m, set]) => [...set].map(id => [m,id]));
    seeds = ids.map(pair => index?.getRecord(...pair));
    if (seeds.some(r => !r)) seeds = [];
    message.textContent = '';
    render(true);
  }
  use.onclick = capture;
  input.oninput = updateButtons;
  select.onclick = async () => {
    const target = preview.matches;
    busy = true;
    updateButtons();
    message.textContent = '';
    try {
      const ok = await api.applySelectionMap(buildModelIdMapFromItems(target), {source:'family'});
      if (!ok || !sameSelection(target, selection())) message.textContent = 'Selection incomplete. Review the filters.';
    } finally {
      busy = false;
      render();
    }
  };
  sync.onclick = () => {
    const fresh = analyze();
    const value = input.value.trim();
    if (ctx.selectionPending || api.selectionConfirmed?.() === false || !value || !fresh.matches || !sameSelection(fresh.matches, selection()) ||
        !sameSelection(preview.matches, selection()) ||
        fresh.matches.some((r,i) => r.subTipo !== preview.matches[i].subTipo)) {
      message.textContent = 'Matches changed. Review and select again.';
    } else {
      const changed = fresh.matches.filter(r => (r.subTipo || '') !== value);
      if (changed.length && api.setElementsProperties(changed, {subTipo:value})) {
        message.textContent = 'Updated ' + changed.length + ' · Ctrl+Z to undo';
      }
    }
    render();
  };
  index?.onChange?.(() => {
    if (root.style.display !== 'none' && !index.getStatus().indexing) render();
  });
  return { root, capture, render };
}
