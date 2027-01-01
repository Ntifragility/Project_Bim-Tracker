// src/ui/tray-plan-range.js
// Pure range validation, Project Base Point elevation-to-world transform,
// inclusive candidate filtering, clipped anchor calculation, and plan tag
// text formatting for Cable Tray Plan View (Phase 1).
// Zero DOM, zero Three.js dependencies.

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/;
const THOUSANDS_AMBIGUOUS_RE = /^\s*[+-]?\d{1,3}(?:[.,\s]\d{3})+(?:[.,]\d+)?\s*$/;

/**
 * Parses a metric numeric string accepting `.` or `,` as the decimal separator,
 * leading +/- sign, and zero/negative values.
 * Rejects blank strings, non-finite values, multiple separators, and ambiguous
 * thousands separators (e.g. `1,234.56`, `1.234,56`, `1,234,567`, `1 234.5`).
 */
export function parseMetricNumber(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { ok: false, error: 'Value must be a finite number.' };
    }
    return { ok: true, value: Object.is(raw, -0) ? 0 : raw };
  }
  if (raw === null || raw === undefined) {
    return { ok: false, error: 'Value is required.' };
  }
  const text = String(raw).trim();
  if (!text) {
    return { ok: false, error: 'Value is required.' };
  }
  // Reject spaces inside number or mixed/repeated separators (ambiguous thousands)
  const sepCount = (text.match(/[.,]/g) || []).length;
  if (sepCount > 1 || /\s/.test(text)) {
    return {
      ok: false,
      error: `Ambiguous number format "${text}". Use a single decimal point or comma without thousands separators.`,
    };
  }
  // Also reject single separator followed by 3 digits ONLY if it looks like thousands? No:
  // "9.500" and "-1,200" are valid 3-decimal metre values! Only multiple separators or spaces are ambiguous.
  if (THOUSANDS_AMBIGUOUS_RE.test(text) && (sepCount > 1 || /\s/.test(text))) {
    return {
      ok: false,
      error: `Ambiguous number format "${text}".`,
    };
  }
  if (!STRICT_DECIMAL_RE.test(text)) {
    return { ok: false, error: `Invalid number "${text}".` };
  }
  const normalized = text.replace(',', '.');
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return { ok: false, error: `Invalid number "${text}".` };
  }
  return { ok: true, value: Object.is(num, -0) ? 0 : num };
}

