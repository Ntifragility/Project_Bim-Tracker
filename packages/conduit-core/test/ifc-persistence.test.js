import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createNetwork,
  addNode,
  startRun,
  appendToRun,
  deleteRun,
  updateRun,
  exportOverlayIfc,
  extractConduitNetworkFromStep,
} from '../src/index.js';

function buildSampleNetwork() {
  let net = createNetwork();
  let r;
  r = addNode(net, { x: 0, y: 2.8, z: 0 });
  net = r.network;
  const n1 = r.nodeId;
  r = addNode(net, { x: 4.5, y: 2.8, z: 0 });
  net = r.network;
  const n2 = r.nodeId;
  r = addNode(net, { x: 4.5, y: 2.8, z: -3.2 });
  net = r.network;
  const n3 = r.nodeId;

  const started1 = startRun(net, { size: '3/4"', system: 'Power', name: 'C-101' }, n1);
  net = started1.network;
  net = appendToRun(net, started1.runId, n2);
  net = appendToRun(net, started1.runId, n3);

  r = addNode(net, { x: 1.0, y: 3.4, z: 2.0 });
  net = r.network;
  const m1 = r.nodeId;
  r = addNode(net, { x: 1.0, y: 4.6, z: 2.0 });
  net = r.network;
  const m2 = r.nodeId;

  const started2 = startRun(net, { size: '2"', system: 'Data', name: 'C-202' }, m1);
  net = started2.network;
  net = appendToRun(net, started2.runId, m2);

  return net;
}

