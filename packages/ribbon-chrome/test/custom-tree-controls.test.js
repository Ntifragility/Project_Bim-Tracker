import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createNavisworksWorkspace } from '../src/navisworks-panels.js';

function createDomStub() {
  const byId = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      _id: '',
      get id() { return this._id; },
      set id(v) { this._id = v; if (v) byId.set(v, this); },
      className: '',
      type: '',
      value: '',
      checked: false,
      disabled: false,
      textContent: '',
      children: [],
      style: {},
      dataset: {},
      options: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      removeEventListener() {},
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      appendChild(n) {
        this.children.push(n);
        if (n.tagName === 'OPTION') this.options.push(n);
        return n;
      },
      set innerHTML(v) { if (v === '') { this.children = []; this.options = []; } },
      get innerHTML() { return ''; },
      querySelector(sel) {
        if (sel.startsWith('#')) return byId.get(sel.slice(1)) ?? null;
        return null;
      },
      querySelectorAll() { return []; },
      getBoundingClientRect: () => ({ bottom: 148, left: 0, top: 0, width: 330, height: 600 }),
      closest: () => null,
      focus() {},
    };
    return el;
  };
  const body = makeEl('body');
  const doc = {
    body,
    activeElement: null,
    createElement: (t) => makeEl(t),
    getElementById: (id) => byId.get(id) ?? null,
    addEventListener() {},
    removeEventListener() {},
  };
  body.ownerDocument = doc;
  return { doc, byId };
}

describe('Custom Selection Tree workspace opt-in', () => {
  it('omits Custom mode unless opted in, and renders Custom controls when opted in', () => {
    const stub1 = createDomStub();
    const fakeInspector = {
      getStatus: () => ({ total: 1, indexing: false }),
      getTree: () => [],
      getCustomTree: () => ({ revision: 1, nodes: [], matchKeys: [], issues: [], indexing: false }),
      getPropertyCatalog: () => ({ Identity: { Model: ['A'] } }),
      getRecords: () => [],
      getSavedSets: () => [],
      onChange: () => () => {},
    };

    createNavisworksWorkspace({ host: stub1.doc.body, inspector: fakeInspector, onSelectKeys: () => {} });
    const selDefault = stub1.byId.get('nw-tree-mode-select');
    assert.ok(selDefault);
    assert.equal(selDefault.options.some((o) => o.value === 'custom'), false);

    const stub2 = createDomStub();
    createNavisworksWorkspace({
      host: stub2.doc.body,
      inspector: fakeInspector,
      onSelectKeys: () => {},
      customTree: { enabled: true },
    });
    const selOptIn = stub2.byId.get('nw-tree-mode-select');
    assert.equal(selOptIn.options.some((o) => o.value === 'custom'), true);
  });
});
