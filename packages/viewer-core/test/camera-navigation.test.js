import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";

import {
  computeAdaptiveFrustum,
  computeSurfaceZoomStep,
  computeRobustCoreBoundingBox,
  createCameraNavigationController,
} from "../src/index.js";

describe("Revizto Camera Navigation & Adaptive Frustum", () => {
  it("drops near plane to 15 mm (0.015 m) for close-up detail inspection even when target is far away", () => {
    const res = computeAdaptiveFrustum({
      cameraDistance: 50,
      nearestSurfaceDistance: 0.2,
      modelRadius: 120,
    });
    assert.equal(res.near, 0.015);
    assert.ok(res.far >= 2000);
    assert.ok(res.far / res.near <= 150000);
  });

  it("scales near and far cleanly for multi-kilometer site overviews without Z-fighting", () => {
    const res = computeAdaptiveFrustum({
      cameraDistance: 600,
      nearestSurfaceDistance: null,
      modelRadius: 2000,
    });
    assert.equal(res.near, 1);
    assert.equal(res.far, 2000 * 8 + 600 * 2);
  });

  it("shrinks wheel zoom steps proportionally when approaching a close surface", () => {
    const step = computeSurfaceZoomStep({
      surfaceDistance: 0.3,
      targetDistance: 100,
      wheelDeltaY: -100,
    });
    assert.equal(step.direction, 1);
    assert.equal(step.shouldReanchorTarget, true);
    assert.ok(step.stepDistance < 0.06, `expected fine close-up step, got ${step.stepDistance}`);
  });

  it("tunes camera-controls minDistance to 0.05m and enforces adaptive near/far on updates", () => {
    const camera = new THREE.PerspectiveCamera(60, 1.5, 1, 1000);
    camera.position.set(0, 0, 2);
    const target = new THREE.Vector3(0, 0, 0);
    const listeners = new Map();
    const controls = {
      minDistance: 6,
      maxDistance: 1000,
      dollyToCursor: true,
      infinityDolly: true,
      dollySpeed: 1,
      smoothTime: 0.2,
      getTarget(out) {
        out.copy(target);
      },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      removeEventListener(type) {
        listeners.delete(type);
      },
    };

    const nav = createCameraNavigationController({
      world: { camera: { three: camera, controls } },
    });

    assert.equal(controls.minDistance, 0.05);
    assert.equal(controls.maxDistance, 50000);
    assert.equal(camera.near, 0.015);
    assert.ok(camera.far >= 2000);

    // Simulate zooming out to 400m
    camera.position.set(0, 0, 400);
    listeners.get("update")?.();
    assert.equal(camera.near, 1);

    nav.dispose();
  });

  it("dynamically filters multi-kilometer stray outliers while preserving clean facility bounds", () => {
    const positions = [];
    // 200 plant elements clustered inside X:[-220, 10], Y:[-3, 5], Z:[-30, 150]
    for (let i = 0; i < 200; i++) {
      const t = i / 199;
      positions.push({
        x: -220 + t * 230,
        y: -3 + (i % 8),
        z: -30 + t * 180,
      });
    }
    // 2 stray CAD survey markers ~5 km away
    positions.push({ x: 640, y: 3870, z: 4838 });
    positions.push({ x: 600, y: 3800, z: 4700 });

    const rawBox = new THREE.Box3(
      new THREE.Vector3(-252, -10, -103),
      new THREE.Vector3(640, 3870, 4838),
    );

    const coreBox = computeRobustCoreBoundingBox(positions, rawBox);
    assert.ok(!coreBox.isEmpty());
    // Should exclude the 3870m / 4838m outliers and bound the ~230m x 180m plant
    assert.ok(coreBox.max.y < 100, `expected max.y < 100m, got ${coreBox.max.y}`);
    assert.ok(coreBox.max.z < 300, `expected max.z < 300m, got ${coreBox.max.z}`);
    assert.ok(coreBox.min.x <= -220);
    assert.ok(coreBox.max.x >= 10);
  });

  it("enforces middle-mouse ACTION.TRUCK, responsive truckSpeed, and draggingSmoothTime", () => {
    const camera = new THREE.PerspectiveCamera(60, 1.5, 1, 1000);
    camera.position.set(10, 10, 10);
    const target = new THREE.Vector3(0, 0, 0);
    const MockControls = function () {};
    MockControls.ACTION = { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 4 };
    const controls = new MockControls();
    controls.minDistance = 6;
    controls.maxDistance = 1000;
    controls.dollySpeed = 1;
    controls.truckSpeed = 1;
    controls.smoothTime = 0.2;
    controls.draggingSmoothTime = 0.2;
    controls.mouseButtons = { left: 1, middle: 4, right: 2 };
    controls.getTarget = (out) => out.copy(target);
    controls.addEventListener = () => {};
    controls.removeEventListener = () => {};

    const nav = createCameraNavigationController({
      world: { camera: { three: camera, controls } },
    });

    assert.equal(controls.mouseButtons.middle, MockControls.ACTION.TRUCK);
    assert.equal(controls.truckSpeed, 2.0);
    assert.equal(controls.draggingSmoothTime, 0.06);
    nav.dispose();
  });

  it("records settled camera poses, ignores micro-jitters, and supports undoCamera / redoCamera", async () => {
    const camera = new THREE.PerspectiveCamera(60, 1.5, 0.1, 2000);
    camera.position.set(0, 5, 10);
    const target = new THREE.Vector3(0, 0, 0);
    const listeners = new Map();
    const lookAtCalls = [];
    const controls = {
      getTarget(out) { out.copy(target); },
      async setLookAt(px, py, pz, tx, ty, tz, animate) {
        camera.position.set(px, py, pz);
        target.set(tx, ty, tz);
        lookAtCalls.push({ px, py, pz, tx, ty, tz, animate });
        // Simulate camera-controls firing rest after setLookAt
        listeners.get("rest")?.();
      },
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type) { listeners.delete(type); },
    };

    const nav = createCameraNavigationController({
      world: { camera: { three: camera, controls } },
    });

    assert.equal(nav.canUndoCamera(), false);

    // Micro-jitter (< 0.35m) should NOT push history
    camera.position.set(0.05, 5, 10);
    listeners.get("rest")?.();
    assert.equal(nav.canUndoCamera(), false);

    // Meaningful move to a random point
    camera.position.set(40, 15, -30);
    target.set(10, 2, -5);
    listeners.get("rest")?.();
    assert.equal(nav.canUndoCamera(), true);

    // Undo returns to (0, 5, 10) and enables redo
    assert.equal(nav.undoCamera(), true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(lookAtCalls.at(-1).px, 0);
    assert.equal(nav.canUndoCamera(), false);
    assert.equal(nav.canRedoCamera(), true);

    // Redo returns to (40, 15, -30)
    assert.equal(nav.redoCamera(), true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(lookAtCalls.at(-1).px, 40);
    assert.equal(nav.canUndoCamera(), true);

    nav.dispose();
  });
});
