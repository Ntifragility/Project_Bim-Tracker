import test from 'node:test';
import assert from 'node:assert/strict';
import { initTaggingPanel } from '../../../src/ui/tagging-panel.js';
import { initTaggingAuxBar } from '../../../src/ui/tagging-aux-bar.js';

function createMockNode(tagName = 'div') {
  const classes = new Set();
  const attrs = new Map();
  return {
    tagName: String(tagName).toUpperCase(),
    style: {},
    dataset: {},
    children: [],
    value: '',
    checked: false,
    disabled: false,
    textContent: '',
    classList: {
      toggle() {},
      add: (name) => classes.add(name),
      contains: (name) => classes.has(name),
    },
    append(...items) {
      this.children.push(...items);
    },
    appendChild(item) {
      this.append(item);
      return item;
    },
    prepend(...items) {
      this.children.unshift(...items);
    },
    replaceChildren(...items) {
      this.children = items;
    },
    set innerHTML(value) {
      if (!value) this.children = [];
    },
    focus() {},
    select() {},
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
    addEventListener(name, fn) {
      this[name] = fn;
    },
    getBoundingClientRect() {
      return { bottom: 120 };
    },
  };
}

function walk(root, out = []) {
  if (!root) return out;
  out.push(root);
  for (const child of root.children || []) walk(child, out);
  return out;
}

