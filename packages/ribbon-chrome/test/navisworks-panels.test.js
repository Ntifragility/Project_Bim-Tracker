import { readFileSync } from 'node:fs';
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

const searchVector = JSON.parse(readFileSync(new URL('../../../spec/vectors/viewer/select-search.json', import.meta.url)));
it('opts into five Model commands without changing Conduit', () => {
  const calls = [];
  const handlers = Object.fromEntries(['selectionTree','findTags','findItems','selectSame','sets']
    .map(key => [key, () => calls.push(key)]));
  const group = createSharedModelTab({prefix:'tray', handlers}).groups[2];
  const buttons = group.columns.flat();
  assert.deepEqual(buttons.map(b => b.id), searchVector.order);
  assert.equal(new Set(buttons.map(b => b.keytip)).size, 5);
  buttons.forEach(b => b.run());
  assert.deepEqual(calls, Object.keys(handlers));
  assert.equal(createSharedModelTab({prefix:'conduit'}).groups[2].columns.flat().length, 3);
});

it('Sets shares one panel and restores browsing mode without selecting', () => {
  const {doc} = setupMockDom();
  const ws = createNavisworksWorkspace({host:doc.body, inspector:createModelPropertyIndex(),
    onSelectKeys:()=>assert.fail('navigation changed selection')});
  const mode = doc.getElementById('nw-tree-mode-select');
  const modes = [];
  for (const action of [()=>ws.toggleTree(),()=>ws.toggleSets(),()=>ws.openTree('properties'),()=>ws.toggleSets(),()=>ws.toggleBrowse()]) {
    action();
    assert.ok(ws.isTreeOpen());
    modes.push(mode.value);
  }
  assert.deepEqual(modes,searchVector.modes);
  ws.toggleTree();
  assert.equal(ws.isTreeOpen(),false);
  ws.destroy();
});
