import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeUniqueTagKey,
  buildUniqueTagIndex,
  computeSyncPlan,
  extractRegistryUpsertRows,
} from '../../../src/tagging/tag-sync.js';
import { createSupabaseRegistryClient } from 'supabase-io';
import {
  addTraySystemAssignmentsToIfc,
  extractTraySystemAssignmentsFromIfc,
} from '../../../src/ifc/ifc-tag-exporter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vectorsPath = path.resolve(__dirname, '../../../spec/vectors/tray/supabase-sync.json');
const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));

describe('tray/tag-sync golden vectors (spec/vectors/tray/supabase-sync.json)', () => {
  for (const tc of vectors.syncPlanCases) {
    it(`computeSyncPlan: ${tc.id}`, () => {
      const result = computeSyncPlan(tc.elements, tc.registryRows, tc.options);
      assert.deepEqual(result, tc.expected);
    });
  }

  for (const tc of vectors.extractUpsertCases) {
    it(`extractRegistryUpsertRows: ${tc.id}`, () => {
      const rows = extractRegistryUpsertRows(tc.elements);
      assert.deepEqual(rows, tc.expected);
    });
  }

  it('buildUniqueTagIndex groups multiple 3D elements sharing the same normalized UNIQUE TAG', () => {
    const index = buildUniqueTagIndex([
      { modelId: 'm1', localId: 1, elementTag: 'CT01.01.05' },
      { modelId: 'm1', localId: 2, elementTag: ' ct01.01.05 ' },
      { modelId: 'm2', localId: 9, componentId: 'CT01.01.05' },
      { modelId: 'm1', localId: 3, elementTag: '' },
    ]);
    assert.equal(index.size, 1);
    assert.equal(index.get(normalizeUniqueTagKey('ct01.01.05')).length, 3);
  });

  it('end-to-end pipeline: supabase-io -> computeSyncPlan -> IFC CCP_TRAY_SYSTEM roundtrip for shared UNIQUE TAGs', async () => {
    const sampleIfc = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('tray.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#10=IFCCABLECARRIERSEGMENT('0000000000000000000010',$,'Tray Part A',$,$,$,$,$);",
      "#11=IFCCABLECARRIERSEGMENT('0000000000000000000011',$,'Tray Part B',$,$,$,$,$);",
      "#12=IFCCABLECARRIERFITTING('0000000000000000000012',$,'Elbow 90',$,$,$,$,$);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\r\n');

    const client = createSupabaseRegistryClient(
      { url: 'https://demo.supabase.co', anonKey: 'anon-key', projectCode: 'PLANT_01' },
      {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify([
              { unique_tag: 'CT01.01.05', sub_tipo: 'ESCALERILLA', tension: 'MT', esc_acc: 'Bandeja' },
              { unique_tag: 'CT01.02.01', sub_tipo: 'CURVA 90', tension: 'BT', esc_acc: '' },
            ]);
          },
        }),
      },
    );

    const initialElements = [
      { modelId: 'm1', localId: 10, elementTag: 'CT01.01.05', componentId: 'CT01.01.05', systemTag: 'CT01.01', sequenceNumber: '05', plano: 'E-101', rev: '0' },
      { modelId: 'm1', localId: 11, elementTag: 'CT01.01.05', componentId: 'CT01.01.05', systemTag: 'CT01.01', sequenceNumber: '05', plano: 'E-101', rev: '0' },
      { modelId: 'm1', localId: 12, elementTag: 'CT01.02.01', componentId: 'CT01.02.01', systemTag: 'CT01.02', sequenceNumber: '01', plano: 'E-102', rev: 'A' },
    ];

    const remoteRows = await client.fetchByProject('PLANT_01');
    const plan = computeSyncPlan(initialElements, remoteRows);
    assert.equal(plan.updates.length, 3);

    const byLocalId = new Map(initialElements.map((e) => [e.localId, { ...e }]));
    for (const u of plan.updates) {
      Object.assign(byLocalId.get(u.localId), u.after);
    }

    const exported = addTraySystemAssignmentsToIfc(sampleIfc, Array.from(byLocalId.values()));
    const parsedBack = extractTraySystemAssignmentsFromIfc(exported.bytes);

    for (const sharedId of [10, 11]) {
      const rec = parsedBack.get(sharedId);
      assert.ok(rec, `element #${sharedId} should have CCP_TRAY_SYSTEM`);
      assert.equal(rec.elementTag, 'CT01.01.05');
      assert.equal(rec.subTipo, 'ESCALERILLA');
      assert.equal(rec.tension, 'MT');
      assert.equal(rec.escAcc, 'Bandeja');
      assert.equal(rec.plano, 'E-101');
      assert.equal(rec.rev, '0');
    }

    const fittingRec = parsedBack.get(12);
    assert.equal(fittingRec.elementTag, 'CT01.02.01');
    assert.equal(fittingRec.subTipo, 'CURVA 90');
    assert.equal(fittingRec.tension, 'BT');
    assert.equal(fittingRec.escAcc, 'Accesorio');
    assert.equal(fittingRec.plano, 'E-102');
    assert.equal(fittingRec.rev, 'A');
  });

  it('R11 & R12: Tag ribbon makes Supabase primary (no Link Excel) and unifies Excel export to exportTrayScheduleExcel', async () => {
    const { setupMockDom } = await import('../../ribbon-chrome/test/dom-mock.js');
    setupMockDom();
    const { createTrayRibbonDef } = await import('../../../src/ui/tray-adapter.js');
    const { SUPABASE_SYNC_COMMANDS } = await import('../../../src/ui/supabase-sync.js');

    let scheduleExportCalls = 0;
    let dialogOpened = 0;
    let busy = false;
    const mockApi = {
      getEffectiveTaggedElements: () => [{ modelId: 'm1', localId: 10, elementTag: 'CT01.01.01' }],
      exportTrayScheduleExcel: async () => {
        scheduleExportCalls += 1;
      },
      supabaseSync: {
        isBusy: () => busy,
        openDialog: () => {
          dialogOpened += 1;
        },
      },
    };

    const def = createTrayRibbonDef({ api: mockApi });
    const tagTab = def.tabs.find((t) => t.id === 'tag');
    assert.ok(tagTab);

    const tagCommandIds = tagTab.groups.flatMap((g) =>
      (g.columns || g.items || []).flatMap((slot) => slot.map((it) => it.id)),
    );
    assert.equal(tagCommandIds.includes('tray.link-excel'), false, 'Link Excel removed from Tag ribbon');
    assert.equal(tagTab.groups[0].label, 'Registry');
    assert.equal(tagCommandIds.includes('tray.sync-supabase'), true);
    assert.equal(tagCommandIds.includes('tray.supabase-push'), true);
    assert.equal(tagCommandIds.includes('tray.supabase-settings'), true);

    const tagCommands = tagTab.groups.flatMap((g) => (g.columns || g.items || []).flat());
    const syncCmd = tagCommands.find((it) => it.id === 'tray.sync-supabase');
    const pushCmd = tagCommands.find((it) => it.id === 'tray.supabase-push');
    assert.equal(syncCmd.label, SUPABASE_SYNC_COMMANDS.fromDb.label);
    assert.equal(pushCmd.label, SUPABASE_SYNC_COMMANDS.toDb.label);
    assert.equal(syncCmd.enabled(), true);
    assert.equal(pushCmd.enabled(), true);
    busy = true;
    assert.equal(syncCmd.enabled(), false, 'Shared command descriptor disables button while sync is busy');
    assert.equal(pushCmd.enabled(), false, 'Shared command descriptor disables push while sync is busy');
    busy = false;

    const systemsTab = def.tabs.find((t) => t.id === 'systems');
    const exportCmd = systemsTab.groups
      .flatMap((g) => (g.columns || g.items || []).flat())
      .find((it) => it.id === 'tray.export-mapping');
    assert.ok(exportCmd);
    assert.equal(exportCmd.label, 'Export Excel');
    assert.equal(exportCmd.enabled(), true);
    await exportCmd.run();
    assert.equal(scheduleExportCalls, 1, 'tray.export-mapping routes to canonical exportTrayScheduleExcel');

    const integrationsSec = def.settings.find((s) => s.id === 'integrations');
    const supabaseSetting = integrationsSec.items.find((i) => i.id === 'settings.supabase-registry');
    assert.equal(supabaseSetting.visible(), true);
    supabaseSetting.run();
    assert.equal(dialogOpened, 1);
  });
});
