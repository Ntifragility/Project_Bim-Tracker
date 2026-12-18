import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

import { createViewpointsController } from "../src/index.js";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function createMockWorld() {
  const camera = new THREE.PerspectiveCamera(60, 1.5, 0.1, 2000);
  camera.position.set(10, 20, 30);
  const target = new THREE.Vector3(1, 2, 3);
  const calls = [];
  const controls = {
    getTarget(out) {
      out.copy(target);
    },
    async setLookAt(px, py, pz, tx, ty, tz, animate) {
      camera.position.set(px, py, pz);
      target.set(tx, ty, tz);
      calls.push({ px, py, pz, tx, ty, tz, animate });
    },
  };
  return { world: { camera: { three: camera, controls } }, camera, target, calls };
}

describe("Saved Viewpoints Controller", () => {
  it("captures, persists, renames, updates, steps through, and deletes viewpoints", async () => {
    const storage = createMemoryStorage();
    const { world, camera, target, calls } = createMockWorld();

    const ctrl = createViewpointsController({ world, storage, modelKey: "plant-a" });
    const vp1 = ctrl.captureCurrentViewpoint({ name: "Pipe Rack North" });
    assert.equal(vp1.name, "Pipe Rack North");
    assert.deepEqual(vp1.position, [10, 20, 30]);
    assert.deepEqual(vp1.target, [1, 2, 3]);

    // Move camera and save second viewpoint
    camera.position.set(-50, 12, 40);
    target.set(-10, 4, 0);
    const vp2 = ctrl.captureCurrentViewpoint();
    assert.equal(vp2.name, "Viewpoint 2");
    assert.equal(ctrl.getState().count, 2);

    // Reload from storage in a fresh controller instance
    const reloaded = createViewpointsController({ world, storage, modelKey: "plant-a" });
    assert.equal(reloaded.getState().count, 2);
    assert.equal(reloaded.getState().viewpoints[0].name, "Pipe Rack North");

    // Step backward and forward
    await reloaded.prevViewpoint({ animate: true });
    assert.equal(calls.at(-1).px, -50);
    await reloaded.nextViewpoint({ animate: true });
    assert.equal(calls.at(-1).px, 10);

    // Rename and update camera
    assert.equal(reloaded.renameViewpoint(vp1.id, "Rack A Overview"), true);
    assert.equal(reloaded.getState().viewpoints[0].name, "Rack A Overview");

    camera.position.set(99, 88, 77);
    assert.equal(reloaded.updateViewpointCamera(vp1.id), true);
    assert.deepEqual(reloaded.getState().viewpoints[0].position, [99, 88, 77]);

    // Export / Import JSON roundtrip
    const json = reloaded.exportJson();
    const fresh = createViewpointsController({ world, storage: createMemoryStorage(), modelKey: "plant-b" });
    const importedCount = fresh.importJson(json);
    assert.equal(importedCount, 2);
    assert.equal(fresh.getState().count, 2);

    // Delete
    assert.equal(reloaded.deleteViewpoint(vp1.id), true);
    assert.equal(reloaded.getState().count, 1);
  });
});
