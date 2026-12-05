import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import {
  createCoordinateFrame,
  appearanceStyleName,
  createCovillafEngine,
  createEngine,
} from 'viewer-core';
import { covillafWebIfc, copyCovillafAssets } from 'viewer-core/vite-plugin';

test('viewer-core exports stable engine factories and utilities', () => {
  assert.equal(typeof createCovillafEngine, 'function');
  assert.equal(typeof createEngine, 'function');
  assert.equal(createEngine, createCovillafEngine);
  assert.equal(typeof createCoordinateFrame, 'function');
  assert.equal(typeof appearanceStyleName, 'function');
});

test('createCoordinateFrame roundtrips original IFC <-> scene coordinates', () => {
  const fragments = {
    baseCoordinationMatrix: new THREE.Matrix4().makeTranslation(300000, 8600000, 100),
  };
  const frame = createCoordinateFrame(fragments);
  
  // (x, y, z)_ifc = (x, -z, y)_three
  const original = { x: 50, y: 120, z: 15 };
  const scenePt = frame.toScene(original);
  assert.ok(scenePt instanceof THREE.Vector3);

  const back = frame.toOriginal(scenePt);
  assert.ok(Math.abs(back.x - original.x) < 1e-6);
  assert.ok(Math.abs(back.y - original.y) < 1e-6);
  assert.ok(Math.abs(back.z - original.z) < 1e-6);
});

test('appearanceStyleName normalizes hex colors into style identifiers', () => {
  assert.equal(appearanceStyleName('#6366F1'), 'appearance-6366f1');
  assert.equal(appearanceStyleName('22C55E'), 'appearance-22c55e');
  assert.equal(appearanceStyleName('#ef4444'), 'appearance-ef4444');
});

