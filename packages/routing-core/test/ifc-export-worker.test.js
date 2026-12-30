import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addTraySystemAssignmentsToIfc,
  extractTraySystemAssignmentsFromIfc,
} from '../../../src/ifc/ifc-tag-exporter.js';
import { exportUnifiedIfcAsync } from '../../../src/ui/unified-export.js';

// Fixture with:
// - #100 and #101 SHARING the exact same IFCPROPERTYSET #210 (via #211)
// - #102 with its own IFCPROPERTYSET #220 sharing IFCPROPERTYSINGLEVALUE #201 with #210
// - #300 geometry entity that MUST remain byte-for-byte intact
const SHARED_PSET_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('shared.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#100=IFCCABLECARRIERFITTING('1fLomI4lnAzhimhd8JyB$v',$,'BANDEJA - Bend 1',$,$,$,$,'ORIG-100');
#101=IFCCABLECARRIERFITTING('2aBCdE4lnAzhimhd8JyB_w',$,'BANDEJA - Bend 2',$,$,$,$,'ORIG-101');
#102=IFCCABLECARRIERSEGMENT('3zXYwV4lnAzhimhd8JyB01',$,'BANDEJA - Straight',$,$,$,$,'ORIG-102');
#201=IFCPROPERTYSINGLEVALUE('Plano',$,IFCLABEL('LY-009'),$);
#202=IFCPROPERTYSINGLEVALUE('CCP_Tag_Unico',$,IFCLABEL('PT1.01.01'),$);
#203=IFCPROPERTYSINGLEVALUE('SystemTag',$,IFCLABEL('SYS-OLD'),$);
#204=IFCPROPERTYSINGLEVALUE('UnrelatedProp',$,IFCLABEL('KEEP-ME'),$);
#210=IFCPROPERTYSET('0aBCdE4lnAzhimhd8JyB10',$,'CCP_TRAY_SYSTEM',$,(#201,#202,#203,#204));
#211=IFCRELDEFINESBYPROPERTIES('0aBCdE4lnAzhimhd8JyB11',$,$,$,(#100,#101),#210);
#220=IFCPROPERTYSET('0aBCdE4lnAzhimhd8JyB20',$,'CCP_TRAY_SYSTEM',$,(#201));
#221=IFCRELDEFINESBYPROPERTIES('0aBCdE4lnAzhimhd8JyB21',$,$,$,(#102),#220);
#300=IFCCARTESIANPOINT((12.345,67.89,0.0));
ENDSEC;
END-ISO-10303-21;
`;

describe('Phase 1 — Reusable single-pass Worker IFC exporter + Cable Tray adapter', () => {
  it('protects shared IFCPROPERTYSET, shared IFCPROPERTYSINGLEVALUE, GlobalIds, geometry, and unrelated values; respects explicit clears and independent SystemTag/UNIQUE TAG without introducing ComponentId', () => {
    const res = addTraySystemAssignmentsToIfc(SHARED_PSET_IFC, [
      // Edit #100 ONLY (shares #210 with #101): clear CCP_Tag_Unico, keep independent SystemTag, change Plano
      { localId: 100, systemTag: 'SYS-INDEPENDENT', elementTag: '', plano: 'LY-011', subTipo: '1200-G' },
      // Edit #102 ONLY (shares #201 'Plano' with #210): change Plano -> must NOT mutate #101's Plano!
      { localId: 102, plano: 'LY-015' },
    ]);

    assert.equal(res.applied.length, 2);
    assert.equal(res.skipped.length, 0);

    // Geometry & GlobalIds untouched
    assert.match(res.text, /#300=IFCCARTESIANPOINT\(\(12\.345,67\.89,0\.0\)\);/);
    assert.match(res.text, /#100=IFCCABLECARRIERFITTING\('1fLomI4lnAzhimhd8JyB\$v'/);
    assert.match(res.text, /#101=IFCCABLECARRIERFITTING\('2aBCdE4lnAzhimhd8JyB_w'/);
    assert.match(res.text, /#102=IFCCABLECARRIERSEGMENT\('3zXYwV4lnAzhimhd8JyB01'/);
    // Unrelated property preserved & ComponentId never introduced
    assert.match(res.text, /'UnrelatedProp',\$,IFCLABEL\('KEEP-ME'\)/);
    assert.doesNotMatch(res.text, /'ComponentId'/);

    // Reopen / re-parse exported IFC and verify every element independently!
    const reread = extractTraySystemAssignmentsFromIfc(res.bytes, { includeEmpty: true });
    const r100 = reread.get(100);
    const r101 = reread.get(101);
    const r102 = reread.get(102);

    assert.equal(r100.elementTag, '', 'Explicit clear on #100 preserved');
    assert.equal(r100.systemTag, 'SYS-INDEPENDENT', 'Independent SystemTag preserved when UNIQUE TAG is cleared');
    assert.equal(r100.plano, 'LY-011');
    assert.equal(r100.subTipo, '1200-G');

    assert.equal(r101.elementTag, 'PT1.01.01', 'Sibling #101 sharing #210 MUST remain untouched');
    assert.equal(r101.systemTag, 'SYS-OLD');
    assert.equal(r101.plano, 'LY-009', 'Sibling #101 Plano MUST NOT be corrupted by #100 or #102');

    assert.equal(r102.plano, 'LY-015', '#102 updated via copy-on-write on shared single value #201');
  });

  it('snapshots edits at start, supports cancellation, and requires confirmation before downloading partial output with skipped items', async () => {
    const srcBytes = new TextEncoder().encode(SHARED_PSET_IFC);
    const loadedModels = [{ name: 'shared.ifc', uuid: 'm1', sourceIfcBytes: srcBytes }];
    const tagAssignments = new Map([
      ['m1:100', { modelId: 'm1', localId: 100, elementTag: 'PT9.01.01', plano: 'LY-011' }],
      ['m1:99999', { modelId: 'm1', localId: 99999, elementTag: 'MISSING-EL', plano: 'LY-011' }], // will be skipped!
    ]);

    // 1. Cancellation aborts cleanly with zero downloads
    const ac = new AbortController();
    ac.abort();
    const downloads = [];
    await assert.rejects(
      () =>
        exportUnifiedIfcAsync({
          loadedModels,
          tagAssignments,
          signal: ac.signal,
          preferWorker: false,
          triggerDownload: (b, n) => downloads.push({ b, n }),
        }),
      (err) => err?.cancelled === true,
    );
    assert.equal(downloads.length, 0);

    // 2. Partial output confirmation declined -> zero downloads, edits made during export preserved!
    let confirmPayload = null;
    const declined = await exportUnifiedIfcAsync({
      loadedModels,
      tagAssignments,
      preferWorker: false,
      onProgress: () => {
        // Mutate live tagAssignments during export -> must NOT corrupt snapshot AND must survive!
        tagAssignments.set('m1:100', { modelId: 'm1', localId: 100, elementTag: 'EDITED-DURING-EXPORT', plano: 'LY-099' });
      },
      confirmPartialDownload: async (info) => {
        confirmPayload = info;
        return false;
      },
      triggerDownload: (b, n) => downloads.push({ b, n }),
    });
    assert.equal(declined.partialDeclined, true);
    assert.equal(confirmPayload.skippedCount, 1);
    assert.equal(downloads.length, 0, 'Declining partial output must not download');
    assert.equal(tagAssignments.get('m1:100').elementTag, 'EDITED-DURING-EXPORT', 'Live edit during export preserved');

    // 3. Partial output confirmation accepted -> downloads exported IFC reflecting snapshot!
    const accepted = await exportUnifiedIfcAsync({
      loadedModels,
      tagAssignments,
      preferWorker: false,
      confirmPartialDownload: async () => true,
      triggerDownload: (b, n) => downloads.push({ b, n }),
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.skippedCount, 1);
    assert.equal(downloads.length, 1);
    const reread = extractTraySystemAssignmentsFromIfc(downloads[0].b, { includeEmpty: true });
    assert.equal(reread.get(100).elementTag, 'EDITED-DURING-EXPORT');
  });
});
