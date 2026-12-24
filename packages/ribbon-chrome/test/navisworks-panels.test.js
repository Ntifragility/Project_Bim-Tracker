import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setupMockDom } from './dom-mock.js';
import { createSharedModelTab, createNavisworksWorkspace } from '../src/index.js';
import {
  createModelPropertyIndex,
  extractElementIdentityAndDimensions,
} from '../../viewer-core/src/index.js';

describe('ribbon-chrome / Navisworks Select & Search ribbon group + panels', () => {
  it('createSharedModelTab exposes Select & Search group between Views and Visibility', () => {
    const tab = createSharedModelTab({ prefix: 'tray' });
    const labels = tab.groups.map((g) => g.label);
    assert.deepEqual(labels, ['Source', 'Views', 'Select & Search', 'Visibility']);

    const selectGroup = tab.groups[2];
    const cmdIds = selectGroup.columns.flat().map((c) => c.id);
    assert.deepEqual(cmdIds, ['tray.selection-tree', 'tray.find-items', 'tray.select-same']);
  });

  it('mounts Selection Tree on right side and executes Find All for Same Family + 200 mm Width', async () => {
    const { doc } = setupMockDom();
    const index = createModelPropertyIndex();
    const records = [
      extractElementIdentityAndDimensions(
        {
          _category: { value: 'IFCCABLECARRIERSEGMENT' },
          Name: { value: 'Escalera:200x100:1' },
          IsDefinedBy: [{ Name: { value: 'Dimensions' }, HasProperties: [{ Name: { value: 'Width' }, NominalValue: { value: 0.2 } }] }],
        },
        { modelId: 'm1', modelName: 'Tray.ifc', localId: 10, storey: 'L1' },
      ),
      extractElementIdentityAndDimensions(
        {
          _category: { value: 'IFCCABLECARRIERSEGMENT' },
          Name: { value: 'Escalera:300x100:2' },
          IsDefinedBy: [{ Name: { value: 'Dimensions' }, HasProperties: [{ Name: { value: 'Width' }, NominalValue: { value: 0.3 } }] }],
        },
        { modelId: 'm1', modelName: 'Tray.ifc', localId: 11, storey: 'L1' },
      ),
      extractElementIdentityAndDimensions(
        {
          _category: { value: 'IFCCABLECARRIERSEGMENT' },
          Name: { value: 'Perforada:200x100:3' },
          IsDefinedBy: [{ Name: { value: 'Dimensions' }, HasProperties: [{ Name: { value: 'Width' }, NominalValue: { value: 0.2 } }] }],
        },
        { modelId: 'm1', modelName: 'Tray.ifc', localId: 12, storey: 'L1' },
      ),
    ];
    index.ingestSyntheticRecords('m1', 'Tray.ifc', records);

    let lastSelectedKeys = [];
    const ws = createNavisworksWorkspace({
      host: doc.body,
      inspector: index,
      onSelectKeys: (keys) => {
        lastSelectedKeys = keys;
      },
      getSelectedKeys: () => lastSelectedKeys,
    });

    ws.openTree();
    assert.equal(ws.isTreeOpen(), true);
    const treeEl = doc.getElementById('nw-selection-tree-panel');
    assert.ok(treeEl, 'Selection Tree mounted');
    assert.ok(treeEl.style.cssText.includes('right:0'), 'Docked on right edge opposite left Properties sidebar');

    // Select item #10 first, then open Find Items pre-filled from selection and click Find All
    lastSelectedKeys = ['m1:10'];
    ws.openFind({ prefillFromSelection: true });
    assert.equal(ws.isFindOpen(), true);

    const btnFindAll = doc.getElementById('nw-btn-find-all');
    assert.ok(btnFindAll);
    btnFindAll.click();

    assert.deepEqual(lastSelectedKeys, ['m1:10'], 'Only Escalera + 200 mm selected (300 mm and Perforada 200 mm excluded)');

    ws.destroy();
  });
});
