import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createSectionController, isPointClippedByPlanes } from "../src/section-controller.js";

function createFakeClipper() {
  let seq = 0;
  const list = new Map();
  return {
    enabled: false,
    visible: false,
    list,
    createFromNormalAndCoplanarPoint(_world, normal, point) {
      const id = `plane-${++seq}`;
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal.clone(), point.clone());
      const item = {
        id,
        enabled: true,
        visible: false,
        three: plane,
        normal: normal.clone(),
        origin: point.clone(),
        setFromNormalAndCoplanarPoint(n, p) {
          this.normal.copy(n);
          this.origin.copy(p);
          this.three.setFromNormalAndCoplanarPoint(n, p);
        },
      };
      list.set(id, item);
      return id;
    },
    delete(_world, id) {
      list.delete(id);
    },
    deleteAll() {
      list.clear();
    },
  };
}

describe("SectionController reversible scoped horizontal range (Plan View)", () => {
  it("clips geometry above maxY and below minY while retaining [minY, maxY]", () => {
    const rawClipper = createFakeClipper();
    const world = { scene: { three: new THREE.Scene() }, renderer: { three: {} } };
    const section = createSectionController({ world, rawClipper });

    section.beginScopedHorizontalRange(9.0, 10.0);
    assert.equal(section.isScopedHorizontalRangeActive(), true);

    const planes = section.getActivePlanes();
    assert.equal(planes.length, 2);

    // Lower tray at +9.500 m is retained; upper tray at +10.800 m and below-range +8.500 m are clipped
    assert.equal(isPointClippedByPlanes(new THREE.Vector3(0, 9.5, 0), planes), false);
    assert.equal(isPointClippedByPlanes(new THREE.Vector3(0, 9.0, 0), planes), false);
    assert.equal(isPointClippedByPlanes(new THREE.Vector3(0, 10.0, 0), planes), false);
    assert.equal(isPointClippedByPlanes(new THREE.Vector3(0, 10.8, 0), planes), true);
    assert.equal(isPointClippedByPlanes(new THREE.Vector3(0, 8.5, 0), planes), true);

    // Updating range to +10.800 +/- 0.500 reveals upper tray and clips lower tray
    section.updateScopedHorizontalRange(10.3, 11.3);
    const updatedPlanes = section.getActivePlanes();
    assert.equal(updatedPlanes.length, 2);
    assert.equal(isPointClippedByPlanes(new THREE.Vector3(0, 10.8, 0), updatedPlanes), false);
    assert.equal(isPointClippedByPlanes(new THREE.Vector3(0, 9.5, 0), updatedPlanes), true);

    section.endScopedHorizontalRange();
    assert.equal(section.isScopedHorizontalRangeActive(), false);
    assert.equal(section.getActivePlanes().length, 0);
  });

  it("suspends an existing manual section plane and restores it identically after exit and 10 cycles", async () => {
    const rawClipper = createFakeClipper();
    const world = { scene: { three: new THREE.Scene() }, renderer: { three: {} } };
    const section = createSectionController({ world, rawClipper });

    await section.cutPreset("left");
    assert.equal(section.getActivePlanes().length, 1);

    for (let i = 0; i < 10; i += 1) {
      section.beginScopedHorizontalRange(9.0 + i * 0.1, 10.0 + i * 0.1);
      assert.equal(section.getActivePlanes().length, 2);
      section.endScopedHorizontalRange();
      assert.equal(section.getActivePlanes().length, 1, `Cycle ${i + 1}: restored single manual plane`);
    }

    // Restored manual plane (left preset, normal +X at center x=0) still clips x < -1 and retains x > +1
    const restoredPlanes = section.getActivePlanes();
    assert.equal(isPointClippedByPlanes(new THREE.Vector3(-2, 0, 0), restoredPlanes), true);
    assert.equal(isPointClippedByPlanes(new THREE.Vector3(2, 0, 0), restoredPlanes), false);
  });
});
