// Run against a local tray dev server with playwright-core and Chrome installed.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright-core');
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const origin = 'http://127.0.0.1:' + (Number(process.env.TRAY_PORT) || 5178);
const browser = await chromium.launch({
  timeout: 10000,
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-swiftshader'],
});
try {
  const p = await browser.newPage({ viewport: { width: 1450, height: 950 } });
  p.setDefaultTimeout(12000);
  const expected = JSON.parse(readFileSync('spec/vectors/tray/round-3.json', 'utf8'));
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (msg) => {
    if (msg.text().includes('[Unified IFC Export] Error')) errors.push(msg.text());
  });
  await p.goto(origin, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await p.waitForFunction(() => window.__TRAY_API__?.loadModel);
  const fixture = readFileSync('public/fixtures/survey-box.ifc', 'utf8')
    .replaceAll('IFCBUILDINGELEMENTPROXY', 'IFCCABLECARRIERSEGMENT')
    .replaceAll('#48', '#100')
    .replaceAll('#53', '#101')
    .replaceAll('#46,$,$);', '#46,$,.CABLELADDERSEGMENT.);')
    .replace(
      '#60=IFCRELCONTAINED',
      "#102=IFCCABLECARRIERSEGMENT('5YvctVUKr0kugbFTf53O9L',$,'Tray C',$,$,#52,#46,$,.CABLELADDERSEGMENT.);\n#60=IFCRELCONTAINED",
    )
    .replace('(#100,#101)', '(#100,#101,#102)');
  console.log(
    await p.evaluate(async (source) => {
      const a = (window.a = window.__TRAY_API__),
        c = (window.c = a.ctx);
      for (const file of ['A.ifc', 'B.ifc']) await a.loadModel(new TextEncoder().encode(source), file, '2 KB');
      window.ids = c.loadedModels.map((x) => x.model.modelId);
      window.keys = () =>
        Object.entries(a.getSelectedModelIdMap()).flatMap(([m, s]) => [...s].map((n) => m + ':' + n));
      return ids;
    }, fixture),
  );
  // Exercise the very first Escape before any previous clear can hide legacy panels.
  for (let i = 0; i < expected.escape.attempts; i++) {
    const afterEsc = await p.evaluate(async () => {
      const pending = a.applySelectionMap({ [ids[0]]: new Set([100, 101, 102]) });
      if (!c.selectionPending) throw Error('Selection never became pending');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await pending;
      return keys();
    });
    assert.deepEqual(afterEsc, expected.escape.expectedKeys);
    await p.waitForFunction(() => a.selectionConfirmed() && !keys().length && !c.selectedIfcElement);
  }
  // A real keyboard event while an asynchronous raycast is suspended.
  await p.evaluate(() => {
    window.delayedPick = a.pickViewport(
      () =>
        new Promise((resolve) => {
          window.finishPick = resolve;
        }),
      false,
    );
  });
  await p.waitForFunction(() => typeof finishPick === 'function');
  await p.keyboard.press('Escape');
  await p.evaluate(async () => {
    finishPick({ fragments: { modelId: ids[0] }, localId: 100 });
    await delayedPick;
  });
  await p.waitForFunction(() => a.selectionConfirmed() && !keys().length && !c.selectedIfcElement);
  console.log('First Escape and delayed viewport cancellation passed');
  assert.deepEqual(
    await p.evaluate(async () => {
      const [A, B] = ids;
      await Promise.all([a.selectElementFromUi(A, 100), a.selectElementFromUi(B, 100)]);
      return keys();
    }),
    ['B.ifc:100'],
  );
  await p.waitForFunction(
    () => c.selectedIfcElement?.modelId === ids[1] && c._lastRevitPaletteArgs?.modelId === ids[1],
  );
  const field = (n) => p.locator('#dock-properties-pane input[data-param-name="' + n + '"]');
  async function edit(name, value) {
    await field(name).fill(value);
    await field(name).press('Enter');
  }
  await edit('REV', 'REV-B');
  const revs = await p.evaluate(() => ids.map((m) => a.getEffectiveElementRecord(m, 100)?.rev || ''));
  console.log('rev', revs);
  assert.deepEqual(revs, ['', 'REV-B']);
  // Start a replacement while the old palette is still interactive.
  await p.evaluate(async () => {
    const field = document.querySelector('#dock-properties-pane input[data-param-name="REV"]');
    field.value = 'BLOCKED';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    const pending = a.selectElementFromUi(ids[0], 100);
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await pending;
    if (ids.some((m) => a.getEffectiveElementRecord(m, 100)?.rev === 'BLOCKED'))
      throw Error('edit during pending selection');
  });
  console.log(
    'S4',
    await p.evaluate(async () => {
      for (let i = 0; i < 100; i++) {
        const r = a.applySelectionMap({ [ids[0]]: new Set([100, 101, 102]), [ids[1]]: new Set([100, 101]) });
        await new Promise((res) => setTimeout(res, 0));
        await Promise.all([r, a.applySelectionMap({})]);
        if (keys().length || !a.selectionConfirmed()) throw new Error('ghost at ' + i);
      }
      return '100 clear cycles passed';
    }),
  );
  await p.evaluate(() => a.applySelectionMap({ [ids[0]]: new Set([100]), [ids[1]]: new Set([100]) }));
  await p.locator('#btn-multi-next').click();
  await p.waitForFunction(() => c._lastRevitPaletteArgs?.modelId === ids[0]);
  await edit('System Tag', 'ONLY-A');
  const tags = await p.evaluate(() => ids.map((m) => a.getEffectiveElementRecord(m, 100)?.systemTag || ''));
  console.log('E2', tags);
  assert.deepEqual(tags, ['ONLY-A', '']);
  await p.locator('#btn-multi-next').click();
  await p.waitForFunction(() => c._lastRevitPaletteArgs?.modelId === ids[1]);
  await p.locator('#btn-multi-combined').click();
  assert.equal(await p.locator('#multi-select-index').textContent(), 'All 2');
  console.log('E2 combined OK');
  console.log(
    'T1',
    await p.evaluate(async (redo) => {
      const el = { modelId: ids[0], localId: 100 };
      a.setElementsProperties([el], { elementTag: 'QA-100' });
      a.setElementsProperties([el], { elementTag: '' });
      a.taggingAuxBar.undoLast();
      a.taggingAuxBar.open({ clickMode: true });
      a.taggingAuxBar.onElementSelected(el, [el], { source: 'viewport' });
      const warning = document.body.innerText.includes('Already tagged · QA-100');
      a.taggingAuxBar.applyPattern({ prefix: 'QA-', start: 1, digits: 3 });
      for (const kind of ['palette', 'unassign']) {
        if (kind === 'unassign') {
          a.setElementsProperties([el], { elementTag: 'QA-100' });
          a.taggingAuxBar.unassignElements([el]);
          a.taggingAuxBar.undoLast();
        }
        if (!a.taggingAuxBar.redoLast()) throw Error('Missing redo for ' + kind);
        const before = a.taggingAuxBar.getPattern().start;
        a.taggingAuxBar.onElementSelected(el, [el], { source: 'viewport' });
        if (
          (a.getEffectiveElementRecord(el)?.elementTag ?? '') !== redo.firstClickTag ||
          a.taggingAuxBar.getPattern().start - before !== redo.sequenceDelta ||
          !document.body.innerText.includes('Tag cleared')
        )
          throw Error('First click retagged after ' + kind);
        a.taggingAuxBar.onElementSelected(el, [el], { source: 'viewport' });
        if (!a.getEffectiveElementRecord(el)?.elementTag) throw Error('Second click did not tag');
      }
      a.taggingAuxBar.close();
      if (!warning) throw Error('restored warning missing');
      return warning;
    }, expected.redo),
  );
  console.log(
    'X1',
    await p.evaluate(async () => {
      const { exportUnifiedIfc } = await import('/src/ui/unified-export.js');
      const records = new Map([
        ['A.ifc:100', { modelId: ids[0], localId: 100, plano: 'P' }],
        ['B.ifc:100', { modelId: ids[1], localId: 100, rev: '' }],
      ]);
      const empty = exportUnifiedIfc({ loadedModels: [c.loadedModels[1]], tagAssignments: new Map() });
      if (empty.exportedModels || empty.skippedCount) throw Error('Untouched model was exported');
      const result = exportUnifiedIfc({ loadedModels: c.loadedModels, tagAssignments: records });
      if (result.exportedModels !== 1 || result.skippedCount !== 1) throw Error(JSON.stringify(result));
      return result;
    }),
  );
  await p.evaluate(() => a.applySelectionMap({}));
  await p.waitForTimeout(900);
  const pos = await p.evaluate(async () => {
    const canvas = c.world.renderer.three.domElement,
      r = canvas.getBoundingClientRect();
    const model = c.loadedModels[0].model;
    const boxes = await model.getBoxes([100, 101]);
    return boxes.map((box) => {
      const center = box.max.clone().add(box.min).multiplyScalar(0.5).project(c.world.camera.three);
      const x = r.left + ((center.x + 1) * r.width) / 2,
        y = r.top + ((1 - center.y) * r.height) / 2;
      return { x, y, cover: document.elementFromPoint(x, y)?.tagName };
    });
  });
  console.log('pos', pos);
  for (const { x, y } of pos) await p.mouse.click(x, y);
  await p.waitForTimeout(800);
  const clicked = await p.evaluate(() => keys());
  assert.equal(clicked.length, 1);
  assert.match(clicked[0], /:10[12]$/);
  await p.keyboard.down('Control');
  await p.mouse.click(pos[0].x, pos[0].y);
  await p.keyboard.up('Control');
  await p.waitForFunction(() => keys().length === 2 && a.selectionConfirmed());
  // Start with a valid Family preview, then change selection while Sync is clickable.
  await p.evaluate(() => a.selectElementFromUi(ids[0], 100));
  await p.waitForFunction(
    () => !c.engine.modelIndex.getStatus().indexing && c.selectedIfcElement?.localId === 100,
  );
  // Exercise the actual tray Model ribbon and confirm navigation preserves selection.
  const finder = p.locator('#tray-tag-finder-panel');
  const command = id => p.locator(`[data-command-id="tray.${id}"]:visible`).first();
  const mode = p.locator('#nw-tree-mode-select');
  await p.locator('#rc-tab-model').click();
  const beforeSearch = await p.evaluate(() => keys());
  await command('selection-tree').click();
  await mode.selectOption('custom');
  const customSearch = p.getByPlaceholder('Search within matches…');
  await customSearch.fill('Tray');
  await command('sets').click();
  const setSearch = p.getByPlaceholder('Filter saved sets by name…');
  assert.equal(await setSearch.inputValue(), '');
  await setSearch.fill('QA set');
  assert.equal(await mode.inputValue(), 'sets');
  await command('selection-tree').click();
  assert.equal(await mode.inputValue(), 'custom');
  assert.equal(await customSearch.inputValue(), 'Tray');
  await command('model-find-tags').click();
  await finder.waitFor();
  assert.equal(await mode.isVisible(), false);
  assert.ok(await finder.locator('input[type=text]').first().evaluate(el => el === document.activeElement));
  await command('find-items').click();
  await p.locator('#nw-find-items-dialog').waitFor();
  await command('find-items').click();
  await command('select-same').click();
  assert.ok(await p.evaluate(() => a.navisworks.isPopupOpen()));
  await p.keyboard.press('Escape');
  await command('sets').click();
  assert.equal(await finder.isVisible(), false);
  assert.equal(await setSearch.inputValue(), 'QA set');
  await p.keyboard.press('Control+f');
  await finder.waitFor();
  assert.deepEqual(await p.evaluate(() => keys()), beforeSearch);
  const search = finder.locator('input[type=text]').first();
  await p.evaluate(() => a.setElementsProperties([{modelId:ids[1], localId:101}], {plano:'QA-DRAWING'}));
  await search.fill('QA-DRAWING');
  const match = finder.locator('[data-tag-row="search"]');
  await match.first().waitFor();
  assert.equal(await match.count(), 1);
  assert.equal(await match.getAttribute('data-model-id'), await p.evaluate(() => ids[1]));
  assert.equal(await match.getAttribute('data-local-id'), '101');
  await p.evaluate(() => a.setElementsProperties([{modelId:ids[1], localId:101}], {plano:''}));
  await match.waitFor({state:'detached'});
  await search.fill('');
  console.log('Select & Search ribbon, live results and shortcuts passed');
  await finder.getByRole('button', { name: 'Family', exact: true }).click();
  await finder.getByPlaceholder('New SUB_TIPO').fill('STALE-FAMILY');
  await finder.getByRole('button', { name: /Select matches/ }).click();
  const sync = finder.getByRole('button', { name: /Sync SUB_TIPO/ });
  await p.waitForFunction(() =>
    Array.from(document.querySelectorAll('#tray-tag-finder-panel button')).some(
      (b) => b.textContent.startsWith('Sync SUB_TIPO') && !b.disabled,
    ),
  );
  const changes = await sync.evaluate(async (button) => {
    const pending = a.applySelectionMap({});
    if (!c.selectionPending || button.disabled) throw Error('Stale Sync test precondition failed');
    button.click();
    await pending;
    return [...c.tagAssignments.values()].filter((r) => r.subTipo === 'STALE-FAMILY').length;
  });
  assert.equal(changes, expected.family.pendingChanges);
  await p.evaluate(() => a.tagFinder.close());
  console.log('Pending Family Sync blocked');

  // Reopen the exact same IFC bytes/name on the same origin, with a new JS context.
  const cohort = Array.from({ length: expected.session.original }, (_, i) => 200 + i);
  const sessionFixture = fixture
    .replace(
      '#60=IFCRELCONTAINED',
      cohort
        .map(
          (id) =>
            '#' +
            id +
            "=IFCCABLECARRIERSEGMENT('0YvctVUKr0kugbFTf53" +
            id +
            "',$,'Tray " +
            id +
            "',$,$,#47,#46,$,.CABLELADDERSEGMENT.);",
        )
        .join('\n') + '\n#60=IFCRELCONTAINED',
    )
    .replace('(#100,#101,#102)', '(#100,#101,#102,' + cohort.map((id) => '#' + id).join(',') + ')');
  async function loadSessionModel() {
    await p.evaluate(async (source) => {
      const api = window.__TRAY_API__;
      await api.loadModel(new TextEncoder().encode(source), 'Session.ifc', '20 KB');
      if (!api.ctx.loadedModels.some((m) => m.name === 'Session.ifc')) throw Error('Failed to load session model');
    }, sessionFixture);
  }
  await loadSessionModel();
  await p.evaluate(async (ids) => {
    const rows = ids.map((localId) => ({ localId, modelId: 'Session.ifc' }));
    a.setElementsProperties(rows, { plano: 'A', rev: 'R1' });
    a.setElementsProperties(rows.slice(0, 10), { plano: 'B' });
    a.setElementsProperties(rows.slice(10, 15), { plano: '' });
    await a.sessionAutosave.flushSaveNow();
  }, cohort);
  await p.reload();
  await p.waitForFunction(() => window.__TRAY_API__?.loadModel);
  await loadSessionModel();
  const restored = await p.evaluate(
    (ids) =>
      ids.map((localId) => {
        const r = window.__TRAY_API__.getEffectiveElementRecord('Session.ifc', localId);
        if (r?.rev !== 'R1') throw Error('Missing recovered tray ' + localId);
        return r.plano;
      }),
    cohort,
  );
  const { planoA, planoB, unassigned } = expected.session;
  assert.deepEqual(restored, [
    ...Array(planoB).fill('B'),
    ...Array(unassigned).fill(''),
    ...Array(planoA).fill('A'),
  ]);
  console.log('IndexedDB reload restored 100 exact PLANO assignments');
  await p.evaluate(() => {
    const api = window.__TRAY_API__;
    const [first, second] = [200, 201].map(localId => ({ modelId: 'Session.ifc', localId }));
    if (!api.setElementsProperties([first], { elementTag: 'TEST-01' })) throw Error('First tag rejected');
    if (api.setElementsProperties([second], { elementTag: ' test-01 ' })) throw Error('Duplicate accepted');
    if (api.getEffectiveElementRecord(second.modelId, second.localId).elementTag) throw Error('Partial edit');
  });
  await p.locator('#tag-validation-issues button').first().waitFor();
  await p.locator('#tag-validation-issues button').first().click();
  await p.waitForFunction(() => window.__TRAY_API__.getSelectedModelIdMap()['Session.ifc']?.has(200));
  assert.deepEqual(errors, []);
  console.log('Viewport replacement and Ctrl+click passed');
} finally {
  await browser.close();
}
