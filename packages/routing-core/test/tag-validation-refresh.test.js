import test from 'node:test';
import assert from 'node:assert/strict';
import { initTaggingPanel } from '../../../src/ui/tagging-panel.js';
import { initTaggingAuxBar } from '../../../src/ui/tagging-aux-bar.js';

function node() {
  const classes = new Set();
  return {
    style: {}, dataset: {}, children: [], value: '',
    classList: { add: name => classes.add(name), contains: name => classes.has(name) },
    append(...items) { this.children.push(...items); },
    appendChild(item) { this.append(item); },
    prepend(...items) { this.children.unshift(...items); },
    replaceChildren(...items) { this.children = items; },
    set innerHTML(value) { if (!value) this.children = []; },
    focus() {}, select() {}, setAttribute() {}, addEventListener(name, fn) { this[name] = fn; },
  };
}

test('open validation follows clear, undo, redo and correction after rejected duplicate', t => {
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  t.after(() => { globalThis.document = oldDocument; globalThis.window = oldWindow; });
  globalThis.document = { createElement: node, getElementById: () => null, body: node(), addEventListener() {} };
  globalThis.window = node();
  const a = { modelId: 'M', localId: 1, elementTag: 'AT1.01.01' };
  const b = { ...a, localId: 2, componentId: 'original-B' };
  const model = {model: {modelId: 'M'}, existingProjectTags: new Map([[1,a],[2,b]])};
  const ctx = { loadedModels: [model], tagAssignments: new Map() };
  const dom = new Proxy({}, { get: (obj,key) => obj[key] ??= node() });
  const api = { findLoadedModelEntry: () => model, selectionConfirmed: () => true };
  const panel = initTaggingPanel(ctx, dom, api);
  api.updateTagAssignmentUi = () => {};
  const bar = initTaggingAuxBar(ctx, dom, api);
  assert.equal(api.isUniqueTagColumn('ComponentId'), false);
  assert.equal(api.isUniqueTagColumn('CCP_Tag_Unico'), true);
  assert.equal(api.findByUniqueTag('original-B'), null);
  const badge = () => dom.tagValidationBadge.textContent;
  panel.runTagValidation();
  assert.equal(badge(), 'Blocked');
  bar.unassignElements([b]);
  assert.equal(badge(), 'Ready');
  bar.undoLast();
  assert.equal(badge(), 'Blocked');
  bar.redoLast();
  assert.equal(badge(), 'Ready');
  assert.equal(bar.setElementsProperties([b], {elementTag:a.elementTag}), false);
  assert.equal(badge(), 'Edit rejected');
  bar.setElementsProperties([b], {elementTag:'AT1.01.02'});
  assert.equal(badge(), 'Ready');
  assert.equal(model.existingProjectTags.get(2).componentId, 'original-B');
  assert.equal('componentId' in api.getEffectiveElementRecord('M', 2), false);
  assert.equal(api.findByUniqueTag('AT1.01.02').localId, 2);
  assert.equal(dom.tagValidationIssues.children.length, 1);
  assert.equal(dom.tagValidationIssues.children[0].className, 'validation-success');
  bar.undoLast();
  bar.undoLast();
  assert.equal(badge(), 'Blocked');
  bar.unassignElements([b]);
  bar.open({clickMode:true});
  bar.applyPattern({prefix:'AT1.01.', start:1, digits:2});
  assert.equal(bar.setElementsUniqueTag([b], {elementTag:a.elementTag}), false);
  assert.equal(badge(), 'Edit rejected');
  bar.onElementSelected(b);
  assert.equal(api.getEffectiveElementRecord('M', 2).elementTag, 'AT1.01.02');
  assert.equal(badge(), 'Ready');
  dom.tagValidationReport.hidden = true;
  bar.undoLast();
  assert.equal(dom.tagValidationReport.hidden, true);
});

test('automatic clicks and Tag Sel protect nonblank tags even with a sequence gap', async t => {
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  t.after(() => { globalThis.document = oldDocument; globalThis.window = oldWindow; });
  globalThis.document = { createElement: node, getElementById: () => null, body: node(), addEventListener() {} };
  globalThis.window = node();
  const a = { modelId:'M', localId:1, elementTag:' AT8.01.03 ' };
  const b = { modelId:'M', localId:2, elementTag:'  ', systemTag:'AT8', componentId:'OLD' };
  const model = {model:{modelId:'M'}, existingProjectTags:new Map([[1,a],[2,b]])};
  const ctx = {loadedModels:[model], tagAssignments:new Map()};
  const dom = new Proxy({}, { get: (obj,key) => obj[key] ??= node() });
  const api = {
    findLoadedModelEntry: () => model, selectionConfirmed: () => true,
    getCurrentSelectionElements: async () => [a,b], getSelectedModelIdMap: () => ({M:[1,2]}),
  };
  initTaggingPanel(ctx, dom, api);
  api.updateTagAssignmentUi = () => {};
  const bar = initTaggingAuxBar(ctx, dom, api);
  bar.open({clickMode:true});
  bar.applyPattern({prefix:'AT8.01.', start:1, digits:2});
  const host = document.body.children.find(el => el.id === 'tray-tagging-aux-bar');
  const status = host.children.at(-1);
  const button = host.children[0].children.find(el => el.textContent?.startsWith('Tag Sel'));
  bar.onElementSelected(a);
  assert.equal(status.textContent, 'Already tagged · AT8.01.03');
  assert.equal(bar.getPattern().start, 1);
  assert.equal(ctx.tagAssignments.size, 0);
  await button.click();
  assert.match(status.textContent, /^Already tagged · 1 skipped · 1 newly tagged/);
  assert.equal(api.getEffectiveElementRecord('M',2).elementTag, 'AT8.01.01');
  assert.equal(ctx.tagAssignments.size, 1);
  await button.click();
  assert.equal(status.textContent, 'Already tagged · 2 skipped');
  assert.equal(bar.getPattern().start, 2);
  bar.unassignElements([b]);
  assert.equal(api.getEffectiveElementRecord('M',2).elementTag, '');
  assert.equal(bar.getPattern().start, 1, 'clearing releases the first sequence number');
  bar.onElementSelected(b);
  assert.equal(api.getEffectiveElementRecord('M',2).elementTag, 'AT8.01.01');
  assert.doesNotMatch(status.textContent, /Already tagged/);
});
