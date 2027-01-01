import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import {
  computeClippedAnchorPoint,
  filterPlanCandidates,
  formatPlanTagText,
  parseMetricNumber,
  transformRangeToWorldY,
  validatePlanRangeInput,
  verifyCommonProjectReference,
} from '../../../src/ui/tray-plan-range.js';
import { createTrayPlanController } from '../../../src/ui/tray-plan-controller.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vectorsPath = path.resolve(__dirname, '../../../spec/vectors/viewer/tray-plan-view.json');
const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));

describe('Cable Tray Plan View — Golden Vectors & Range Contract', () => {
  it('passes all parseMetricNumber golden vectors', () => {
    for (const v of vectors.parseMetricNumber) {
      const res = parseMetricNumber(v.input);
      assert.equal(res.ok, v.ok, `parseMetricNumber(${JSON.stringify(v.input)})`);
      if (v.ok) assert.equal(res.value, v.value);
    }
  });

  it('passes all validatePlanRange golden vectors', () => {
    for (const v of vectors.validatePlanRange) {
      const res = validatePlanRangeInput(v.input);
      assert.equal(res.ok, v.ok, v.name);
      if (v.ok) {
        assert.equal(res.lowerM, v.lowerM, `${v.name}: lowerM`);
        assert.equal(res.upperM, v.upperM, `${v.name}: upperM`);
      }
    }
  });

  it('passes all transformRangeToWorldY golden vectors (shifted origin & mm/m parity)', () => {
    for (const v of vectors.transformRangeToWorldY) {
      const res = transformRangeToWorldY({
        lowerM: v.lowerM,
        upperM: v.upperM,
        projectToWorldY: (z) => z + v.originShiftY,
      });
      assert.equal(res.ok, true, v.name);
      assert.equal(res.worldMinY, v.expectedMinY);
      assert.equal(res.worldMaxY, v.expectedMaxY);
    }
  });

  it('passes all clippedSegmentAnchor golden vectors (sloping run & vertical riser)', () => {
    for (const v of vectors.clippedSegmentAnchor) {
      const res = computeClippedAnchorPoint({
        segmentStart: v.segmentStart,
        segmentEnd: v.segmentEnd,
        worldMinY: v.worldMinY,
        worldMaxY: v.worldMaxY,
      });
      if (v.expected === null) {
        assert.equal(res, null, v.name);
      } else {
        assert.ok(res, v.name);
        assert.equal(res.x, v.expected.x);
        assert.equal(res.y, v.expected.y);
        assert.equal(res.z, v.expected.z);
        assert.equal(res.verified, true);
      }
    }
  });

  it('passes all formatPlanTagText golden vectors without deriving Unique <-> System', () => {
    for (const v of vectors.formatPlanTagText) {
      const text = formatPlanTagText(v);
      assert.equal(text, v.expected);
    }
  });

  it('filters stacked trays, hidden elements, and repeated localIds across models cleanly', () => {
    const candidates = [
      { modelId: 'mA', localId: 10, minY: 9.45, maxY: 9.55, tag: 'LOWER-A' },
      { modelId: 'mA', localId: 20, minY: 10.75, maxY: 10.85, tag: 'UPPER-A' },
      { modelId: 'mB', localId: 10, minY: 9.40, maxY: 9.60, tag: 'LOWER-B' }, // repeated localId in second model
      { modelId: 'mA', localId: 30, minY: 9.45, maxY: 9.55, tag: 'HIDDEN-A' },
    ];
    const isVisible = (m, id) => !(m === 'mA' && id === 30);

    const lower = filterPlanCandidates(candidates, { worldMinY: 9.0, worldMaxY: 10.0, isVisible });
    assert.deepEqual(lower.map((c) => c.key), ['mA:10', 'mB:10']);

    const upper = filterPlanCandidates(candidates, { worldMinY: 10.3, worldMaxY: 11.3, isVisible });
    assert.deepEqual(upper.map((c) => c.key), ['mA:20']);
  });

  it('rejects unaligned federated models instead of silently superimposing elevations', () => {
    const coords = { toScene: ({ x, y, z }) => ({ x, y: z - 2.0, z: -y }) };
    const check = verifyCommonProjectReference(
      [
        { name: 'Trays_A.ifc', visible: true },
        { name: 'External_Local.ifc', visible: true, unalignedLocalReference: true },
      ],
      coords,
    );
    assert.equal(check.ok, false);
    assert.match(check.error, /External_Local\.ifc/);
  });
});

