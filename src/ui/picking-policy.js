// Own overlay gestures even when the pointer leaves the control before release.
export function bindPickingPolicy(win, ctx) {
  const pointers = new Set();
  const cleanup = [];
  let timer;
  function sync() {
    const { ruler, section } = ctx.engine;
    const config = ctx.highlighter?.config;
    if (config) config.selectEnabled = !pointers.size && !ruler?.active &&
      !section?.getState?.().surfacePickPending && !section?.isDraggingHandle?.();
  }
  function listen(el, name, fn) {
    el.addEventListener(name, fn, true);
    cleanup.push(() => el.removeEventListener(name, fn, true));
  }
  function release(event) {
    if (!pointers.delete(event.pointerId)) return;
    // Ignore the compatibility mouseup from this same overlay gesture.
    clearTimeout(timer);
    timer = setTimeout(sync, 0);
  }
  for (const name of ['pointerup','pointercancel','lostpointercapture']) listen(win, name, release);
  listen(win, 'blur', () => { pointers.clear(); sync(); });
  return {
    guard(el) {
      listen(el, 'pointerdown', event => { pointers.add(event.pointerId); sync(); });
    },
    sync,
    dispose() {
      clearTimeout(timer);
      cleanup.forEach(fn => fn());
      pointers.clear();
      sync();
    },
  };
}
