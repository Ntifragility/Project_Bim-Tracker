import { Vector2 } from "three";
import { isPointClippedByPlanes } from "./section-controller.js";

const RADIUS = 4;

// Project worker hits back to CSS pixels. The worker's snapping window is wider
// than our selection radius and edge-only hits may lack a local ID.
export async function pickDetail(models, camera, dom, ndc, planes, snappingClasses) {
  const rect = dom.getBoundingClientRect();
  const mouse = new Vector2(
    rect.left + (ndc.x + 1) * rect.width / 2,
    rect.top + (1 - ndc.y) * rect.height / 2,
  );
  const view = camera.clone();
  view.matrixWorld.copy(camera.matrixWorld);
  view.matrixWorldInverse.copy(camera.matrixWorldInverse);
  const candidates = [];
  const pending = [...models.values()].filter(m => m.object.visible);
  async function query() {
    while (pending.length) {
      const model = pending.pop();
      try {
        const hits = await model.raycastWithSnapping({ camera, dom, mouse, snappingClasses });
        const best = new Map();
        for (const hit of hits ?? []) {
          if (!hit.point || isPointClippedByPlanes(hit.point, planes)) continue;
          const p = hit.point.clone().project(view);
          const pixels = Math.hypot((p.x - ndc.x) * rect.width / 2, (p.y - ndc.y) * rect.height / 2);
          if (!(pixels <= RADIUS && p.z >= -1 && p.z <= 1)) continue;
          const key = hit.itemId;
          if (!Number.isInteger(key)) continue;
          // Coincident ray hits can project a few trillionths of a pixel apart.
          // Quantize only the sort key so depth breaks ties across chunks.
          const candidate = { hit, model, microPixels: Math.round(pixels * 1e6), depth: p.z };
          if (!best.has(key) || compare(candidate, best.get(key)) < 0) best.set(key, candidate);
        }
        for (const candidate of best.values()) candidates.push(candidate);
      } catch (error) {
        if (models.get(model.modelId) === model) console.warn("Detail pick failed", error);
      }
    }
  }
  // Bound concurrent requests without changing which chunks are resident.
  await Promise.all(Array.from({ length: Math.min(3, pending.length) }, query));
  for (const { model, hit } of candidates.sort(compare)) {
    if (!model.object.visible || models.get(model.modelId) !== model) continue;
    try {
      // The worker deduplicates local IDs. A batch cannot be zipped to item IDs.
      const [localId] = await model.getLocalIdsFromItemIds([hit.itemId]);
      if (!Number.isInteger(localId) || !(await model.getVisible([localId]))[0]) continue;
      if (!camera.matrixWorld.equals(view.matrixWorld) ||
          !camera.projectionMatrix.equals(view.projectionMatrix)) return null;
      if (model.object.visible && models.get(model.modelId) === model) {
        return { ...hit, fragments: model, localId };
      }
    } catch (error) {
      if (models.get(model.modelId) === model) console.warn("Detail ID lookup failed", error);
    }
  }
  return null;
}

function compare(a, b) {
  return a.microPixels - b.microPixels || a.depth - b.depth;
}