describe('Conduit IFC-native persistence (zero .conduit.json sidecar)', () => {
  it('roundtrips multi-run network, coordinate transform, markers, and wasteFactor through IFC STEP', () => {
    const net = buildSampleNetwork();
    // Simulate georeferenced shift: scene (Y-up) <-> IFC original (Z-up + survey offset)
    const shift = { x: 500, y: 1200, z: 50 };
    const toOriginal = (pt) => ({
      x: pt.x + shift.x,
      y: -pt.z + shift.y,
      z: pt.y + shift.z,
    });
    const toScene = (orig) => ({
      x: orig.x - shift.x,
      y: orig.z - shift.z,
      z: -(orig.y - shift.y),
    });

    const markers = [
      { id: 'mk1', type: 'pull-box', position: { x: 4.5, y: 2.8, z: 0 }, notes: 'PB-01' },
    ];

    const ifcText = exportOverlayIfc({
      runs: net.runs,
      nodes: net.nodes,
      markers,
      wasteFactor: 0.12,
      schema: 'IFC4',
      toOriginal,
      getRunColor: (run) => (run.size === '2"' ? '#3b82f6' : '#f59e0b'),
    });

    const restored = extractConduitNetworkFromStep(ifcText, { toScene });
    assert.equal(restored.isConduitOverlay, true);
    assert.equal(restored.runs.length, 2);
    assert.equal(restored.nodes.length, 5);
    assert.equal(restored.settings.wasteFactor, 0.12);
    assert.equal(restored.markers.length, 1);
    assert.equal(restored.markers[0].notes, 'PB-01');
    assert.ok(Math.abs(restored.markers[0].position.x - 4.5) < 1e-3);
    assert.ok(Math.abs(restored.markers[0].position.y - 2.8) < 1e-3);

    const run1 = restored.runs.find((r) => r.name === 'C-101');
    assert.ok(run1);
    assert.equal(run1.size, '3/4"');
    assert.equal(run1.system, 'Power');
    assert.equal(run1.nodeIds.length, 3);

    const pts1 = run1.nodeIds.map((id) => restored.nodes.find((n) => n.id === id));
    assert.ok(Math.abs(pts1[0].x - 0) < 1e-3);
    assert.ok(Math.abs(pts1[1].x - 4.5) < 1e-3);
    assert.ok(Math.abs(pts1[2].z - -3.2) < 1e-3);
  });

  it('supports multi-generation load -> delete/resize/add -> re-export IFC cycles cleanly', () => {
    const gen1Net = buildSampleNetwork();
    const gen1Ifc = exportOverlayIfc({ runs: gen1Net.runs, nodes: gen1Net.nodes });

    const imported1 = extractConduitNetworkFromStep(gen1Ifc);
    let working = createNetwork();
    working.nodes = imported1.nodes;
    working.runs = imported1.runs;
    working.nextId = imported1.nextId;

    // Delete C-202, resize C-101 to 1-1/2", and add C-303
    const c202 = working.runs.find((r) => r.name === 'C-202');
    working = deleteRun(working, c202.id);
    const c101 = working.runs.find((r) => r.name === 'C-101');
    working = updateRun(working, c101.id, { size: '1-1/2"' });

    let r = addNode(working, { x: 10, y: 3, z: 10 });
    working = r.network;
    const a = r.nodeId;
    r = addNode(working, { x: 15, y: 3, z: 10 });
    working = r.network;
    const b = r.nodeId;
    const s3 = startRun(working, { size: '1"', system: 'Control', name: 'C-303' }, a);
    working = appendToRun(s3.network, s3.runId, b);

    const gen2Ifc = exportOverlayIfc({ runs: working.runs, nodes: working.nodes });
    const imported2 = extractConduitNetworkFromStep(gen2Ifc);

    assert.equal(imported2.runs.length, 2);
    assert.equal(imported2.runs.find((x) => x.name === 'C-202'), undefined);
    assert.equal(imported2.runs.find((x) => x.name === 'C-101')?.size, '1-1/2"');
    assert.equal(imported2.runs.find((x) => x.name === 'C-303')?.system, 'Control');
  });

  it('reconstructs legacy _overlay.ifc files lacking Waypoints property from IFCPOLYLINE geometry and ignores normal building IFCs', () => {
    const net = buildSampleNetwork();
    // Strip the Waypoints property line to simulate an older exported _overlay.ifc
    const legacyIfc = exportOverlayIfc({ runs: net.runs, nodes: net.nodes })
      .split(/\r?\n/)
      .filter((line) => !line.includes("'Waypoints'"))
      .join('\n');

    const restoredLegacy = extractConduitNetworkFromStep(legacyIfc);
    assert.equal(restoredLegacy.isConduitOverlay, true);
    assert.equal(restoredLegacy.runs.length, 2);
    assert.ok(restoredLegacy.runs[0].nodeIds.length >= 2);

    const buildingIfc = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0000000000000000000001',$,'Plant Building',$,$,$,$,$,$);",
      "#2=IFCWALL('0000000000000000000002',$,'Wall-1',$,$,$,$,$);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');

    const nonOverlay = extractConduitNetworkFromStep(buildingIfc);
    assert.equal(nonOverlay.isConduitOverlay, false);
    assert.equal(nonOverlay.runs.length, 0);
  });

  it('Conduit Ribbon removes .conduit.json Open/Save and wires QAT directly to conduit.proj-ifc', async () => {
    const { setupMockDom } = await import('../../ribbon-chrome/test/dom-mock.js');
    const { createRibbon } = await import('../../ribbon-chrome/src/index.js');
    const { doc } = setupMockDom();
    const { createConduitRibbonDef } = await import('../../../conduit-takeoff/src/ui/conduit-adapter.js');

    const ctx = { api: {}, state: { network: { runs: [] } } };
    const def = createConduitRibbonDef(ctx);

    assert.equal(def.qat.includes('conduit.proj-save'), false);
    assert.equal(def.qat.includes('conduit.proj-ifc'), true);

    const projectTab = def.tabs.find((t) => t.id === 'project');
    const cmdIds = projectTab.groups.flatMap((g) =>
      (g.columns || g.items || []).flatMap((slot) => slot.map((it) => it.id)),
    );
    assert.equal(cmdIds.includes('conduit.proj-load'), false);
    assert.equal(cmdIds.includes('conduit.proj-save'), false);
    assert.equal(cmdIds.includes('conduit.proj-ifc'), true);

    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const ribbon = createRibbon(host, def, ctx);
    assert.ok(ribbon);
    ribbon.destroy();
  });
});