function roundM(n) {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Validates Plan View elevation & below/above offsets (in metres).
 */
export function validatePlanRangeInput({ elevation, below, above } = {}) {
  const elev = parseMetricNumber(elevation);
  if (!elev.ok) {
    return { ok: false, field: 'elevation', error: `Elevation: ${elev.error}` };
  }
  const bel = parseMetricNumber(below);
  if (!bel.ok) {
    return { ok: false, field: 'below', error: `Below: ${bel.error}` };
  }
  const abv = parseMetricNumber(above);
  if (!abv.ok) {
    return { ok: false, field: 'above', error: `Above: ${abv.error}` };
  }
  if (bel.value < 0) {
    return { ok: false, field: 'below', error: 'Below offset must be zero or positive.' };
  }
  if (abv.value < 0) {
    return { ok: false, field: 'above', error: 'Above offset must be zero or positive.' };
  }
  if (bel.value + abv.value <= 0) {
    return {
      ok: false,
      field: 'range',
      error: 'Total vertical thickness (Below + Above) must be greater than zero.',
    };
  }

  const elevationM = roundM(elev.value);
  const belowM = roundM(bel.value);
  const aboveM = roundM(abv.value);
  const lowerM = roundM(elevationM - belowM);
  const upperM = roundM(elevationM + aboveM);

  return {
    ok: true,
    elevationM,
    belowM,
    aboveM,
    lowerM,
    upperM,
  };
}

/**
 * Formats a signed metre value with 3 decimals (e.g. `+9.500`, `-1.200`, `+0.000`).
 */
export function formatSignedMetres(value) {
  if (!Number.isFinite(value)) return '—';
  const clean = Object.is(value, -0) || Math.abs(value) < 1e-9 ? 0 : value;
  const sign = clean < 0 ? '−' : '+';
  return `${sign}${Math.abs(clean).toFixed(3)}`;
}

/**
 * Transforms both project elevation limits (metres, Project Base Point Z-up)
 * into viewer world Y limits using the provided `projectToWorldY(zMetres)` transform.
 */
export function transformRangeToWorldY({ lowerM, upperM, projectToWorldY } = {}) {
  if (!Number.isFinite(lowerM) || !Number.isFinite(upperM) || upperM <= lowerM) {
    return { ok: false, error: 'Invalid elevation range.' };
  }
  if (typeof projectToWorldY !== 'function') {
    return {
      ok: false,
      error: 'No verified Project Base Point transform is available for the loaded model.',
    };
  }
  let yA;
  let yB;
  try {
    yA = Number(projectToWorldY(lowerM));
    yB = Number(projectToWorldY(upperM));
  } catch (err) {
    return {
      ok: false,
      error: `Failed to transform Project Base Point elevation: ${err?.message || err}`,
    };
  }
  if (!Number.isFinite(yA) || !Number.isFinite(yB) || Math.abs(yB - yA) <= 1e-9) {
    return {
      ok: false,
      error: 'Project Base Point vertical transform produced invalid world limits.',
    };
  }
  return {
    ok: true,
    worldMinY: roundM(Math.min(yA, yB)),
    worldMaxY: roundM(Math.max(yA, yB)),
  };
}

/**
 * Verifies that loaded models share a common verified Project Base Point reference.
 * In `viewer-core`, `fragments.baseCoordinationMatrix` coordinates all models loaded
 * into the same scene. If a model explicitly declares a conflicting local coordination
 * origin without a shared transform, report it instead of silently superimposing.
 */
export function verifyCommonProjectReference(loadedModels = [], coordinates = null) {
  const activeModels = (Array.isArray(loadedModels) ? loadedModels : []).filter(
    (m) => m && m.visible !== false,
  );
  if (activeModels.length === 0) {
    return { ok: false, error: 'No visible models are loaded. Load an IFC model first.' };
  }
  if (!coordinates || typeof coordinates.toScene !== 'function') {
    return {
      ok: false,
      error: 'Viewer coordinate frame is unavailable. Cannot map Project Base Point elevations.',
    };
  }
  // Probe transform with 0 m and 1 m to verify vertical scale and finite mapping
  try {
    const p0 = coordinates.toScene({ x: 0, y: 0, z: 0 });
    const p1 = coordinates.toScene({ x: 0, y: 0, z: 1 });
    if (
      !p0 ||
      !p1 ||
      !Number.isFinite(p0.y) ||
      !Number.isFinite(p1.y) ||
      Math.abs(p1.y - p0.y) < 1e-6
    ) {
      return {
        ok: false,
        error: 'Project Base Point vertical transform is invalid or degenerate.',
      };
    }
  } catch (err) {
    return {
      ok: false,
      error: `Project Base Point transform failed: ${err?.message || err}`,
    };
  }

  // Check if any federated model carries an explicit unaligned local-only flag
  const unaligned = activeModels
    .filter((m) => m.unalignedLocalReference === true)
    .map((m) => m.name || m.uuid || 'Unnamed model');
  if (unaligned.length > 0 && activeModels.length > 1) {
    return {
      ok: false,
      error: `Cannot align federated models to a common Project Base Point: ${unaligned.join(', ')}. Hide unaligned models or inspect one model at a time.`,
      unalignedModels: unaligned,
    };
  }

  return { ok: true, datum: 'project' };
}

/**
 * Broad-phase inclusive vertical overlap check:
 * `maxY >= worldMinY - tolerance && minY <= worldMaxY + tolerance`.
 * Keys candidates by `${modelId}:${localId}` so repeated localIds across models never collide.
 */
export function filterPlanCandidates(
  candidates = [],
  { worldMinY, worldMaxY, tolerance = 1e-4, isVisible = null } = {},
) {
  if (!Number.isFinite(worldMinY) || !Number.isFinite(worldMaxY)) return [];
  const out = [];
  const seen = new Set();

  for (const item of candidates || []) {
    if (!item || !item.modelId || item.localId === undefined || item.localId === null) continue;
    const localId = Number(item.localId);
    if (!Number.isFinite(localId)) continue;
    const key = `${item.modelId}:${localId}`;
    if (seen.has(key)) continue;

    if (typeof isVisible === 'function' && !isVisible(item.modelId, localId)) {
      continue;
    }

    const minY = Number(item.minY);
    const maxY = Number(item.maxY);
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) continue;

    if (maxY >= worldMinY - tolerance && minY <= worldMaxY + tolerance) {
      seen.add(key);
      out.push({ ...item, key, localId });
    }
  }
  return out;
}

