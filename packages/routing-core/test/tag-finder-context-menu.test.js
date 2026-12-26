import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initContextMenu } from '../../../src/ui/context-menu.js';
import { initTagFinderPanel } from '../../../src/ui/tag-finder-panel.js';
import { initEscapeHandler } from '../../../src/ui/escape-handler.js';

function createDomHarness() {
  const byId = new Map();

  class MiniEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.clientX = init.clientX ?? 0;
      this.clientY = init.clientY ?? 0;
      this.button = init.button ?? 0;
      this.key = init.key ?? '';
      this.ctrlKey = Boolean(init.ctrlKey);
      this.metaKey = Boolean(init.metaKey);
      this.shiftKey = Boolean(init.shiftKey);
      this.defaultPrevented = false;
      this._stopped = false;
      this._stoppedImmediate = false;
      this.target = null;
      this.currentTarget = null;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this._stopped = true; }
    stopImmediatePropagation() { this._stopped = true; this._stoppedImmediate = true; }
  }

  class MiniNode {
    constructor(tagName) {
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.parentNode = null;
      this.children = [];
      this.dataset = {};
      this.style = { cssText: '' };
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.checked = false;
      this.indeterminate = false;
      this.focused = false;
      this._id = '';
      this._textContent = '';
      this._attrs = new Map();
      this._listeners = { capture: new Map(), bubble: new Map() };
    }
    hasAttribute(name) { return this._attrs.has(name); }
    getAttribute(name) { return this._attrs.get(name) ?? null; }
    setAttribute(name, value) { this._attrs.set(name, String(value)); }
    removeAttribute(name) { this._attrs.delete(name); }
    get id() { return this._id; }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val || '');
      if (this._id) byId.set(this._id, this);
    }
    get textContent() { return this._textContent; }
    set textContent(v) { this._textContent = String(v ?? ''); }
    get innerHTML() { return this._textContent; }
    set innerHTML(v) {
      this._textContent = String(v ?? '');
      for (const c of this.children) c.parentNode = null;
      this.children = [];
    }
    get lastChild() { return this.children[this.children.length - 1] || null; }
    appendChild(child) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    getBoundingClientRect() {
      return { top: 0, left: 0, bottom: 80, right: 200, width: 200, height: 180 };
    }
    focus() {
      this.focused = true;
      doc.activeElement = this;
    }
    select() {}
    querySelector(sel) {
      const queue = [...this.children];
      while (queue.length) {
        const node = queue.shift();
        if (sel === 'span[aria-hidden="true"]' && node.tagName === 'SPAN' && node.ariaHidden === 'true') {
          return node;
        }
        queue.push(...node.children);
      }
      return null;
    }
    findAll(pred) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (pred(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const bucket = capture ? this._listeners.capture : this._listeners.bubble;
      if (!bucket.has(type)) bucket.set(type, []);
      bucket.get(type).push(fn);
    }
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const bucket = capture ? this._listeners.capture : this._listeners.bubble;
      const list = bucket.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    _invoke(phase, ev) {
      const list = this._listeners[phase].get(ev.type);
      if (!list) return;
      for (const fn of [...list]) {
        if (ev._stoppedImmediate) break;
        ev.currentTarget = this;
        fn(ev);
      }
    }
    dispatch(ev) {
      ev.target = this;
      const chain = [];
      let cur = this;
      while (cur) {
        chain.push(cur);
        cur = cur.parentNode;
      }
      chain.push(doc);
      // Capture: top -> target
      for (let i = chain.length - 1; i >= 0; i--) {
        if (ev._stopped) break;
        chain[i]._invoke('capture', ev);
      }
      // Bubble: target -> top
      for (let i = 0; i < chain.length; i++) {
        if (ev._stopped) break;
        chain[i]._invoke('bubble', ev);
      }
      return ev;
    }
  }

  const doc = new MiniNode('#DOCUMENT');
  doc.body = new MiniNode('BODY');
  doc.appendChild(doc.body);
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new MiniNode(tag);
  doc.getElementById = (id) => byId.get(id) || null;

  const winListeners = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };

  return { doc, win, MiniNode, MiniEvent };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Find Tags Right-Click -> Canonical Context Menu & Focus Integration', () => {
  it('selects an unselected TAG on right-click, opens canonical context menu, and focuses the element', async () => {
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const { doc, win, MiniNode, MiniEvent } = createDomHarness();
    globalThis.document = doc;
    globalThis.window = win;

    try {
      const app = new MiniNode('DIV');
      app.id = 'app';
      doc.body.appendChild(app);

      const container = new MiniNode('DIV');
      container.id = 'viewer-container';
      app.appendChild(container);

      const menu = new MiniNode('DIV');
      menu.id = 'viewer-context-menu';
      menu.hidden = true;
      app.appendChild(menu);

      const focusBtn = new MiniNode('BUTTON');
      focusBtn.id = 'context-focus-item';
      const iconSpan = new MiniNode('SPAN');
      iconSpan.ariaHidden = 'true';
      iconSpan.textContent = '◎';
      const labelNode = new MiniNode('#TEXT');
      labelNode.textContent = ' Focus on Item';
      focusBtn.append(iconSpan, labelNode);

      const hideBtn = new MiniNode('BUTTON');
      const unhideBtn = new MiniNode('BUTTON');
      const isolateBtn = new MiniNode('BUTTON');
      const ghostBtn = new MiniNode('BUTTON');
      const sectionBtn = new MiniNode('BUTTON');
      const colorCtrl = new MiniNode('DIV');
      const colorInput = new MiniNode('INPUT');
      const colorHex = new MiniNode('INPUT');
      const showAllBtn = new MiniNode('BUTTON');
      menu.append(focusBtn, hideBtn, unhideBtn, isolateBtn, ghostBtn, sectionBtn, colorCtrl, showAllBtn);

      const dom = {
        container,
        viewerContextMenu: menu,
        contextFocusItem: focusBtn,
        contextHideItem: hideBtn,
        contextUnhideAll: unhideBtn,
        contextIsolateItem: isolateBtn,
        contextIsolateGhost: ghostBtn,
        contextSectionBox: sectionBtn,
        contextColorControl: colorCtrl,
        contextSelectionColor: colorInput,
        contextColorHex: colorHex,
        contextShowAll: showAllBtn,
      };

      const zoomedSingle = [];
      const focusedMaps = [];
      const modelObj = { modelId: 'm1', uuid: 'm1', visible: true };
      const ctx = {
        loadedModels: [{ uuid: 'm1', name: 'ModelA.ifc', model: modelObj, visible: true }],
        currentSelectionMap: {},
        selectedIfcElement: null,
        selectedAppearanceColor: '#f54242',
        isolationActive: false,
        lastIsolatedSelectionMap: {},
        highlighter: {
          isProgrammaticSelect: false,
          async highlightByID(_name, map) {
            ctx.currentSelectionMap = {};
            for (const [k, s] of Object.entries(map || {})) {
              ctx.currentSelectionMap[k] = new Set(Array.from(s).map(Number));
            }
          },
          async clear() { ctx.currentSelectionMap = {}; },
        },
        routingController: { setSelectedElement() {} },
        engine: {
          visibility: { getHiddenCount: () => 0, onChange() {} },
          isolation: { isIsolated: () => false },
          async focusOnSelection(map) {
            focusedMaps.push(map);
            return true;
          },
        },
      };

      const items = [
        { modelId: 'm1', localId: 101, elementTag: 'PT1.01.01', plano: 'E-301', subTipo: 'ESCALERILLA' },
        { modelId: 'm1', localId: 102, elementTag: 'PT1.01.02', plano: 'E-301', subTipo: 'CURVA 90' },
        { modelId: 'm1', localId: 201, elementTag: 'PT1.02.01', plano: 'E-302', subTipo: 'TEE' },
      ];

      const cloneMap = (m = {}) => {
        const out = {};
        for (const [k, v] of Object.entries(m || {})) {
          const arr = v instanceof Set ? Array.from(v) : Array.isArray(v) ? v : [];
          if (arr.length) out[k] = new Set(arr.map(Number));
        }
        return out;
      };
      const countMap = (m = {}) => Object.values(m).reduce((s, v) => s + (v instanceof Set ? v.size : v?.length || 0), 0);

      const api = {
        getAllAnnotatedElements: () => items,
        getSelectedModelIdMap: () => cloneMap(ctx.currentSelectionMap),
        countModelIdMapItems: countMap,
        cloneModelIdMap: cloneMap,
        areModelIdMapsEqual: () => false,
        findLoadedModelEntry: (id) => ctx.loadedModels.find((e) => e.uuid === id) || null,
        refreshLoadedModelsList() {},
        updateTagAssignmentUi() {},
        async displayElementProperties() {},
        async readElementIdentity(_m, localId) { return { modelId: 'm1', localId: Number(localId) }; },
        async zoomToElementInModel(_m, localId) { zoomedSingle.push(Number(localId)); },
        async selectElementFromUi(modelId, localId) {
          ctx.currentSelectionMap = { [modelId]: new Set([Number(localId)]) };
          ctx.selectedIfcElement = { modelId, localId: Number(localId) };
          return true;
        },
        async applySelectionMap(map) {
          ctx.currentSelectionMap = cloneMap(map);
          return true;
        },
      };

      const contextMenu = initContextMenu(ctx, dom, api);
      contextMenu.wireContextMenu();
      const finder = initTagFinderPanel(ctx, dom, api);
      const esc = initEscapeHandler(ctx, dom, api);

      // 1. Open Find Tags in Search mode and right-click unselected item #102
      finder.open('search');
      const panel = doc.getElementById('tray-tag-finder-panel');
      const row102 = panel.findAll((n) => n.dataset.tagRow === 'search' && n.dataset.localId === '102')[0];
      assert.ok(row102, 'search row for #102 rendered');

      const ctxEv = row102.dispatch(new MiniEvent('contextmenu', { clientX: 420, clientY: 260, button: 2 }));
      await flushMicrotasks();

      assert.equal(ctxEv.defaultPrevented, true);
      assert.equal(menu.hidden, false, 'canonical viewerContextMenu opens');
      assert.equal(focusBtn.hidden, false, 'Focus on Item action is visible');
      assert.equal(labelNode.textContent.trim(), 'Focus on Item');
      assert.deepEqual(Array.from(ctx.currentSelectionMap.m1), [102]);

      // 2. Click "Focus on Item" -> zooms to #102 and closes context menu
      focusBtn.dispatch(new MiniEvent('click'));
      await flushMicrotasks();

      assert.deepEqual(zoomedSingle, [102]);
      assert.equal(menu.hidden, true, 'context menu closes after focusing');
      assert.equal(finder.isOpen(), true, 'Find Tags stays open after focusing');

      // 3. Multi-selection preserved on right-click -> Focus on 2 Items calls engine.focusOnSelection
      ctx.currentSelectionMap = { m1: new Set([101, 102]) };
      finder.refresh();
      const row101 = panel.findAll((n) => n.dataset.tagRow === 'search' && n.dataset.localId === '101')[0];
      row101.dispatch(new MiniEvent('contextmenu', { clientX: 400, clientY: 200, button: 2 }));
      await flushMicrotasks();

      assert.equal(menu.hidden, false);
      assert.equal(labelNode.textContent.trim(), 'Focus on 2 Items');
      assert.deepEqual(Array.from(ctx.currentSelectionMap.m1).sort((a, b) => a - b), [101, 102]);

      focusBtn.dispatch(new MiniEvent('click'));
      await flushMicrotasks();
      assert.equal(focusedMaps.length, 1);
      assert.deepEqual(Array.from(focusedMaps[0].m1).sort((a, b) => a - b), [101, 102]);

      // 4. Tree view group header right-click selects entire group and opens menu
      ctx.currentSelectionMap = {};
      finder.open('tree');
      const grpHeader = panel.findAll((n) => n.dataset.tagGroup === 'e-301')[0];
      assert.ok(grpHeader, 'E-301 group header rendered');
      grpHeader.dispatch(new MiniEvent('contextmenu', { clientX: 350, clientY: 210, button: 2 }));
      await flushMicrotasks();

      assert.equal(menu.hidden, false);
      assert.deepEqual(Array.from(ctx.currentSelectionMap.m1).sort((a, b) => a - b), [101, 102]);
      assert.equal(labelNode.textContent.trim(), 'Focus on 2 Items');

      // 5. Capture-phase dismissal: clicking inside Find Tags panel closes the open context menu
      panel.dispatch(new MiniEvent('pointerdown', { button: 0 }));
      assert.equal(menu.hidden, true, 'clicking inside Find Tags closes context menu via capture-phase listener');

      // 6. Single-step Escape layering: 1st Esc closes context menu ONLY; 2nd Esc closes Find Tags
      grpHeader.dispatch(new MiniEvent('contextmenu', { clientX: 350, clientY: 210, button: 2 }));
      await flushMicrotasks();
      assert.equal(menu.hidden, false);
      assert.equal(finder.isOpen(), true);

      doc.body.dispatch(new MiniEvent('keydown', { key: 'Escape' }));
      assert.equal(menu.hidden, true, '1st Escape closes context menu');
      assert.equal(finder.isOpen(), true, '1st Escape leaves Find Tags open');

      doc.body.dispatch(new MiniEvent('keydown', { key: 'Escape' }));
      assert.equal(finder.isOpen(), false, '2nd Escape closes Find Tags');

      // 7. Five-row cap in Find Tags Search mode: Add Filter stops at 5 and re-enables on removal
      finder.open('search');
      const addBtn = panel.findAll((n) => n.tagName === 'BUTTON' && n.textContent.startsWith('+ Add Filter'))[0];
      assert.ok(addBtn, '+ Add Filter button exists');
      for (let k = 0; k < 5; k += 1) {
        addBtn.dispatch(new MiniEvent('click'));
      }
      const rowsAfterCap = panel.findAll((n) => Boolean(n.dataset?.cascadingRow));
      assert.equal(rowsAfterCap.length, 5, 'Find Tags caps cascading rows at 5');
      assert.equal(addBtn.disabled, true, '+ Add Filter disabled at 5 rows');

      // Removing a row re-enables + Add Filter
      const delBtns = panel.findAll((n) => n.tagName === 'BUTTON' && n.textContent === '×');
      assert.ok(delBtns.length >= 1);
      delBtns[delBtns.length - 1].dispatch(new MiniEvent('click'));
      assert.equal(panel.findAll((n) => Boolean(n.dataset?.cascadingRow)).length, 4);
      assert.equal(addBtn.disabled, false, '+ Add Filter re-enabled after removal');

      esc.destroy();
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });
});
