// Shared Priority Command History & Shortcut Router for viewer-core.
//
// Unifies domain undo/redo (e.g. conduit traces, cable-tray tags) with
// camera navigation history across both Tray Viewer and Conduit Takeoff:
//   - Ctrl+Z / Cmd+Z: executes highest-priority active domain undo, or falls
//     back to Camera Navigation undo when no domain edit is pending.
//   - Ctrl+Y / Ctrl+Shift+Z: executes domain redo, or Camera Navigation redo.
//   - Alt+ArrowLeft / Alt+ArrowRight: unambiguous Camera Back / Forward.

export function isTypingTarget(target) {
  if (!target) return false;
  if (typeof document !== "undefined" && target === document.body) return false;
  if (typeof target.isContentEditable === "boolean" && target.isContentEditable) return true;
  const tag = String(target.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function createCommandHistory({ cameraNav = null } = {}) {
  const providers = []; // { id, priority, canUndo, undo, canRedo, redo }
  let activeCameraNav = cameraNav;

  function sortProviders() {
    providers.sort((a, b) => b.priority - a.priority);
  }

  function registerProvider({
    id,
    priority = 100,
    canUndo = null,
    undo = null,
    canRedo = null,
    redo = null,
  }) {
    if (!id) throw new Error("CommandHistory provider requires an id.");
    const existingIdx = providers.findIndex((p) => p.id === id);
    if (existingIdx >= 0) providers.splice(existingIdx, 1);
    providers.push({ id, priority, canUndo, undo, canRedo, redo });
    sortProviders();
    return () => {
      const idx = providers.findIndex((p) => p.id === id);
      if (idx >= 0) providers.splice(idx, 1);
    };
  }

  function setCameraNav(nav) {
    activeCameraNav = nav;
  }

  function undo({ includeCameraFallback = true } = {}) {
    for (const p of providers) {
      if (typeof p.canUndo === "function" && !p.canUndo()) continue;
      if (typeof p.undo === "function" && p.undo()) {
        return { handled: true, scope: p.id };
      }
    }
    if (includeCameraFallback && activeCameraNav?.undoCamera?.()) {
      return { handled: true, scope: "camera" };
    }
    return { handled: false, scope: null };
  }

  function redo({ includeCameraFallback = true } = {}) {
    for (const p of providers) {
      if (typeof p.canRedo === "function" && !p.canRedo()) continue;
      if (typeof p.redo === "function" && p.redo()) {
        return { handled: true, scope: p.id };
      }
    }
    if (includeCameraFallback && activeCameraNav?.redoCamera?.()) {
      return { handled: true, scope: "camera" };
    }
    return { handled: false, scope: null };
  }

  function undoCamera() {
    if (activeCameraNav?.undoCamera?.()) {
      return { handled: true, scope: "camera" };
    }
    return { handled: false, scope: null };
  }

  function redoCamera() {
    if (activeCameraNav?.redoCamera?.()) {
      return { handled: true, scope: "camera" };
    }
    return { handled: false, scope: null };
  }

  function handleKeyDown(event) {
    if (!event || event.defaultPrevented) return null;
    if (isTypingTarget(event.target)) return null;

    const key = String(event.key || "").toLowerCase();

    // Unambiguous Camera Back / Forward (Alt+ArrowLeft / Alt+ArrowRight)
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === "ArrowLeft") {
        const res = undoCamera();
        if (res.handled) {
          event.preventDefault?.();
          return res;
        }
      }
      if (event.key === "ArrowRight") {
        const res = redoCamera();
        if (res.handled) {
          event.preventDefault?.();
          return res;
        }
      }
      return null;
    }

    // Ctrl+Z / Cmd+Z (Undo) and Ctrl+Y / Ctrl+Shift+Z (Redo)
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (key === "z" && !event.shiftKey) {
        const res = undo();
        if (res.handled) {
          event.preventDefault?.();
          return res;
        }
      }
      if ((key === "z" && event.shiftKey) || (key === "y" && !event.shiftKey)) {
        const res = redo();
        if (res.handled) {
          event.preventDefault?.();
          return res;
        }
      }
    }

    return null;
  }

  return {
    registerProvider,
    setCameraNav,
    undo,
    redo,
    undoCamera,
    redoCamera,
    handleKeyDown,
  };
}
