import test from "node:test";
import assert from "node:assert/strict";
import { attachPointerDrag, createRightSidebarHost } from "../src/index.js";

function createEventTarget(doc = null) {
  const listeners = new Map();
  let capturedId = null;
  const el = {
    ownerDocument: doc,
    style: {},
    attributes: new Map(),
    children: [],
    hidden: false,
    className: "",
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    removeAttribute(k) { this.attributes.delete(k); },
    append(...nodes) { for (const n of nodes) this.appendChild(n); },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    remove() {},
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      listeners.get(key)?.delete(fn);
    },
    dispatch(type, event = {}, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      for (const fn of [...(listeners.get(key) || [])]) {
        fn(event);
      }
    },
    setPointerCapture(id) { capturedId = id; },
    releasePointerCapture(id) { if (capturedId === id) capturedId = null; },
    hasPointerCapture(id) { return capturedId === id; },
    getCapturedId() { return capturedId; },
    listenerCount(type, capture = false) {
      return listeners.get(`${type}:${Boolean(capture)}`)?.size ?? 0;
    },
  };
  return el;
}

function createFakeDoc() {
  const win = createEventTarget();
  win.innerWidth = 1920;
  win.innerHeight = 1080;
  const doc = createEventTarget();
  doc.defaultView = win;
  doc.head = createEventTarget(doc);
  doc.body = createEventTarget(doc);
  doc.createElement = () => createEventTarget(doc);
  doc.getElementById = () => null;
  return { doc, win };
}

test("attachPointerDrag: acquires pointer capture, moves once per event, and terminates cleanly on pointerup", () => {
  const { doc, win } = createFakeDoc();
  const handle = createEventTarget(doc);
  const moves = [];
  let ends = 0;

  const destroy = attachPointerDrag(handle, {
    doc,
    onMove: (_e, info) => moves.push(info.dx),
    onEnd: () => { ends += 1; },
  });

  handle.dispatch("pointerdown", { button: 0, pointerId: 7, clientX: 500, clientY: 100, preventDefault() {} });
  assert.equal(handle.getCapturedId(), 7);

  // Dispatch same move event on both capture target and handle — must deduplicate
  const mv = { pointerId: 7, clientX: 460, clientY: 100, buttons: 1 };
  win.dispatch("pointermove", mv, true);
  handle.dispatch("pointermove", mv, false);
  assert.deepEqual(moves, [-40]);

  // Release on handle (even if an ancestor would stop bubble propagation)
  handle.dispatch("pointerup", { pointerId: 7, clientX: 460, clientY: 100 });
  assert.equal(ends, 1);
  assert.equal(handle.getCapturedId(), null);
  assert.equal(win.listenerCount("pointermove", true), 0);
  assert.equal(win.listenerCount("pointerup", true), 0);

  // Subsequent moves must NOT trigger onMove
  win.dispatch("pointermove", { pointerId: 7, clientX: 400, clientY: 100, buttons: 1 }, true);
  assert.deepEqual(moves, [-40]);

  destroy();
});

test("attachPointerDrag: terminates on pointercancel, lostpointercapture, window blur, and buttons === 0", () => {
  const { doc, win } = createFakeDoc();
  const handle = createEventTarget(doc);
  const endEvents = [];

  const destroy = attachPointerDrag(handle, {
    doc,
    onEnd: (_e, meta) => endEvents.push(meta.cancelled),
  });

  // 1. pointercancel
  handle.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
  handle.dispatch("pointercancel", { pointerId: 1 });
  assert.deepEqual(endEvents, [true]);

  // 2. lostpointercapture
  handle.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 100, clientY: 100 });
  handle.dispatch("lostpointercapture", { pointerId: 2 });
  assert.deepEqual(endEvents, [true, true]);

  // 3. window blur
  handle.dispatch("pointerdown", { button: 0, pointerId: 3, clientX: 100, clientY: 100 });
  win.dispatch("blur", {});
  assert.deepEqual(endEvents, [true, true, true]);

  // 4. buttons === 0 during pointermove (fail-safe invariant)
  handle.dispatch("pointerdown", { button: 0, pointerId: 4, clientX: 100, clientY: 100 });
  win.dispatch("pointermove", { pointerId: 4, clientX: 120, clientY: 100, buttons: 0 }, true);
  assert.deepEqual(endEvents, [true, true, true, true]);

  // 5. Escape key cancels drag immediately and cleans up listeners
  handle.dispatch("pointerdown", { button: 0, pointerId: 6, clientX: 100, clientY: 100 });
  let escPrevented = false;
  win.dispatch("keydown", { key: "Escape", preventDefault() { escPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {} }, true);
  assert.equal(escPrevented, true);
  assert.deepEqual(endEvents, [true, true, true, true, true]);
  assert.equal(handle.getCapturedId(), null);
  assert.equal(win.listenerCount("keydown", true), 0);

  // 6. Secondary mouse button (right-click) is ignored
  handle.dispatch("pointerdown", { button: 2, pointerId: 5, clientX: 100, clientY: 100 });
  assert.equal(handle.getCapturedId(), null);

  destroy();
});

test("createRightSidebarHost: releasing pointerup over the grip stops resizing immediately", () => {
  const { doc, win } = createFakeDoc();
  const resizeCalls = [];
  const host = createRightSidebarHost({
    host: doc.body,
    defaultWidth: 330,
    onResize: (info) => resizeCalls.push(info),
  });
  host.registerPane("tree", { title: "Selection Tree" });
  host.activate("tree");

  // Grip is the first child of root
  const grip = host.el.children[0];
  assert.equal(grip.getAttribute("data-rs-grip"), "true");

  // Start resize drag
  grip.dispatch("pointerdown", { button: 0, pointerId: 9, clientX: 1590, clientY: 200, preventDefault() {} });
  // Drag left 70px -> width becomes 400px
  win.dispatch("pointermove", { pointerId: 9, clientX: 1520, clientY: 200, buttons: 1 }, true);
  assert.equal(host.getWidth(), 400);

  // Release pointer directly on grip (previously swallowed by root's pointerup stopPropagation)
  grip.dispatch("pointerup", { pointerId: 9, clientX: 1520, clientY: 200 });
  assert.equal(resizeCalls.at(-1)?.final, true);

  // Moving mouse afterward must NOT change width
  win.dispatch("pointermove", { pointerId: 9, clientX: 1400, clientY: 200, buttons: 0 }, true);
  assert.equal(host.getWidth(), 400);

  host.destroy();
});