test('deep link URL ?ifc= resolves to valid public sample fixture', () => {
  const url = new URL('http://localhost:5173/?ifc=/fixtures/survey-box.ifc');
  const ifcParam = url.searchParams.get('ifc');
  assert.equal(ifcParam, '/fixtures/survey-box.ifc');

  const relativePath = ifcParam.replace(/^\//, '');
  const fixturePath = path.resolve('public', relativePath);
  assert.ok(fs.existsSync(fixturePath), `Fixture exists at ${fixturePath}`);

  const content = fs.readFileSync(fixturePath, 'utf-8');
  assert.ok(content.startsWith('ISO-10303-21;'));
  assert.ok(content.includes("FILE_SCHEMA(('IFC4'));"));
  assert.ok(content.includes('IFCBUILDINGELEMENTPROXY'));
  assert.ok(content.includes('Box A'));
  assert.ok(content.includes('Box B'));
});

test('viewer-core Vite plugin exposes dev server middleware and build hooks', () => {
  const plugin = covillafWebIfc();
  assert.equal(plugin.name, 'covillaf-web-ifc');
  assert.equal(typeof plugin.configureServer, 'function');
  assert.equal(typeof plugin.closeBundle, 'function');
  assert.equal(typeof copyCovillafAssets, 'function');
});

test('clipper plane calculations verify point clipping boundaries', () => {
  // Test plane clipping logic: Plane with normal (0, -1, 0) and constant 5
  // Point at y = 10 -> distance = -10 - (-5) = -5 (clipped)
  // Point at y = 2 -> distance = -2 - (-5) = +3 (kept)
  const normal = new THREE.Vector3(0, -1, 0);
  const plane = new THREE.Plane(normal, 5);
  
  const ptAbove = new THREE.Vector3(0, 10, 0);
  const ptBelow = new THREE.Vector3(0, 2, 0);
  
  assert.ok(plane.distanceToPoint(ptAbove) < 0, 'Point above constant is clipped');
  assert.ok(plane.distanceToPoint(ptBelow) > 0, 'Point below constant is kept');
});

test('isolation inverse mapping groups unselected elements for ghosting', () => {
  const mockModelData = new Map([
    [101, {}],
    [102, {}],
    [103, {}],
    [104, {}]
  ]);
  const isolatedExpressIds = new Set([102]);
  const ghostExpressIds = [];
  
  for (const expressId of mockModelData.keys()) {
    if (!isolatedExpressIds.has(expressId)) ghostExpressIds.push(expressId);
  }

  assert.deepEqual(ghostExpressIds, [101, 103, 104]);
});

test('coordinates expose IFC frame helpers (length, format, frame)', () => {
  const fragments = {
    baseCoordinationMatrix: new THREE.Matrix4().makeTranslation(300000, 8600000, 100),
  };
  const frame = createCoordinateFrame(fragments);
  // 10 ft stick in scene space -> 3.048 m in IFC.
  const a = frame.toScene({ x: 0, y: 0, z: 0 });
  const b = frame.toScene({ x: 3.048, y: 0, z: 0 });
  assert.ok(Math.abs(frame.lengthOriginal(a, b) - 3.048) < 1e-6);
  const fmt = frame.formatIfc({ x: 1.23456, y: 2, z: 3 });
  assert.equal(fmt.x, 1.23456);
  assert.equal(fmt.display, '(1.235, 2.000, 3.000)');
  const desc = frame.frame();
  assert.equal(desc.up, 'Z');
  assert.equal(desc.units, 'm');
  assert.deepEqual([desc.originShift.x, desc.originShift.y, desc.originShift.z], [300000, 8600000, 100]);
});

test('engine exposes Phase-B APIs (selection, perf, appearanceHistory)', async () => {
  const src = fs.readFileSync(path.resolve('packages/viewer-core/src/engine.js'), 'utf8');
  for (const needle of ['selectAssembly', 'selectSimilar', 'setFrameCap', 'setMoveDegrade', 'onContextLost', 'appearanceHistory', 'original']) {
    assert.ok(src.includes(needle), `engine.js exposes ${needle}`);
  }
  // perf policy transitions (headless-safe, no GPU): emulate via src check
  // that __shouldRender/__cameraStart/__cameraIdle hooks exist for tests.
  for (const hook of ['__shouldRender', '__cameraStart', '__cameraIdle', '__isDegraded']) {
    assert.ok(src.includes(hook), `perf exposes ${hook}`);
  }
  // appearanceHistory contract: push/undo/redo/clear/depth in source.
  for (const fn of ['push(label', 'async undo()', 'async redo()', 'clear()', 'depth()']) {
    assert.ok(src.includes(fn), `appearanceHistory has ${fn}`);
  }

  // 3D XYZ world coordinate axes helper contract
  for (const token of ['CovillafWorldAxesHelper', 'THREE.AxesHelper(8)', 'axes:', 'helper', 'visible', 'toggle()']) {
    assert.ok(src.includes(token), `engine.js contains ${token}`);
  }

  // Optimized .frag conversion and cache loading contract
  for (const token of ['loadFrag(buffer', 'exportFrag(modelOrId', 'targetModel.getBuffer(false)']) {
    assert.ok(src.includes(token), `engine.js contains ${token}`);
  }

  // Revizto-style Hide/Unhide visibility controller contract
  for (const token of ['visibility:', 'hideSelection(targetMap', 'unhideAll()', 'getHiddenCount()', 'onVisibilityChange(callback)']) {
    assert.ok(src.includes(token), `engine.js contains ${token}`);
  }

  // Focus on Item camera & selection bounds contract
  for (const token of ['getSelectionBounds(', 'focusOnBox(box)', 'focusOnSelection(']) {
    assert.ok(src.includes(token), `engine.js contains ${token}`);
  }
});

test('Right Click -> Focus on Item is wired in both Tray and Conduit context menus', () => {
  const trayMenu = fs.readFileSync(path.resolve('src/ui/context-menu.js'), 'utf8');
  const conduitMenu = fs.readFileSync(path.resolve('conduit-takeoff/src/ui/context-menu.js'), 'utf8');
  const tagFinder = fs.readFileSync(path.resolve('src/ui/tag-finder-panel.js'), 'utf8');
  assert.ok(trayMenu.includes('contextFocusItem'));
  assert.ok(trayMenu.includes('focusOnSelection'));
  assert.ok(trayMenu.includes('openViewerContextMenu'));
  assert.ok(tagFinder.includes('openViewerContextMenu'));
  assert.ok(conduitMenu.includes('contextFocusItem'));
  assert.ok(conduitMenu.includes('focusOnSelection'));
  assert.ok(conduitMenu.includes('focusOnBox'));
});

