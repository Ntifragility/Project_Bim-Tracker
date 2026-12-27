import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRightSidebarHost, createNavisworksWorkspace } from "../src/index.js";

function createDomStub() {
  const byId = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const styleProps = {};
    const style = new Proxy(styleProps, {
      get(target, prop) {
        if (prop === "setProperty") return (k, v) => { target[k] = String(v); };
        return target[prop] ?? "";
      },
      set(target, prop, val) {
        target[prop] = val;
        return true;
      },
    });
    const el = {
      tagName: tag.toUpperCase(),
      _id: "",
      get id() { return this._id; },
      set id(v) { this._id = v; if (v) byId.set(v, this); },
      className: "",
      type: "",
      value: "",
      hidden: false,
      disabled: false,
      textContent: "",
      scrollTop: 0,
      children: [],
      options: [],
      style,
      dataset: {},
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      removeEventListener(ev, fn) {
        if (!listeners.has(ev)) return;
        listeners.set(ev, listeners.get(ev).filter((f) => f !== fn));
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      appendChild(n) {
        if (!n) return n;
        this.children.push(n);
        if (n.tagName === "OPTION") this.options.push(n);
        return n;
      },
      contains(target) {
        if (target === this) return true;
        return this.children.some((c) => c === target || c.contains?.(target));
      },
      remove() {
        this._removed = true;
      },
      set innerHTML(v) {
        this._innerHTML = v;
        if (v === "") { this.children = []; this.options = []; }
      },
      get innerHTML() { return this._innerHTML || ""; },
      querySelector(sel) {
        if (sel.startsWith("#")) return byId.get(sel.slice(1)) ?? null;
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const matchAttr = /^\[([^\]]+)\]$/.exec(sel);
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (matchAttr && ch.getAttribute?.(matchAttr[1]) !== null) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      getBoundingClientRect: () => ({ bottom: 148, left: 0, top: 0, right: 0, width: 330, height: 600 }),
      focus() {
        doc.activeElement = this;
        this._focused = true;
      },
      blur() {
        if (doc.activeElement === this) doc.activeElement = null;
      },
    };
    return el;
  };
  const head = makeEl("head");
  const body = makeEl("body");
  const doc = {
    head,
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

describe("Shared Navisworks Right Sidebar Host", () => {
  it("enforces panel exclusivity, preserves pane DOM/state across switches, and restores focus on close", () => {
    const { doc } = createDomStub();
    const opener = doc.createElement("button");
    doc.activeElement = opener;

    let closeCalls = 0;
    const host = createRightSidebarHost({
      host: doc.body,
      defaultWidth: 330,
      minWidth: 260,
      maxWidth: 560,
      onClose: () => { closeCalls += 1; },
    });

    const events = [];
    const pTree = host.registerPane("tree", {
      title: "Selection Tree",
      onShow: () => events.push("tree:show"),
      onHide: () => events.push("tree:hide"),
    });
    const pTags = host.registerPane("tags", {
      title: "Find Tags",
      onShow: () => events.push("tags:show"),
      onHide: () => events.push("tags:hide"),
    });
    const pVp = host.registerPane("viewpoints", {
      title: "Saved Viewpoints",
      onShow: () => events.push("vp:show"),
      onHide: () => events.push("vp:hide"),
    });

    const marker = doc.createElement("div");
    pTree.paneEl.appendChild(marker);

    host.activate("tree");
    assert.equal(host.isOpen(), true);
    assert.equal(host.getActiveId(), "tree");
    assert.equal(pTree.paneEl.hidden, false);
    assert.equal(pTags.paneEl.hidden, true);
    assert.equal(pVp.paneEl.hidden, true);

    host.activate("tags");
    assert.equal(host.getActiveId(), "tags");
    assert.equal(pTree.paneEl.hidden, true);
    assert.equal(pTags.paneEl.hidden, false);
    // Tree pane DOM preserved without destruction
    assert.equal(pTree.paneEl.children.includes(marker), true);

    host.activate("viewpoints");
    assert.equal(host.getActiveId(), "viewpoints");
    assert.equal(pTags.paneEl.hidden, true);
    assert.equal(pVp.paneEl.hidden, false);

    // Close restores focus to opener and guards against duplicate close calls
    assert.equal(host.close({ restoreFocus: true }), true);
    assert.equal(host.close({ restoreFocus: true }), false);
    assert.equal(closeCalls, 1);
    assert.equal(host.isOpen(), false);
    assert.equal(doc.activeElement, opener);

    // Resize bounds clamping & dock/float toggle
    host.setWidth(120);
    assert.equal(host.getWidth(), 260);
    host.setWidth(999);
    assert.equal(host.getWidth(), 560);
    assert.equal(host.isDocked(), true);
    host.toggleDocked();
    assert.equal(host.isDocked(), false);
    assert.equal(host.el.getAttribute("data-docked"), "false");

    // Teardown removes host cleanly
    host.destroy();
    assert.equal(host.el._removed, true);
  });

  it("hosted Selection Tree disclosure click expands/collapses without selecting elements", () => {
    const { doc } = createDomStub();
    const host = createRightSidebarHost({ host: doc.body });
    const selections = [];

    const fakeInspector = {
      getStatus: () => ({ indexedCount: 2, indexing: false }),
      getTree: () => [
        {
          id: "root/m1",
          label: "Model.ifc",
          kind: "model",
          count: 2,
          elementKeys: ["m1:1", "m1:2"],
          children: [
            { id: "root/m1/c1", label: "Tray 1", kind: "instance", count: 1, elementKeys: ["m1:1"], children: [] },
          ],
        },
      ],
      getPropertyCatalog: () => ({}),
      getRecords: () => [],
      getSavedSets: () => [],
      onChange: () => () => {},
    };

    const nw = createNavisworksWorkspace({
      host: doc.body,
      inspector: fakeInspector,
      rightSidebarHost: host,
      onSelectKeys: (keys) => selections.push(keys),
    });

    nw.openTree("standard");
    assert.equal(host.getActiveId(), "tree");
    const treeRows = host.el.querySelectorAll("[data-tree-node-id]");
    assert.ok(treeRows.length >= 1);

    // Find disclosure button on first row and click it with stopPropagation
    const discBtn = treeRows[0].children.find((c) => c.className === "rc-rs-disclosure");
    assert.ok(discBtn, "Expected outlined disclosure button on parent node");
    let stopped = false;
    discBtn.dispatchEvent({ type: "click", stopPropagation: () => { stopped = true; } });
    assert.equal(stopped, true);
    assert.equal(selections.length, 0, "Disclosure click must never trigger element selection");

    nw.destroy();
    host.destroy();
  });

  it("Find Items exposes origin-aware Dimensions · Instance (Size) and preserves namespace/origin on search rules", () => {
    const { doc, byId } = createDomStub();
    const fakeInspector = {
      getStatus: () => ({ indexedCount: 1, indexing: false }),
      getTree: () => [],
      getPropertyCatalog: () => ({ Dimensions: { Width: ["900 mm"] } }),
      getCustomFieldCatalog: () => [
        { key: JSON.stringify(["dimensions", "normalized", "Dimensions", "Width"]), namespace: "dimensions", origin: "normalized", category: "Dimensions", property: "Width", label: "Width · Dimensions (Normalized)", kind: "length" },
        { key: JSON.stringify(["native", "instance", "Dimensions", "Size"]), namespace: "native", origin: "instance", category: "Dimensions", property: "Size", label: "Size · Dimensions · Instance", kind: "text" },
        { key: JSON.stringify(["native", "instance", "Other", "Arc Length"]), namespace: "native", origin: "instance", category: "Other", property: "Arc Length", label: "Arc Length · Other · Instance", kind: "text" },
      ],
      getCustomFieldSuggestions: () => ["900x100-900x100"],
      getRecords: () => [],
      getSavedSets: () => [],
      onChange: () => () => {},
    };

    const nw = createNavisworksWorkspace({
      host: doc.body,
      inspector: fakeInspector,
      onSelectKeys: () => {},
    });

    nw.openFind();
    const rulesWrap = byId.get("nw-find-rules-list");
    assert.ok(rulesWrap);
    const firstRow = rulesWrap.children[0];
    const catSel = firstRow.children[1];
    assert.ok(catSel.options.some((o) => o.textContent === "Dimensions · Instance"), "Find Items exposes Dimensions · Instance");
    assert.ok(catSel.options.some((o) => o.textContent === "Dimensions (Normalized)"), "Find Items keeps Dimensions (Normalized)");

    // Select Dimensions · Instance and verify Size appears in Property select
    catSel.value = JSON.stringify(["native", "instance", "Dimensions"]);
    catSel.dispatchEvent({ type: "change" });
    const updatedRow = rulesWrap.children[0];
    const propSel = updatedRow.children[2];
    assert.ok(propSel.options.some((o) => o.value === "Size"), "Dimensions · Instance offers Size in Find Items");

    nw.destroy();
  });

  it("supports active-pane width policy (docked Find Tags up to half usable viewer) with independent width memory", () => {
    const prevWin = globalThis.window;
    globalThis.window = {
      innerWidth: 1740,
      innerHeight: 900,
      addEventListener() {},
      removeEventListener() {},
    };
    try {
      const { doc } = createDomStub();
      // Simulate left Properties sidebar of width 300px -> usable viewer = 1740 - 300 = 1440px -> half = 720px
      let leftW = 300;
      const leftDock = doc.createElement("aside");
      leftDock.id = "sidebar";
      leftDock.getBoundingClientRect = () => ({ left: 0, top: 0, right: leftW, bottom: 900, width: leftW, height: 900 });
      doc.body.appendChild(leftDock);

      const host = createRightSidebarHost({
        host: doc.body,
        defaultWidth: 330,
        minWidth: 260,
        maxWidth: 560,
        getWidthPolicy: ({ activeId, docked, winW, leftEdge, minWidth, maxWidth }) => {
          if (activeId !== "tags") return { minWidth, maxWidth, widthKey: "default" };
          if (!docked) return { minWidth, maxWidth, widthKey: "tags" };
          const usable = Math.max(0, winW - leftEdge);
          const half = Math.floor(usable / 2);
          return { minWidth, maxWidth: Math.max(minWidth, half), widthKey: "tags" };
        },
      });
      host.registerPane("tree", { title: "Selection Tree" });
      host.registerPane("tags", { title: "Find Tags" });

      // Find Tags docked: max is 720px (half of 1440px)
      host.activate("tags");
      host.setWidth(900);
      assert.equal(host.getWidth(), 720);

      // Selection Tree retains 560px max and independent width
      host.activate("tree");
      assert.equal(host.getWidth(), 330);
      host.setWidth(700);
      assert.equal(host.getWidth(), 560);

      // Switching back to Find Tags restores its 720px remembered width
      host.activate("tags");
      assert.equal(host.getWidth(), 720);

      // Floating Find Tags falls back to 560px max
      host.setDocked(false);
      assert.equal(host.getWidth(), 560);
      host.setDocked(true);
      assert.equal(host.getWidth(), 720);

      // Collapsing left Properties to 0px -> usable = 1740px -> half = 870px
      leftW = 0;
      host.updateGeometry();
      host.setWidth(950);
      assert.equal(host.getWidth(), 870);

      // Reopening left Properties to 300px reclamps Find Tags to 720px
      leftW = 300;
      host.updateGeometry();
      assert.equal(host.getWidth(), 720);

      host.destroy();
    } finally {
      globalThis.window = prevWin;
    }
  });

  it("Auto/Manual per-pane-mode policy: fits content up to half usable viewer, preserves manual across shrink/widen, and double-click resumes Auto", () => {
    const prevWin = globalThis.window;
    globalThis.window = {
      innerWidth: 1600,
      innerHeight: 900,
      addEventListener() {},
      removeEventListener() {},
    };
    try {
      const { doc } = createDomStub();
      let leftW = 320;
      const leftDock = doc.createElement("aside");
      leftDock.id = "sidebar";
      leftDock.getBoundingClientRect = () => ({ left: 0, top: 0, right: leftW, bottom: 900, width: leftW, height: 900 });
      doc.body.appendChild(leftDock);

      const host = createRightSidebarHost({
        host: doc.body,
        defaultWidth: 330,
        minWidth: 260,
        maxWidth: 560,
        getWidthPolicy: ({ activeId, modeKey, docked, winW, leftEdge, minWidth, maxWidth }) => {
          const widthKey = `${activeId || "default"}:${modeKey || "default"}`;
          if (!docked) return { minWidth, maxWidth, widthKey };
          const half = Math.floor(Math.max(0, winW - leftEdge) / 2);
          return { minWidth, maxWidth: Math.max(minWidth, half), widthKey };
        },
      });

      const pTree = host.registerPane("tree", { title: "Selection Tree" });
      const pTags = host.registerPane("tags", { title: "Find Tags" });

      // 1. All docked panels start in Auto and fit content up to floor((1600 - 320) / 2) = 640px
      host.activate("tree");
      pTree.setContentMode("standard");
      assert.equal(host.getWidthMode("tree", "standard"), "auto");
      pTree.setPreferredWidth(280, { modeKey: "standard" });
      assert.equal(host.getWidth(), 280);
      pTree.setPreferredWidth(900, { modeKey: "standard" });
      assert.equal(host.getWidth(), 640);

      // Hide left Properties -> usable 1600 -> half 800px!
      leftW = 0;
      host.updateGeometry();
      assert.equal(host.getWidth(), 800);
      leftW = 320;
      host.updateGeometry();
      assert.equal(host.getWidth(), 640);

      // 2. Pin Find Tags Search to manual 600px, shrink window to 1000px (usable 680 -> half 340),
      //    verify displayed width clamps to 340 WITHOUT overwriting manual 600px, then widen back!
      host.activate("tags");
      pTags.setContentMode("search");
      pTags.setPreferredWidth(410, { modeKey: "search" });
      assert.equal(host.getWidth(), 410);
      host.setWidth(600);
      assert.equal(host.getWidthMode("tags", "search"), "manual");
      assert.equal(host.getWidth(), 600);

      globalThis.window.innerWidth = 1000;
      host.updateGeometry();
      assert.equal(host.getWidth(), 340);

      globalThis.window.innerWidth = 1600;
      host.updateGeometry();
      assert.equal(host.getWidth(), 600, "Manual preference restored after widening window");

      // 3. Double-click outer grip resumes Auto for tags:search ONLY (leaving tree:standard untouched)
      const grip = host.el.children[0];
      grip.dispatchEvent({ type: "dblclick", preventDefault() {}, stopPropagation() {} });
      assert.equal(host.getWidthMode("tags", "search"), "auto");
      assert.equal(host.getWidth(), 410);

      host.destroy();
    } finally {
      globalThis.window = prevWin;
    }
  });

  it("resizable: false omits the outer resize grip and keeps pure Auto-fit sizing", () => {
    const { doc } = createDomStub();
    const host = createRightSidebarHost({
      host: doc.body,
      resizable: false,
      defaultWidth: 330,
      minWidth: 260,
      maxWidth: 560,
    });
    const pTree = host.registerPane("tree", { title: "Selection Tree" });
    host.activate("tree");
    assert.equal(host.el.querySelectorAll("[data-rs-grip]").length, 0, "No outer resize grip mounted");
    pTree.setPreferredWidth(390, { modeKey: "default" });
    assert.equal(host.getWidth(), 390);
    assert.equal(host.getWidthMode("tree", "default"), "auto");
    host.destroy();
  });
});
