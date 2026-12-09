import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setupMockDom } from './dom-mock.js';
import { createRibbon } from '../src/index.js';

function extractTabVisualStructure(tab) {
  return {
    id: tab.id,
    label: tab.label,
    keytip: tab.keytip,
    groups: (tab.groups || []).map((g) => ({
      label: g.label,
      layoutKind: g.columns ? 'columns' : 'items',
      slots: (g.columns || g.items || []).map((slot) =>
        slot.map((item) => ({
          label: item.label,
          icon: item.icon,
          size: item.size,
        })),
      ),
    })),
  };
}

describe('Suite-wide Ribbon Model Tab Parity (Cable Tray === Conduit Takeoff)', () => {
  it('Conduit Takeoff Model tab matches Cable Tray Model tab groups, rows, labels, icons, and sizes 1:1', async () => {
    setupMockDom();
    const { createTrayRibbonDef } = await import('../../../src/ui/tray-adapter.js');
    const { createConduitRibbonDef } = await import('../../../conduit-takeoff/src/ui/conduit-adapter.js');

    const trayDef = createTrayRibbonDef({ api: {} });
    const conduitDef = createConduitRibbonDef({ api: {}, state: {} });

    const trayModel = trayDef.tabs.find((t) => t.id === 'model');
    const conduitModel = conduitDef.tabs.find((t) => t.id === 'model');

    assert.ok(trayModel, 'Cable Tray defines Model tab');
    assert.ok(conduitModel, 'Conduit Takeoff defines Model tab');

    assert.deepEqual(
      extractTabVisualStructure(conduitModel),
      extractTabVisualStructure(trayModel),
    );
  });

  it('both full Ribbon definitions mount cleanly through createRibbon contract validation', async () => {
    const { doc } = setupMockDom();
    const { createTrayRibbonDef } = await import('../../../src/ui/tray-adapter.js');
    const { createConduitRibbonDef } = await import('../../../conduit-takeoff/src/ui/conduit-adapter.js');

    const hostTray = doc.createElement('div');
    const hostConduit = doc.createElement('div');
    doc.body.appendChild(hostTray);
    doc.body.appendChild(hostConduit);

    const trayCtx = { api: {} };
    const conduitCtx = { api: {}, state: {} };

    const r1 = createRibbon(hostTray, createTrayRibbonDef(trayCtx), trayCtx);
    const r2 = createRibbon(hostConduit, createConduitRibbonDef(conduitCtx), conduitCtx);

    assert.ok(r1);
    assert.ok(r2);

    r1.destroy();
    r2.destroy();
  });
});