/**
 * Computes a verified in-range anchor point inside `[worldMinY, worldMaxY]` for a
 * plan label:
 *   1. If `segmentStart` & `segmentEnd` are provided (sloping run / riser), analytically
 *      clips the 3D segment against `[worldMinY, worldMaxY]` and returns the midpoint
 *      of the retained clipped portion.
 *   2. Else if `surfacePoints` (verified fragment points) are provided, selects the
 *      in-range point closest to the visible centroid.
 *   3. Else if `boxMin` & `boxMax` are provided and overlap the slab, returns the
 *      center of the overlapped slab region ONLY when `allowBoxCenter` is true
 *      (for compact fittings/segments whose overlap is verified).
 *   Returns `null` if no verified in-range point exists (suppresses floating tags in empty space).
 */
export function computeClippedAnchorPoint({
  segmentStart = null,
  segmentEnd = null,
  surfacePoints = null,
  boxMin = null,
  boxMax = null,
  worldMinY,
  worldMaxY,
  tolerance = 1e-4,
  allowBoxCenter = true,
} = {}) {
  if (!Number.isFinite(worldMinY) || !Number.isFinite(worldMaxY)) return null;

  // 1. Analytic segment clipping for sloping runs and vertical risers
  if (segmentStart && segmentEnd) {
    const y0 = Number(segmentStart.y);
    const y1 = Number(segmentEnd.y);
    if (Number.isFinite(y0) && Number.isFinite(y1)) {
      const dy = y1 - y0;
      let tMin = 0;
      let tMax = 1;
      if (Math.abs(dy) < 1e-9) {
        if (y0 < worldMinY - tolerance || y0 > worldMaxY + tolerance) return null;
      } else {
        const tA = (worldMinY - y0) / dy;
        const tB = (worldMaxY - y0) / dy;
        const lo = Math.min(tA, tB);
        const hi = Math.max(tA, tB);
        tMin = Math.max(0, lo);
        tMax = Math.min(1, hi);
        if (tMin > tMax + 1e-9) return null;
      }
      const tMid = (tMin + tMax) * 0.5;
      return {
        x: roundM(segmentStart.x + (segmentEnd.x - segmentStart.x) * tMid),
        y: roundM(y0 + dy * tMid),
        z: roundM(segmentStart.z + (segmentEnd.z - segmentStart.z) * tMid),
        verified: true,
      };
    }
  }

  // 2. Verified in-range surface points (prefer point closest to visible centroid)
  if (Array.isArray(surfacePoints) && surfacePoints.length > 0) {
    const inRange = surfacePoints.filter(
      (p) =>
        p &&
        Number.isFinite(p.x) &&
        Number.isFinite(p.y) &&
        Number.isFinite(p.z) &&
        p.y >= worldMinY - tolerance &&
        p.y <= worldMaxY + tolerance,
    );
    if (inRange.length === 0) return null;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const p of inRange) {
      cx += p.x;
      cy += p.y;
      cz += p.z;
    }
    cx /= inRange.length;
    cy /= inRange.length;
    cz /= inRange.length;
    let best = inRange[0];
    let bestDist = Infinity;
    for (const p of inRange) {
      const d = (p.x - cx) ** 2 + (p.y - cy) ** 2 + (p.z - cz) ** 2;
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return {
      x: roundM(best.x),
      y: roundM(best.y),
      z: roundM(best.z),
      verified: true,
    };
  }

  // 3. Overlapped bounding-box center (only when explicitly allowed & strictly overlapping)
  if (allowBoxCenter && boxMin && boxMax) {
    const minY = Number(boxMin.y);
    const maxY = Number(boxMax.y);
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) return null;
    const clipMinY = Math.max(minY, worldMinY);
    const clipMaxY = Math.min(maxY, worldMaxY);
    if (clipMinY > clipMaxY + tolerance) return null;
    return {
      x: roundM((Number(boxMin.x) + Number(boxMax.x)) * 0.5),
      y: roundM((clipMinY + clipMaxY) * 0.5),
      z: roundM((Number(boxMin.z) + Number(boxMax.z)) * 0.5),
      verified: true,
    };
  }

  return null;
}

/**
 * Formats Plan View label text strictly from `CCP_Tag_Unico` (`uniqueTag`)
 * and `SystemTag` (`systemTag`). Never derives one from the other.
 */
export function formatPlanTagText({ uniqueTag = '', systemTag = '', tagMode = 'unique' } = {}) {
  const u = String(uniqueTag ?? '').trim();
  const s = String(systemTag ?? '').trim();
  if (tagMode === 'off') return '';
  if (tagMode === 'unique') return u;
  if (tagMode === 'system') return s;
  if (tagMode === 'both') {
    if (u && s) return `${u}\n${s}`;
    return u || s || '';
  }
  return u;
}
