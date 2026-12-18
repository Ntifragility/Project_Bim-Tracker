// Saved Viewpoints Controller for viewer-core (Navisworks & Revizto style).
//
// Captures, persists (localStorage / JSON export-import), organizes, and
// smoothly animates between 3D camera viewpoints (position, target, FOV,
// and optional active section box/plane snapshot).

import * as THREE from "three";

const DEFAULT_STORAGE_PREFIX = "bim-tracker:viewpoints:v1";

function safeStorage(injected) {
  if (injected) return injected;
  try {
    return typeof globalThis !== "undefined" && globalThis.localStorage
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

function makeViewpointId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `vp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function roundVec3(v) {
  return [
    Number(Number(v.x || 0).toFixed(4)),
    Number(Number(v.y || 0).toFixed(4)),
    Number(Number(v.z || 0).toFixed(4)),
  ];
}

function isValidVec3(arr) {
  return Array.isArray(arr) && arr.length === 3 && arr.every((n) => Number.isFinite(Number(n)));
}

export function normalizeViewpointRecord(raw, fallbackIndex = 1) {
  if (!raw || typeof raw !== "object") return null;
  if (!isValidVec3(raw.position) || !isValidVec3(raw.target)) return null;

  const fov = Number.isFinite(Number(raw.fov)) && Number(raw.fov) > 5 && Number(raw.fov) < 160
    ? Number(raw.fov)
    : 60;
  const zoom = Number.isFinite(Number(raw.zoom)) && Number(raw.zoom) > 0
    ? Number(raw.zoom)
    : 1;

  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : makeViewpointId(),
    name: typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim()
      : `Viewpoint ${fallbackIndex}`,
    folder: typeof raw.folder === "string" && raw.folder.trim()
      ? raw.folder.trim()
      : "Saved Viewpoints",
    position: raw.position.map((n) => Number(n)),
    target: raw.target.map((n) => Number(n)),
    fov,
    zoom,
    section: raw.section && typeof raw.section === "object" ? raw.section : null,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
  };
}

export function createViewpointsController({
  world = null,
  section = null,
  storage = null,
  storagePrefix = DEFAULT_STORAGE_PREFIX,
  modelKey = "default",
} = {}) {
  const store = safeStorage(storage);
  const listeners = new Set();
  const targetVec = new THREE.Vector3();

  let currentModelKey = String(modelKey || "default");
  let viewpoints = [];
  let activeId = null;

  function storageKeyFor(key) {
    return `${storagePrefix}:${key || "default"}`;
  }

  function loadFromStorage() {
    viewpoints = [];
    activeId = null;
    if (!store) return;
    try {
      const raw = store.getItem(storageKeyFor(currentModelKey));
      if (!raw) return;
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.viewpoints) ? parsed.viewpoints : [];
      for (let i = 0; i < list.length; i++) {
        const norm = normalizeViewpointRecord(list[i], i + 1);
        if (norm) viewpoints.push(norm);
      }
    } catch {
      viewpoints = [];
    }
  }

  function saveToStorage() {
    if (!store) return;
    try {
      store.setItem(storageKeyFor(currentModelKey), JSON.stringify({
        version: 1,
        modelKey: currentModelKey,
        viewpoints,
      }));
    } catch {
      /* quota or private mode */
    }
  }

  function emit() {
    const snap = getState();
    for (const fn of listeners) {
      try {
        fn(snap);
      } catch (err) {
        console.error("[Viewpoints] listener error:", err);
      }
    }
  }

  function readCameraPose() {
    const camera = world?.camera?.three;
    const controls = world?.camera?.controls;
    if (!camera || !controls) return null;

    if (typeof controls.getTarget === "function") {
      controls.getTarget(targetVec);
    } else {
      targetVec.set(0, 0, 0);
    }

    return {
      position: roundVec3(camera.position),
      target: roundVec3(targetVec),
      fov: Number.isFinite(camera.fov) ? Number(camera.fov.toFixed(2)) : 60,
      zoom: Number.isFinite(camera.zoom) ? Number(camera.zoom.toFixed(4)) : 1,
    };
  }

  function captureSectionSnapshot() {
    if (!section || typeof section.getState !== "function") return null;
    const st = section.getState();
    if (!st || !st.hasCuts) return null;
    if (st.mode === "box" && st.boxActive && st.boxCenter && st.boxSize) {
      return {
        mode: "box",
        center: [...st.boxCenter],
        size: [...st.boxSize],
        rotationY: Number(st.boxRotationY || 0),
      };
    }
    return null;
  }

  function captureCurrentViewpoint({ name = "", folder = "Saved Viewpoints", includeSection = true } = {}) {
    const pose = readCameraPose();
    if (!pose) return null;

    const now = new Date().toISOString();
    const trimmedName = String(name || "").trim();
    const vp = {
      id: makeViewpointId(),
      name: trimmedName || `Viewpoint ${viewpoints.length + 1}`,
      folder: String(folder || "Saved Viewpoints").trim() || "Saved Viewpoints",
      position: pose.position,
      target: pose.target,
      fov: pose.fov,
      zoom: pose.zoom,
      section: includeSection ? captureSectionSnapshot() : null,
      createdAt: now,
      updatedAt: now,
    };

    viewpoints.push(vp);
    activeId = vp.id;
    saveToStorage();
    emit();
    return { ...vp };
  }

  async function applyViewpoint(id, { animate = true } = {}) {
    const vp = viewpoints.find((v) => v.id === id);
    if (!vp) return false;

    const camera = world?.camera?.three;
    const controls = world?.camera?.controls;
    if (!camera || !controls) return false;

    if (camera.isPerspectiveCamera && Number.isFinite(vp.fov) && camera.fov !== vp.fov) {
      camera.fov = vp.fov;
      camera.updateProjectionMatrix?.();
    }
    if (Number.isFinite(vp.zoom) && vp.zoom > 0 && camera.zoom !== vp.zoom) {
      camera.zoom = vp.zoom;
      camera.updateProjectionMatrix?.();
    }

    if (vp.section?.mode === "box" && typeof section?.setBoxFromValues === "function") {
      try {
        section.setBoxFromValues(vp.section.center, vp.section.size, vp.section.rotationY || 0);
      } catch {
        /* ignore if section controller does not support box restore */
      }
    }

    activeId = vp.id;
    const [px, py, pz] = vp.position;
    const [tx, ty, tz] = vp.target;
    if (typeof controls.setLookAt === "function") {
      await controls.setLookAt(px, py, pz, tx, ty, tz, Boolean(animate));
    } else {
      camera.position.set(px, py, pz);
      camera.lookAt?.(tx, ty, tz);
    }

    emit();
    return true;
  }

  function renameViewpoint(id, newName) {
    const vp = viewpoints.find((v) => v.id === id);
    const trimmed = String(newName || "").trim();
    if (!vp || !trimmed) return false;
    vp.name = trimmed;
    vp.updatedAt = new Date().toISOString();
    saveToStorage();
    emit();
    return true;
  }

  function updateViewpointCamera(id, { includeSection = true } = {}) {
    const vp = viewpoints.find((v) => v.id === id);
    if (!vp) return false;
    const pose = readCameraPose();
    if (!pose) return false;
    vp.position = pose.position;
    vp.target = pose.target;
    vp.fov = pose.fov;
    vp.zoom = pose.zoom;
    vp.section = includeSection ? captureSectionSnapshot() : null;
    vp.updatedAt = new Date().toISOString();
    activeId = vp.id;
    saveToStorage();
    emit();
    return true;
  }

  function deleteViewpoint(id) {
    const idx = viewpoints.findIndex((v) => v.id === id);
    if (idx < 0) return false;
    viewpoints.splice(idx, 1);
    if (activeId === id) {
      activeId = viewpoints[idx]?.id || viewpoints[idx - 1]?.id || null;
    }
    saveToStorage();
    emit();
    return true;
  }

  async function nextViewpoint({ animate = true } = {}) {
    if (viewpoints.length === 0) return false;
    const idx = viewpoints.findIndex((v) => v.id === activeId);
    const nextIdx = idx < 0 ? 0 : (idx + 1) % viewpoints.length;
    return applyViewpoint(viewpoints[nextIdx].id, { animate });
  }

  async function prevViewpoint({ animate = true } = {}) {
    if (viewpoints.length === 0) return false;
    const idx = viewpoints.findIndex((v) => v.id === activeId);
    const prevIdx = idx <= 0 ? viewpoints.length - 1 : idx - 1;
    return applyViewpoint(viewpoints[prevIdx].id, { animate });
  }

  function exportJson() {
    return JSON.stringify({
      version: 1,
      format: "bim-tracker-viewpoints",
      modelKey: currentModelKey,
      exportedAt: new Date().toISOString(),
      viewpoints,
    }, null, 2);
  }

  function importJson(jsonText, { merge = true } = {}) {
    const parsed = typeof jsonText === "string" ? JSON.parse(jsonText) : jsonText;
    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.viewpoints)
        ? parsed.viewpoints
        : null;
    if (!rawList) {
      throw new Error("Invalid viewpoints JSON: expected { viewpoints: [...] } or an array.");
    }

    const imported = [];
    for (let i = 0; i < rawList.length; i++) {
      const norm = normalizeViewpointRecord(rawList[i], i + 1);
      if (norm) imported.push(norm);
    }

    if (!merge) {
      viewpoints = imported;
    } else {
      const existingIds = new Set(viewpoints.map((v) => v.id));
      for (const vp of imported) {
        if (existingIds.has(vp.id)) {
          vp.id = makeViewpointId();
        }
        viewpoints.push(vp);
      }
    }

    saveToStorage();
    emit();
    return imported.length;
  }

  function setModelKey(nextKey) {
    const normalized = String(nextKey || "default");
    if (normalized === currentModelKey) return;
    currentModelKey = normalized;
    loadFromStorage();
    emit();
  }

  function getState() {
    return {
      modelKey: currentModelKey,
      activeId,
      count: viewpoints.length,
      viewpoints: viewpoints.map((v) => ({ ...v })),
    };
  }

  function subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    listeners.add(fn);
    fn(getState());
    return () => listeners.delete(fn);
  }

  loadFromStorage();

  return {
    captureCurrentViewpoint,
    applyViewpoint,
    renameViewpoint,
    updateViewpointCamera,
    deleteViewpoint,
    nextViewpoint,
    prevViewpoint,
    exportJson,
    importJson,
    setModelKey,
    getState,
    subscribe,
  };
}