test('Sequential Tagging toolbar layout, labels, preview, selection counts, checkboxes, and mock DB actions', async (t) => {
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  t.after(() => {
    globalThis.document = oldDocument;
    globalThis.window = oldWindow;
  });

  const head = createMockNode('head');
  const body = createMockNode('body');
  const byId = new Map();
  globalThis.document = {
    head,
    body,
    createElement: (tag) => createMockNode(tag),
    getElementById: (id) => byId.get(id) ?? walk(head).concat(walk(body)).find((n) => n.id === id) ?? null,
    addEventListener() {},
  };
  globalThis.window = createMockNode('window');

  const elements = [
    { modelId: 'M', localId: 1, elementTag: '', systemTag: '' },
    { modelId: 'M', localId: 2, elementTag: '', systemTag: '' },
    { modelId: 'M', localId: 3, elementTag: 'CT01.01.01', systemTag: 'SYS-A' },
  ];
  const model = {
    model: { modelId: 'M' },
    existingProjectTags: new Map(elements.map((el) => [el.localId, el])),
  };
  const ctx = {
    loadedModels: [model],
    tagAssignments: new Map(),
    isFloatingLabelsActive: false,
  };
  let selectedIds = [];
  let labelsCalls = [];
  let finderToggled = 0;
  let dbFromCalls = 0;
  let dbToCalls = 0;
  let dbBusy = false;

  const dom = new Proxy({}, { get: (obj, key) => (obj[key] ??= createMockNode('div')) });
  const api = {
    findLoadedModelEntry: () => model,
    selectionConfirmed: () => true,
    getSelectedModelIdMap: () => (selectedIds.length ? { M: [...selectedIds] } : {}),
    getCurrentSelectionElements: async () => elements.filter((e) => selectedIds.includes(e.localId)),
    setFloatingLabelsActive: async (next) => {
      ctx.isFloatingLabelsActive = next;
      labelsCalls.push(next);
    },
    tagFinder: {
      toggle: () => {
        finderToggled += 1;
      },
    },
    supabaseSync: {
      isBusy: () => dbBusy,
      synchronize: async () => {
        dbFromCalls += 1;
      },
      pushToRegistry: async () => {
        dbToCalls += 1;
      },
    },
  };

  initTaggingPanel(ctx, dom, api);
  api.updateTagAssignmentUi = () => {};
  const bar = initTaggingAuxBar(ctx, dom, api);
  bar.open();
  assert.equal(bar.isClickToTagActive(), false);

  const host = body.children.find((el) => el.id === 'tray-tagging-aux-bar');
  assert.ok(host, 'toolbar host should be mounted');
  assert.ok(
    head.children.some((el) => el.id === 'tray-tagging-aux-bar-styles'),
    'scoped toolbar styles should be injected into document.head',
  );

  const nodes = walk(host);
  const byIdNode = (id) => nodes.find((n) => n.id === id);
  const findByText = (text) => nodes.find((n) => n.textContent === text);

  // Header
  assert.ok(findByText('Sequential Tagging'), 'header title should say Sequential Tagging');
  const closeBtn = nodes.find((n) => n.getAttribute('aria-label') === 'Close Sequential Tagging');
  assert.ok(closeBtn, 'close button should exist with accessible label');

  // Input labels & associations
  const prefixInput = byIdNode('tray-sequential-prefix');
  const systemInput = byIdNode('tray-sequential-system-tag');
  const startInput = byIdNode('tray-sequential-start');
  const digitsSelect = byIdNode('tray-sequential-digits');
  const preview = byIdNode('tray-sequential-preview');

  const labels = nodes.filter((n) => n.tagName === 'LABEL');
  assert.equal(labels.find((l) => l.htmlFor === 'tray-sequential-prefix')?.textContent, 'Unique tag prefix');
  assert.equal(labels.find((l) => l.htmlFor === 'tray-sequential-system-tag')?.textContent, 'System tag');
  assert.equal(labels.find((l) => l.htmlFor === 'tray-sequential-start')?.textContent, 'Next #');
  assert.equal(labels.find((l) => l.htmlFor === 'tray-sequential-digits')?.textContent, 'Digits');
  assert.equal(nodes.find((n) => n.id === 'tray-sequential-preview-label')?.textContent, 'Next unique tag');
  assert.equal(systemInput.placeholder, 'Optional');
  assert.equal(preview.textContent, 'CT01.01.02', 'skips existing CT01.01.01');

  // 20-character tag restriction (prefix + sequence and system tag)
  assert.equal(prefixInput.maxLength, 18);
  assert.equal(systemInput.maxLength, 20);
  prefixInput.value = 'CT01.AREA-WEST.LEVEL-03.RACK-A.';
  prefixInput.input();
  assert.equal(prefixInput.value.length, 18);
  assert.equal(preview.textContent.length, 20);
  assert.equal(preview.textContent, 'CT01.AREA-WEST.LEV01');

  // Sequence rollover exceeding 20 chars blocks tagging with red feedback
  startInput.value = '100';
  startInput.input();
  assert.equal(preview.textContent.length, 21);
  assert.equal(preview.dataset.state, 'error');
  selectedIds = [1];
  bar.syncUi();
  assert.equal(nodes.find((n) => n.textContent?.startsWith('Tag selection')).disabled, true);
  selectedIds = [];
  startInput.value = '1';
  startInput.input();

  // Increasing digits clamps prefix so generated tag stays <= 20 chars
  digitsSelect.value = '3';
  digitsSelect.change();
  assert.equal(prefixInput.maxLength, 17);
  assert.equal(prefixInput.value.length, 17);
  assert.equal(preview.textContent.length, 20);
  digitsSelect.value = '2';
  digitsSelect.change();

  // System tag clamped to 20 chars
  systemInput.value = 'SYS-TRAY-VERY-LONG-SYSTEM-NAME-12345';
  systemInput.input();
  assert.equal(systemInput.value.length, 20);
  systemInput.value = '';
  systemInput.input();

  // Blank prefix + blank system vs populated system
  prefixInput.value = '';
  prefixInput.input();
  assert.equal(preview.textContent, 'Enter prefix');
  assert.equal(preview.dataset.state, 'muted');

  systemInput.value = 'SYS-B';
  systemInput.input();
  assert.equal(preview.textContent, 'System only');

  // Restore prefix
  prefixInput.value = 'CT01.01.';
  prefixInput.input();
  assert.equal(preview.textContent, 'CT01.01.02');
  assert.equal(preview.dataset.state, 'ready');

  bar.onElementSelected(elements[0]);
  assert.equal(elements[0].elementTag, '');
  assert.equal(elements[0].systemTag, '');
  assert.equal(preview.textContent, 'CT01.01.02');
  const btnClick = byIdNode('tray-sequential-click-mode');
  const chkLabels = byIdNode('tray-sequential-labels-toggle');
  assert.equal(btnClick.tagName, 'BUTTON');
  assert.equal(btnClick.textContent, 'Click: OFF');
  btnClick.click();
  bar.close();
  assert.equal(bar.isClickToTagActive(), false);
  bar.open();
  assert.equal(bar.isClickToTagActive(), true);
  // Already tagged feedback uses red-styled warning tone
  const styleNode = head.children.find((el) => el.id === 'tray-tagging-aux-bar-styles');
  assert.match(styleNode.textContent, /color:\s*#dc2626/, 'Already tagged status style should use red text');
  bar.onElementSelected(elements[2]);
  const statusNode = host.children.at(-1);
  assert.match(statusNode.textContent, /^Already tagged/);
  assert.equal(statusNode.dataset.tone, 'warning');

  // Selection counts (0, 1, multiple) and button enablement
  const selectionCount = nodes.find((n) => n.className === 'tray-seq-selection');
  const btnTag = nodes.find((n) => n.textContent?.startsWith('Tag selection'));
  const btnClear = nodes.find((n) => n.textContent?.startsWith('Clear ('));
  const btnUndo = findByText('Undo');
  const btnProps = findByText('Props');
  const btnFind = findByText('Find');
  const btnFromDb = findByText('From DB');
  const btnToDb = findByText('To DB');
  const btnExport = findByText('Export Excel');

  assert.equal(selectionCount.textContent, '0 elements selected');
  assert.equal(btnTag.textContent, 'Tag selection (0)');
  assert.equal(btnTag.disabled, true);
  assert.equal(btnClear.textContent, 'Clear (0)');
  assert.equal(btnClear.disabled, true);
  assert.equal(btnUndo.disabled, true);

  selectedIds = [1];
  bar.syncUi();
  assert.equal(selectionCount.textContent, '1 element selected');
  assert.equal(btnTag.textContent, 'Tag selection (1)');
  assert.equal(btnTag.disabled, false);
  assert.equal(btnClear.textContent, 'Clear (0)');
  assert.equal(btnClear.disabled, true);

  selectedIds = [1, 2, 3];
  bar.syncUi();
  assert.equal(selectionCount.textContent, '3 elements selected');
  assert.equal(btnTag.textContent, 'Tag selection (3)');
  assert.equal(btnClear.textContent, 'Clear (1)');
  assert.equal(btnClear.disabled, false);

  // Batch tag selection, clear, undo
  await btnTag.click();
  assert.equal(api.getEffectiveElementRecord('M', 1).elementTag, 'CT01.01.02');
  assert.equal(api.getEffectiveElementRecord('M', 2).elementTag, 'CT01.01.03');
  assert.equal(api.getEffectiveElementRecord('M', 3).elementTag, 'CT01.01.01', 'already tagged preserved');
  assert.equal(btnUndo.disabled, false);
  assert.equal(btnClear.textContent, 'Clear (3)');

  btnUndo.click();
  assert.equal(api.getEffectiveElementRecord('M', 1).elementTag, '');
  assert.equal(btnClear.textContent, 'Clear (1)');

  // Click: ON/OFF toggle button and Labels checkbox
  assert.equal(btnClick.textContent, 'Click: ON');
  assert.equal(btnClick.getAttribute('aria-pressed'), 'true');
  btnClick.click();
  assert.equal(bar.isClickToTagActive(), false);
  assert.equal(btnClick.textContent, 'Click: OFF');
  assert.equal(btnClick.getAttribute('aria-pressed'), 'false');
  bar.close();
  bar.open();
  assert.equal(bar.isClickToTagActive(), false);

  assert.equal(chkLabels.checked, false);
  chkLabels.checked = true;
  await chkLabels.change();
  assert.deepEqual(labelsCalls, [true]);
  assert.equal(chkLabels.checked, true);

  // Auxiliary controls: Props drawer and Find
  assert.equal(btnProps.getAttribute('aria-expanded'), 'false');
  btnProps.click();
  assert.equal(btnProps.getAttribute('aria-expanded'), 'true');
  btnFind.click();
  assert.equal(finderToggled, 1);

  // Mock DB actions & busy disabled state
  assert.equal(btnFromDb.disabled, false);
  assert.equal(btnToDb.disabled, false);
  assert.equal(btnExport.disabled, false);
  btnFromDb.click();
  btnToDb.click();
  assert.equal(dbFromCalls, 1);
  assert.equal(dbToCalls, 1);

  dbBusy = true;
  bar.syncUi();
  assert.equal(btnFromDb.disabled, true);
  assert.equal(btnToDb.disabled, true);

  // Close action
  closeBtn.click();
  assert.equal(bar.isOpen(), false);
  assert.equal(host.style.display, 'none');
});