describe('Cable Tray Plan View — Controller Lifecycle, Framing, Guards & Restoration', () => {
  function makeTestHarness() {
    let projectionMode = 'Perspective';
    const orthoCam = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 1000);
    const perspCam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    perspCam.position.set(12, 15, 18);

    const target = new THREE.Vector3(1, 2, 3);
    const lookAtCalls = [];
    const controls = {
      enabled: true,
      minPolarAngle: 0,
      maxPolarAngle: Math.PI,
      minAzimuthAngle: -Infinity,
      maxAzimuthAngle: Infinity,
      mouseButtons: { left: 1, middle: 2, right: 4 },
      constructor: { ACTION: { ROTATE: 1, TRUCK: 2, DOLLY: 8 } },
      getTarget(out) { out.copy(target); return out; },
      async setLookAt(px, py, pz, tx, ty, tz) {
        lookAtCalls.push([px, py, pz, tx, ty, tz]);
        const cam = projectionMode === 'Orthographic' ? orthoCam : perspCam;
        cam.position.set(px, py, pz);
        target.set(tx, ty, tz);
      },
      zoomTo(z) { orthoCam.zoom = z; },
    };

    const camera = {
      get three() { return projectionMode === 'Orthographic' ? orthoCam : perspCam; },
      controls,
      projection: {
        get current() { return projectionMode; },
        set(next) { projectionMode = next; },
      },
    };

    let sectionSlab = null;
    let sectionRestoredCount = 0;
    let normalLabelsVisible = false;
    let prefWriteCalls = 0;
    let clickSuspended = false;
    let coordMode = 'project';

    const boxLower = new THREE.Box3(new THREE.Vector3(4, 9.45, -2), new THREE.Vector3(8, 9.55, 2));
    const boxUpper = new THREE.Box3(new THREE.Vector3(4, 10.75, -2), new THREE.Vector3(8, 10.85, 2));
    const model = {
      modelId: 'm1',
      box: new THREE.Box3(new THREE.Vector3(4, 9.45, -2), new THREE.Vector3(8, 10.85, 2)),
      getBoxes: async (ids) => ids.map((id) => (id === 1 ? boxLower : boxUpper)),
    };

    const ctx = {
      loadedModels: [{ uuid: 'm1', name: 'Trays.ifc', visible: true, model }],
      world: { camera },
      components: { get: () => null },
      isFloatingLabelsActive: false,
      tagLabelManager: {
        isActive: () => normalLabelsVisible,
        setVisible: async (v) => { normalLabelsVisible = Boolean(v); },
      },
      engine: {
        coordinates: { toScene: ({ x, y, z }) => ({ x, y: z, z: -y }) },
        section: {
          beginScopedHorizontalRange: (minY, maxY) => { sectionSlab = { minY, maxY }; },
          updateScopedHorizontalRange: (minY, maxY) => { sectionSlab = { minY, maxY }; },
          endScopedHorizontalRange: () => { sectionSlab = null; sectionRestoredCount += 1; },
        },
        modelIndex: {
          getRecords: () => [
            { modelId: 'm1', localId: 1, ifcClass: 'IfcCableCarrierSegment' },
            { modelId: 'm1', localId: 2, ifcClass: 'IfcCableCarrierSegment' },
          ],
          getRecord: (_m, lid) => ({ modelId: 'm1', localId: lid, ifcClass: 'IfcCableCarrierSegment' }),
        },
        visibility: { isItemVisible: () => true, onStateChange: () => () => {} },
        isolation: { getMode: () => 'none', getIsolatedElements: () => ({}) },
        autoOrbit: { isActive: () => false, stop: () => {}, start: () => {} },
        cameraNav: { getState: () => ({ cursorOrbitPivot: true }), setCursorOrbitPivotEnabled: () => {} },
      },
    };

    const api = {
      getCoordMode: () => coordMode,
      setCoordMode: (m) => { coordMode = m; },
      findLoadedModelEntry: () => ctx.loadedModels[0],
      getEffectiveTaggedElements: () => [
        { modelId: 'm1', localId: 1, elementTag: 'AT8.01.01', systemTag: 'AT8', ifcClass: 'IfcCableCarrierSegment' },
        { modelId: 'm1', localId: 2, elementTag: 'AT8.01.02', systemTag: 'AT8', ifcClass: 'IfcCableCarrierSegment' },
      ],
      setFloatingLabelsActive: async () => { prefWriteCalls += 1; },
      taggingAuxBar: {
        isClickToTagActive: () => true,
        setPlanViewSuspended: (v) => { clickSuspended = Boolean(v); },
      },
      refreshRibbon: () => {},
    };

    return {
      ctx,
      api,
      getProjection: () => projectionMode,
      getSectionSlab: () => sectionSlab,
      getSectionRestoredCount: () => sectionRestoredCount,
      getPrefWriteCalls: () => prefWriteCalls,
      isClickSuspended: () => clickSuspended,
      getTarget: () => target.clone(),
      setTarget: (x, y, z) => target.set(x, y, z),
      setCoordMode: (m) => { coordMode = m; },
      orthoCam,
    };
  }

  it('switches elevations preserving XY framing & zoom, suspends Click ON, never writes label preferences, and restores 3D cleanly across 10 cycles', async () => {
    const h = makeTestHarness();
    const ctrl = createTrayPlanController(h.ctx, {}, h.api);

    // Rejects Shared (IFC Survey) without silently switching
    h.setCoordMode('shared');
    const badDatum = await ctrl.apply({ elevation: '9.500', below: '0.500', above: '0.500' });
    assert.equal(badDatum.ok, false);
    assert.equal(h.api.getCoordMode(), 'shared', 'Never silently switches datum');
    assert.equal(ctrl.isActive(), false);

    // Switch to Project Base Point and apply +9.500 m
    h.setCoordMode('project');
    const res1 = await ctrl.apply({ elevation: '9.500', below: '0.500', above: '0.500' });
    assert.equal(res1.ok, true);
    assert.equal(h.getProjection(), 'Orthographic');
    assert.deepEqual(h.getSectionSlab(), { minY: 9.0, maxY: 10.0 });
    assert.equal(h.isClickSuspended(), true, 'Click ON visibly suspended in Plan View');
    assert.equal(h.getPrefWriteCalls(), 0, 'Never writes user label preferences');

    // Simulate user panning to (7.25, 9.5, -1.5) and zooming to 2.5
    h.setTarget(7.25, 9.5, -1.5);
    h.orthoCam.zoom = 2.5;

    // Change elevation to +10.800 m -> preserves horizontal XY (7.25, -1.5) and zoom (2.5)
    const res2 = await ctrl.apply({ elevation: '10.800', below: '0.500', above: '0.500' });
    assert.equal(res2.ok, true);
    assert.deepEqual(h.getSectionSlab(), { minY: 10.3, maxY: 11.3 });
    assert.equal(h.getTarget().x, 7.25);
    assert.equal(h.getTarget().z, -1.5);
    assert.equal(h.orthoCam.zoom, 2.5);

    // Invalid input keeps last applied plan intact
    const badInput = await ctrl.apply({ elevation: '1,234.56', below: '0.500', above: '0.500' });
    assert.equal(badInput.ok, false);
    assert.equal(ctrl.isActive(), true);
    assert.deepEqual(h.getSectionSlab(), { minY: 10.3, maxY: 11.3 });

    // Empty range shows actionable message and disables Fit
    const emptyRes = await ctrl.apply({ elevation: '50.000', below: '0.500', above: '0.500' });
    assert.equal(emptyRes.ok, true);
    assert.equal(ctrl.getState().canFit, false);
    assert.match(ctrl.getState().warning, /No visible geometry in this range/i);

    // Exit restores Perspective camera, prior pose, Click ON, and section
    await ctrl.exit();
    assert.equal(ctrl.isActive(), false);
    assert.equal(h.getProjection(), 'Perspective');
    assert.equal(h.getSectionSlab(), null);
    assert.equal(h.isClickSuspended(), false);
    assert.equal(h.getPrefWriteCalls(), 0);

    // 10 open/exit cycles leave zero leaks
    for (let i = 0; i < 10; i += 1) {
      const r = await ctrl.apply({ elevation: '9.500', below: '0.500', above: '0.500' });
      assert.equal(r.ok, true);
      await ctrl.exit();
      assert.equal(ctrl.isActive(), false);
      assert.equal(ctrl.getState().markerCount, 0);
    }
    ctrl.dispose();
  });
});
