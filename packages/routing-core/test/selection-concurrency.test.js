import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSelection } from '../../../src/ui/selection.js';
const v = JSON.parse(
  readFileSync(new URL('../../../spec/vectors/tray/selection-concurrency.json', import.meta.url)),
);
const noop = () => {};
const wait = () => new Promise((resolve) => setImmediate(resolve));
function setup() {
  const events = {},
    edits = [],
    select = {};
  const ctx = {
    loadedModels: v.models.map((modelId) => ({
      visible: true,
      model: { modelId, getItemsData: async () => [{}] },
    })),
    traySelection: new Map(),
    batchPreviewAssignments: [],
    currentSelectionMap: {},
    components: { get: () => ({ list: { clear: noop }, addFromModelIdMap: noop, get: noop }) },
    routingController: { setSelectedElement: noop },
    highlighter: {
      selection: { select },
      events: {
        select: { onHighlight: { add: (f) => (events.pick = f) }, onClear: { add: (f) => (events.clear = f) } },
      },
      async clear() {
        for (const key of Object.keys(select)) delete select[key];
        events.clear();
        await wait();
      },
      // Like the real engine, clear first, then merge into the live style map.
      async highlightByID(_, map) {
        await this.clear();
        Object.assign(select, map);
        events.pick(select);
        await wait();
      },
    },
  };
  const api = {
    reconcileSelectionOrder: noop,
    clearBatchPreview: noop,
    clearElementProperties: noop,
    updateTagAssignmentUi: noop,
    refreshLoadedModelsList: noop,
    displayElementProperties: noop,
    displayCombinedProperties: noop,
    onElementSelectedForTagging: (r) => edits.push(r.modelId),
  };
  initSelection(ctx, {}, api).wireSelectionEvents();
  return { ctx, api, select, edits };
}
const map = (modelId, ids = [v.sharedId]) => ({ [modelId]: new Set(ids) });
test('S3 only latest request publishes across models with same local ID', async () => {
  const { api, select, edits } = setup();
  const first = api.selectElementFromUi('A', 100);
  await Promise.resolve();
  await Promise.resolve();
  const second = api.selectElementFromUi('B', 100);
  await Promise.all([first, second]);
  await wait();
  assert.deepEqual(select, map('B'));
  assert.deepEqual(api.getSelectedModelIdMap(), map('B'));
  assert.deepEqual(edits, ['B']);
});
test('S4 clear wins even when an earlier highlighter is suspended', async () => {
  const { api, select } = setup();
  for (let i = 0; i < v.clearCycles; i++) {
    const pick = api.applySelectionMap(map('A', v.group));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.all([pick, api.applySelectionMap({})]);
    assert.deepEqual(select, {});
    assert.deepEqual(api.getSelectedModelIdMap(), {});
  }
});
test('additive intent preserves previous requests and edits require confirmed targets', async () => {
  const { ctx, api, select } = setup();
  const first = api.selectElementFromUi('A', 100);
  const second = api.selectElementFromUi('B', 100, { additive: true });
  assert.equal(ctx.selectionPending, true);
  await Promise.all([first, second]);
  assert.deepEqual(select, { ...map('A'), ...map('B') });
  assert.equal(ctx.selectionPending, false);
  assert.ok(api.selectionConfirmed());
  select.A.add(888);
  assert.ok(!api.selectionConfirmed());
});

test('a delayed viewport hit cannot override a newer clear or trigger tagging', async () => {
  const { api, edits, select } = setup();
  const hit = Promise.withResolvers();
  const pending = api.pickViewport(() => hit.promise, false);
  await wait();
  const clear = api.applySelectionMap({});
  hit.resolve({ fragments: { modelId: 'A' }, localId: 100 });
  assert.deepEqual(await Promise.all([pending, clear]), [false, true]);
  assert.deepEqual(select, {});
  assert.deepEqual(edits, []);
});
