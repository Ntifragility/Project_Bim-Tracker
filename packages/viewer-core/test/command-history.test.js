import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { createCommandHistory } from "../src/index.js";

describe("Shared CommandHistory & Priority Shortcut Router", () => {
  it("routes Ctrl+Z to highest-priority active domain provider before falling back to camera history", () => {
    let traceUndos = 1;
    let tagUndos = 1;
    let cameraUndos = 1;
    const log = [];

    const history = createCommandHistory({
      cameraNav: {
        undoCamera: () => {
          if (cameraUndos <= 0) return false;
          cameraUndos--;
          log.push("camera:undo");
          return true;
        },
        redoCamera: () => {
          log.push("camera:redo");
          return true;
        },
      },
    });

    history.registerProvider({
      id: "trace",
      priority: 110,
      canUndo: () => traceUndos > 0,
      undo: () => {
        traceUndos--;
        log.push("trace:undo");
        return true;
      },
    });

    history.registerProvider({
      id: "tags",
      priority: 90,
      canUndo: () => tagUndos > 0,
      undo: () => {
        tagUndos--;
        log.push("tags:undo");
        return true;
      },
    });

    const mkKey = (key, opts = {}) => ({
      key,
      ctrlKey: Boolean(opts.ctrlKey),
      metaKey: false,
      shiftKey: Boolean(opts.shiftKey),
      altKey: Boolean(opts.altKey),
      defaultPrevented: false,
      target: { tagName: opts.tagName || "BODY" },
      prevented: false,
      preventDefault() { this.prevented = true; },
    });

    // 1. First Ctrl+Z hits trace (priority 110)
    const e1 = mkKey("z", { ctrlKey: true });
    assert.equal(history.handleKeyDown(e1)?.scope, "trace");
    assert.equal(e1.prevented, true);

    // 2. Alt+ArrowLeft ALWAYS hits camera even while tag undo is still pending
    const eCam = mkKey("ArrowLeft", { altKey: true });
    assert.equal(history.handleKeyDown(eCam)?.scope, "camera");
    assert.equal(eCam.prevented, true);
    cameraUndos = 1; // reset for fallback test

    // 3. Second Ctrl+Z hits tags (priority 90)
    const e2 = mkKey("z", { ctrlKey: true });
    assert.equal(history.handleKeyDown(e2)?.scope, "tags");

    // 4. Third Ctrl+Z falls back to camera history
    const e3 = mkKey("z", { ctrlKey: true });
    assert.equal(history.handleKeyDown(e3)?.scope, "camera");

    // 5. Typing inside <input> is ignored
    const eInput = mkKey("z", { ctrlKey: true, tagName: "INPUT" });
    assert.equal(history.handleKeyDown(eInput), null);
    assert.equal(eInput.prevented, false);

    assert.deepEqual(log, ["trace:undo", "camera:undo", "tags:undo", "camera:undo"]);
  });
});
