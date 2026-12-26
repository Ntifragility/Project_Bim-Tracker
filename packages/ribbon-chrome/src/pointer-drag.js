/**
 * Encapsulated pointer drag controller using Pointer Capture + capture-phase
 * fail-safe termination.
 *
 * Guarantees the drag state machine (IDLE -> DRAGGING -> IDLE) always
 * terminates on pointerup, pointercancel, lostpointercapture, window blur,
 * buttons === 0 during pointermove, or destroy() — even when an ancestor
 * panel calls stopPropagation() on bubble-phase pointer events.
 */

export function attachPointerDrag(
  handleEl,
  { doc = null, shouldStart = null, onStart = null, onMove = null, onEnd = null } = {},
) {
  if (!handleEl || typeof handleEl.addEventListener !== "function") {
    return () => {};
  }

  const ownerDoc = doc || handleEl.ownerDocument || (typeof document !== "undefined" ? document : null);
  const win = ownerDoc?.defaultView || (typeof window !== "undefined" ? window : null);
  const globalTarget =
    (win && typeof win.addEventListener === "function" ? win : null) ||
    (ownerDoc && typeof ownerDoc.addEventListener === "function" ? ownerDoc : null) ||
    (ownerDoc?.body && typeof ownerDoc.body.addEventListener === "function" ? ownerDoc.body : null);

  let active = false;
  let activePointerId = null;
  let startX = 0;
  let startY = 0;
  let lastMoveEvent = null;

  function removeActiveListeners() {
    handleEl.removeEventListener?.("pointermove", handleMove);
    handleEl.removeEventListener?.("pointerup", handleEnd);
    handleEl.removeEventListener?.("pointercancel", handleCancel);
    handleEl.removeEventListener?.("lostpointercapture", handleCancel);
    globalTarget?.removeEventListener?.("pointermove", handleMove, true);
    globalTarget?.removeEventListener?.("pointerup", handleEnd, true);
    globalTarget?.removeEventListener?.("pointercancel", handleCancel, true);
    globalTarget?.removeEventListener?.("keydown", handleKeyDown, true);
    if (win && win !== globalTarget) {
      win.removeEventListener?.("blur", handleCancel);
    } else {
      globalTarget?.removeEventListener?.("blur", handleCancel);
    }
  }

  function finish(e, { cancelled = false } = {}) {
    if (!active) return;
    active = false;
    const pid = activePointerId;
    activePointerId = null;
    lastMoveEvent = null;
    removeActiveListeners();

    if (pid !== null && typeof handleEl.releasePointerCapture === "function") {
      try {
        if (typeof handleEl.hasPointerCapture !== "function" || handleEl.hasPointerCapture(pid)) {
          handleEl.releasePointerCapture(pid);
        }
      } catch {
        /* pointer already released or synthetic event */
      }
    }

    onEnd?.(e, { cancelled });
  }

  function handleMove(e) {
    if (!active) return;
    if (e && e === lastMoveEvent) return;
    if (activePointerId !== null && typeof e?.pointerId === "number" && e.pointerId !== activePointerId) {
      return;
    }
    lastMoveEvent = e || null;

    // Fail-safe invariant: if the browser reports no buttons held, end drag immediately.
    if (typeof e?.buttons === "number" && e.buttons === 0) {
      finish(e, { cancelled: true });
      return;
    }

    const clientX = typeof e?.clientX === "number" ? e.clientX : startX;
    const clientY = typeof e?.clientY === "number" ? e.clientY : startY;
    onMove?.(e, {
      startX,
      startY,
      clientX,
      clientY,
      dx: clientX - startX,
      dy: clientY - startY,
    });
  }

  function handleEnd(e) {
    if (!active) return;
    if (activePointerId !== null && typeof e?.pointerId === "number" && e.pointerId !== activePointerId) {
      return;
    }
    finish(e, { cancelled: false });
  }

  function handleCancel(e) {
    if (!active) return;
    finish(e, { cancelled: true });
  }

  function handleKeyDown(e) {
    if (!active) return;
    if (e?.key === "Escape") {
      e.preventDefault?.();
      e.stopPropagation?.();
      e.stopImmediatePropagation?.();
      finish(e, { cancelled: true });
    }
  }

  function handlePointerDown(e) {
    if (typeof e?.button === "number" && e.button !== 0) return;
    if (shouldStart && !shouldStart(e)) return;
    if (active) {
      finish(e, { cancelled: true });
    }

    active = true;
    activePointerId = typeof e?.pointerId === "number" ? e.pointerId : null;
    startX = typeof e?.clientX === "number" ? e.clientX : 0;
    startY = typeof e?.clientY === "number" ? e.clientY : 0;
    lastMoveEvent = null;

    if (activePointerId !== null && typeof handleEl.setPointerCapture === "function") {
      try {
        handleEl.setPointerCapture(activePointerId);
      } catch {
        /* synthetic event or unsupported target */
      }
    }

    handleEl.addEventListener("pointermove", handleMove);
    handleEl.addEventListener("pointerup", handleEnd);
    handleEl.addEventListener("pointercancel", handleCancel);
    handleEl.addEventListener("lostpointercapture", handleCancel);
    globalTarget?.addEventListener?.("pointermove", handleMove, true);
    globalTarget?.addEventListener?.("pointerup", handleEnd, true);
    globalTarget?.addEventListener?.("pointercancel", handleCancel, true);
    globalTarget?.addEventListener?.("keydown", handleKeyDown, true);
    if (win && win !== globalTarget) {
      win.addEventListener?.("blur", handleCancel);
    } else {
      globalTarget?.addEventListener?.("blur", handleCancel);
    }

    e?.preventDefault?.();
    onStart?.(e, { startX, startY });
  }

  handleEl.addEventListener("pointerdown", handlePointerDown);

  return function destroy() {
    finish(null, { cancelled: true });
    handleEl.removeEventListener?.("pointerdown", handlePointerDown);
  };
}
