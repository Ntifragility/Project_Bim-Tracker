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

describe('Suite-wide Ribbon Model Tab Parity (shared commands)', () => {
  it('Tray adds only Find Tags and Sets to the shared Model layout', async () => {
    setupMockDom();
    const { createTrayRibbonDef } = await import('../../../src/ui/tray-adapter.js');
    const { createConduitRibbonDef } = await import('../../../conduit-takeoff/src/ui/conduit-adapter.js');

    const trayDef = createTrayRibbonDef({ api: {} });
    const conduitDef = createConduitRibbonDef({ api: {}, state: {} });

    const trayModel = trayDef.tabs.find((t) => t.id === 'model');
    const conduitModel = conduitDef.tabs.find((t) => t.id === 'model');

    assert.ok(trayModel, 'Cable Tray defines Model tab');
    assert.ok(conduitModel, 'Conduit Takeoff defines Model tab');

    const expected = extractTabVisualStructure(conduitModel);
    const views = expected.groups.find((group) => group.label === 'Views');
    views.slots[0].push({ label: 'Plan View', icon: 'camera-top', size: 'small' });
    const search = expected.groups.find((group) => group.label === 'Select & Search');
    assert.deepEqual(search.slots.map((slot) => slot.map((item) => item.label)), [
      ['Selection\nTree'], ['Find Items', 'Select Same \u25be'],
    ]);
    search.slots[1].unshift({ label: 'Find Tags', icon: 'tag', size: 'small' });
    search.slots.push([{ label: 'Sets', icon: 'metadata', size: 'big' }]);
    assert.deepEqual(extractTabVisualStructure(trayModel), expected);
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
