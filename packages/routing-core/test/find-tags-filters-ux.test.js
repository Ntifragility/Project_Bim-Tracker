import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupFilterCatalogBySidebarCategory,
  initTagFinderPanel,
} from '../../../src/ui/tag-finder-panel.js';

function createMockNode(tagName = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const node = {
    tagName: String(tagName).toUpperCase(),
    style: {
      setProperty(k, v) {
        this[k] = v;
      },
    },
    dataset: {},
    children: [],
    value: '',
    checked: false,
    disabled: false,
    textContent: '',
    scrollHeight: 280,
    append(...items) {
      this.children.push(...items);
    },
    appendChild(item) {
      this.children.push(item);
      return item;
    },
    set innerHTML(val) {
      if (!val) this.children = [];
    },
    focus() {},
    select() {},
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    removeEventListener(name, fn) {
      const list = listeners.get(name);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatch(name, event = {}) {
      for (const fn of listeners.get(name) || []) fn(event);
    },
    getBoundingClientRect() {
      return { top: 0, left: 0, width: 340, height: this._height ?? 680, bottom: this._height ?? 680 };
    },
  };
  return node;
}

function walk(root, out = []) {
  if (!root) return out;
  out.push(root);
  for (const ch of root.children || []) walk(ch, out);
  return out;
}

test('groupFilterCatalogBySidebarCategory matches left Properties sidebar groups and property order', () => {
  const catalog = [
    { namespace: 'native', origin: 'instance', category: 'Other', property: 'Comments' },
    { namespace: 'identity', origin: 'core', category: 'Identity', property: 'Name' },
    { namespace: 'dimensions', origin: 'normalized', category: 'Dimensions', property: 'Length' },
    { namespace: 'dimensions', origin: 'normalized', category: 'Dimensions', property: 'Width' },
    { namespace: 'native', origin: 'instance', category: 'Dimensions', property: 'Bend Radius' },
    { namespace: 'native', origin: 'instance', category: 'Dimensions', property: 'Width' },
    { namespace: 'engineering', origin: 'effective', category: 'CCP_TRAY_SYSTEM', property: 'SubTipo' },
    { namespace: 'engineering', origin: 'effective', category: 'CCP_TRAY_SYSTEM', property: 'Plano' },
    { namespace: 'engineering', origin: 'effective', category: 'CCP_TRAY_SYSTEM', property: 'CCP_Tag_Unico' },
    { namespace: 'native', origin: 'instance', category: 'Constraints', property: 'Reference Level' },
    { namespace: 'native', origin: 'type', category: 'Electrical', property: 'Voltage' },
    { namespace: 'native', origin: 'instance', category: 'Electrical', property: 'Voltage' },
  ];

  const groups = groupFilterCatalogBySidebarCategory(catalog);
  assert.deepEqual(
    groups.map((g) => g.name),
    ['CCP_TRAY_SYSTEM', 'Constraints', 'Dimensions', 'Identity Data', 'Electrical', 'Other'],
  );

  // CCP_TRAY_SYSTEM canonical order
  assert.deepEqual(
    groups[0].items.map((i) => i.label),
    ['CCP_Tag_Unico', 'Plano', 'SubTipo'],
  );

  // Dimensions canonical order + native collision disambiguation
  assert.deepEqual(
    groups[2].items.map((i) => i.label),
    ['Width', 'Width (Native · Instance)', 'Length', 'Bend Radius'],
  );

  // Multi-origin native group disambiguation
  const electrical = groups.find((g) => g.name === 'Electrical');
  assert.deepEqual(
    electrical.items.map((i) => i.label),
    ['Voltage (Instance)', 'Voltage (Type)'],
  );
});

test('Find Tags renders optgroup dropdowns and vertically resizable filter splitter', (t) => {
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  t.after(() => {
    globalThis.document = oldDocument;
    globalThis.window = oldWindow;
  });

  const body = createMockNode('body');
  const doc = {
    body,
    createElement: (tag) => createMockNode(tag),
    getElementById: (id) => walk(body).find((n) => n.id === id) ?? null,
    addEventListener(name, fn) {
      body.addEventListener(name, fn);
    },
    removeEventListener(name, fn) {
      body.removeEventListener(name, fn);
    },
  };
  globalThis.document = doc;
  globalThis.window = createMockNode('window');

  const catalog = [
    { namespace: 'engineering', origin: 'effective', category: 'CCP_TRAY_SYSTEM', property: 'Plano' },
    { namespace: 'engineering', origin: 'effective', category: 'CCP_TRAY_SYSTEM', property: 'SubTipo' },
    { namespace: 'dimensions', origin: 'normalized', category: 'Dimensions', property: 'Width' },
    { namespace: 'dimensions', origin: 'normalized', category: 'Dimensions', property: 'Height' },
    { namespace: 'native', origin: 'instance', category: 'Dimensions', property: 'Bend Radius' },
  ];

  const ctx = {
    engine: {
      modelIndex: {
        getCustomFieldCatalog: () => catalog,
        getCascadingFilterResult: ({ rows }) => ({
          baseCount: 2,
          matchedRecords: [],
          matchedKeys: [],
          rowOptions: rows.map(() => ({ totalCount: 2, assignedCount: 1, unassignedCount: 1, values: [] })),
          normalizedRows: rows,
          resetRowIds: [],
        }),
      },
    },
  };
  const dom = {};
  const api = { getSelectedModelIdMap: () => ({}) };

  const finder = initTagFinderPanel(ctx, dom, api);
  finder.open('search');

  const panel = body.children.find((n) => n.id === 'tray-tag-finder-panel');
  assert.ok(panel, 'Find Tags panel should exist');
  const nodes = walk(panel);

  // Verify optgroups in first filter property select
  const firstPropSelect = nodes.find((n) => n.getAttribute('aria-label') === 'Filter 1 property');
  assert.ok(firstPropSelect, 'Filter 1 property select should render');
  const optgroups = firstPropSelect.children.filter((n) => n.tagName === 'OPTGROUP');
  assert.deepEqual(
    optgroups.map((og) => og.label),
    ['CCP_TRAY_SYSTEM', 'Dimensions'],
  );
  assert.deepEqual(
    optgroups[1].children.map((o) => o.textContent),
    ['Width', 'Height', 'Bend Radius'],
  );

  // Verify distinct colors are assigned to each filter row (including newly added rows)
  const initialRows = nodes.filter((n) => n.dataset.cascadingRow);
  assert.ok(initialRows.length >= 2, 'default cascading rows should render');
  assert.notEqual(initialRows[0].dataset.filterColor, initialRows[1].dataset.filterColor);
  const addFilterBtn = nodes.find((n) => n.textContent?.startsWith('+ Add Filter'));
  assert.ok(addFilterBtn, '+ Add Filter button should exist');
  addFilterBtn.dispatch('click');
  const updatedRows = walk(panel).filter((n) => n.dataset.cascadingRow);
  assert.equal(updatedRows.length, initialRows.length + 1);
  assert.ok(updatedRows.at(-1).dataset.filterColor, 'newly added filter row should have a color');
  assert.notEqual(updatedRows.at(-1).dataset.filterColor, updatedRows[0].dataset.filterColor);

  // Verify vertical resizer handle exists and resizes cascadingRowsBox
  const filtersBox = nodes.find((n) => n.dataset.tfFiltersBox === 'true');
  const resizer = nodes.find((n) => n.dataset.tfFilterResizer === 'true');
  assert.ok(filtersBox, 'filters box should exist');
  assert.ok(resizer, 'vertical filter resizer should exist');
  assert.equal(resizer.getAttribute('role'), 'separator');
  assert.equal(resizer.getAttribute('aria-orientation'), 'horizontal');

  // Double-click auto-fits to scrollHeight (280px), second double-click resets to auto
  resizer.dispatch('dblclick');
  assert.equal(filtersBox.style.height, '280px');
  assert.equal(filtersBox.style.maxHeight, '280px');
  resizer.dispatch('dblclick');
  assert.equal(filtersBox.style.height, '');
  assert.equal(filtersBox.style.maxHeight, '220px');
});
