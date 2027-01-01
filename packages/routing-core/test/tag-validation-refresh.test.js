import test from 'node:test';
import assert from 'node:assert/strict';
import { initSystemManager } from '../../../src/ui/system-manager.js';
import { initTaggingPanel } from '../../../src/ui/tagging-panel.js';
import { initTaggingAuxBar } from '../../../src/ui/tagging-aux-bar.js';

function node() {
  const classes = new Set();
  return {
    style: {}, dataset: {}, children: [], value: '',
    classList: { toggle() {}, add: name => classes.add(name), contains: name => classes.has(name) },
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
  ctx.selectedExcelIdColumn = 'SystemTag';
  ctx.excelData = ['OTHER',' other ','  '].map(SystemTag => ({SystemTag}));
  const exportCheck = panel.runTagValidation({open:false});
  assert.equal(exportCheck.valid, true);
  assert.equal(badge(), 'Warnings');
  assert.ok(dom.tagValidationIssues.children.every(item => item.className === 'validation-warning'));
  ctx.selectedExcelIdColumn = '';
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

function walkNodes(root, out = []) {
  if (!root) return out;
  out.push(root);
  for (const child of root.children || []) walkNodes(child, out);
  return out;
}

test('automatic clicks and Tag Sel protect nonblank tags even with a sequence gap', async t => {
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  t.after(() => { globalThis.document = oldDocument; globalThis.window = oldWindow; });
  globalThis.document = { createElement: node, getElementById: () => null, body: node(), addEventListener() {} };
  globalThis.window = node();
  const a = { modelId:'M', localId:1, elementTag:' AT8.01.03 ' };
  const b = { modelId:'M', localId:2, elementTag:'  ', systemTag:'KEEP-SYSTEM', componentId:'OLD' };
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
  const button = walkNodes(host).find(el => el.textContent?.startsWith('Tag selection'));
  bar.onElementSelected(a);
  assert.equal(status.textContent, 'Already tagged · AT8.01.03');
  assert.equal(bar.getPattern().start, 1);
  assert.equal(ctx.tagAssignments.size, 0);
  await button.click();
  assert.match(status.textContent, /^Already tagged · 1 skipped · 1 newly tagged/);
  assert.equal(api.getEffectiveElementRecord('M',2).elementTag, 'AT8.01.01');
  assert.equal(ctx.tagAssignments.size, 1);
  assert.equal(api.getEffectiveElementRecord('M',2).systemTag, 'KEEP-SYSTEM');
  await button.click();
  assert.equal(status.textContent, 'Already tagged · 2 skipped');
  assert.equal(bar.getPattern().start, 2);
  bar.unassignElements([b]);
  assert.equal(api.getEffectiveElementRecord('M',2).elementTag, '');
  assert.equal(api.getEffectiveElementRecord('M',2).systemTag, 'KEEP-SYSTEM');
  assert.equal(bar.getPattern().start, 1, 'clearing releases the first sequence number');
  bar.onElementSelected(b);
  assert.equal(api.getEffectiveElementRecord('M',2).elementTag, 'AT8.01.01');
  assert.doesNotMatch(status.textContent, /Already tagged/);
});

test('system and unique assignments protect only their target, including mixed selections', async t => {
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  t.after(() => { globalThis.document = oldDocument; globalThis.window = oldWindow; });
  globalThis.document = { createElement: node, getElementById: () => null, body: node(), addEventListener() {} };
  globalThis.window = node();
  const rows = [
    {modelId:'M',localId:1,elementTag:'AT8.01.03',systemTag:'  ',sequenceNumber:'03'},
    {modelId:'M',localId:2,elementTag:'',systemTag:'KEEP'},
    {modelId:'M',localId:3,elementTag:'',systemTag:''},
    {modelId:'M',localId:4,elementTag:'FIXED',systemTag:'KEEP'},
  ];
  const model = {model:{modelId:'M'},existingProjectTags:new Map(rows.map(row => [row.localId,row]))};
  const ctx = {loadedModels:[model], tagAssignments:new Map(), traySelection:new Map(), selectionOrderKeys:[]};
  const dom = new Proxy({}, {get:(obj,key) => obj[key] ??= node()});
  const api = {findLoadedModelEntry:()=>model, selectionConfirmed:()=>true, renderExcelTable(){},
    getSelectedModelIdMap:()=>({M:[1,2,3,4]}), readElementIdentity:async (_,id)=>({modelId:'M',localId:id})};
  const panel = initTaggingPanel(ctx,dom,api);
  const manager = initSystemManager(ctx,dom,api);
  let notice = '';
  api.updateTagAssignmentUi = msg => { notice = msg; };
  const bar = initTaggingAuxBar(ctx,dom,api);
  const record = id => api.getEffectiveElementRecord('M',id);
  assert.equal(await panel.assignElementsToSystem('NEW',rows),true);
  assert.match(notice,/Already tagged · 2 skipped/);
  assert.equal(record(1).elementTag,'AT8.01.03');
  assert.equal(record(1).sequenceNumber,'03');
  assert.equal(record(1).systemTag,'NEW');
  assert.equal(record(3).elementTag,'');
  assert.equal(record(3).systemTag,'NEW');
  assert.equal(record(2).systemTag,'KEEP');
  assert.equal(record(4).elementTag,'FIXED');
  assert.equal(ctx.tagAssignments.size,2);
  assert.equal(await panel.assignElementsToSystem('OTHER',[rows[0]]),false);
  assert.match(notice,/Already tagged · NEW/);
  assert.equal(record(1).systemTag,'NEW');
  assert.equal(manager.getTraySystemSummaries().find(x=>x.tag==='NEW').count,2);
  bar.undoLast();
  assert.equal(record(1).systemTag,'  ');
  bar.redoLast();
  assert.equal(record(1).elementTag,'AT8.01.03');
  assert.equal(await manager.regenerateSelectedSystemSequence(),true);
  assert.equal(record(1).elementTag,'AT8.01.03');
  assert.equal(record(3).elementTag,'NEW-C001');
  assert.equal(record(3).systemTag,'NEW');
  assert.match(notice,/Already tagged · 1 skipped/);
  bar.setElementsProperties([rows[2]],{systemTag:''});
  assert.equal(record(3).elementTag,'NEW-C001');
  bar.unassignElements([rows[2]]);
  bar.open({clickMode:true});
  bar.applyPattern({prefix:'DIFFERENT.',start:1,digits:2});
  bar.onElementSelected(rows[2]);
  assert.equal(record(3).systemTag,'');
  assert.equal(record(3).elementTag,'DIFFERENT.01');
  bar.onElementSelected(rows[1]);
  assert.equal(record(2).systemTag,'KEEP');
  assert.equal(record(2).elementTag,'DIFFERENT.02');
});

test('batch preview skips populated unique tags and apply retains the latest system', async t => {
  const oldDocument = globalThis.document;
  t.after(() => { globalThis.document = oldDocument; });
  globalThis.document = {createElement:node, body:node()};
  const model = {model:{modelId:'M'},existingProjectTags:new Map([
    [1,{elementTag:'OLD',systemTag:''}], [2,{elementTag:'',systemTag:'BEFORE'}],
  ])};
  const ctx = {loadedModels:[model], tagAssignments:new Map(), traySelection:new Map(), selectionOrderKeys:[]};
  const dom = new Proxy({}, {get:(obj,key) => obj[key] ??= node()});
  const api = {
    findLoadedModelEntry:()=>model, selectionConfirmed:()=>true, renderExcelTable(){},
    getSelectedModelIdMap:()=>({M:[1,2]}), readElementIdentity:async (_,id)=>({modelId:'M',localId:id}),
    updateExcelNavigationUi(){}, countModelIdMapItems:()=>2, findSystemMembers:()=>[], renderTraySystemManager(){},
  };
  const panel = initTaggingPanel(ctx,dom,api);
  for (const [key,value] of Object.entries({batchPrefix:'PT',batchSystem:'1',batchElementKind:'tray',
    batchTrayCode:'01',batchFittingCode:'02',batchSequenceDigits:'2',batchStartSequence:'1'})) dom[key].value=value;
  panel.wireBatchControls();
  await dom.btnPreviewBatchTags.click();
  assert.equal(ctx.batchPreviewAssignments.length,1);
  assert.match(dom.batchStatus.textContent,/Already tagged/);
  model.existingProjectTags.get(2).systemTag='AFTER';
  dom.btnApplyBatchTags.click();
  assert.equal(api.getEffectiveElementRecord('M',2).systemTag,'AFTER');
  assert.equal(api.getEffectiveElementRecord('M',2).elementTag,'PT1.01.01');
  assert.equal(api.getEffectiveElementRecord('M',1).elementTag,'OLD');
  assert.equal(api.getEffectiveElementRecord('M',1).systemTag,'');
  assert.equal(ctx.tagAssignments.size,1);
});

test('sequential toolbar fills requested fields independently with one undo and no wasted numbers', async t => {
  const oldDocument = globalThis.document;
  const oldWindow = globalThis.window;
  t.after(() => { globalThis.document = oldDocument; globalThis.window = oldWindow; });
  globalThis.document = { createElement: node, getElementById: () => null, body: node(), addEventListener() {} };
  globalThis.window = node();
  const rows = [
    {localId:1,elementTag:'AT8.01.03',systemTag:'',sequenceNumber:'03'},
    {localId:2,elementTag:'',systemTag:'KEEP'},
    {localId:3,elementTag:'   ',systemTag:'  '},
    {localId:4,elementTag:'FIXED',systemTag:'KEEP'},
    {localId:5,elementTag:'',systemTag:''},
    {localId:6,elementTag:'',systemTag:''},
  ].map(el => ({...el,modelId:'M',plano:'P1'}));
  const model = {model:{modelId:'M'},existingProjectTags:new Map(rows.map(el => [el.localId,el]))};
  const ctx = {loadedModels:[model],tagAssignments:new Map()};
  const dom = new Proxy({}, {get:(obj,key) => obj[key] ??= node()});
  const api = {findLoadedModelEntry:()=>model, getSelectedModelIdMap:()=>({M:[1,2,3,4]}),
    getCurrentSelectionElements:async()=>rows.slice(0,4)};
  initTaggingPanel(ctx,dom,api);
  api.updateTagAssignmentUi = () => {};
  const bar = initTaggingAuxBar(ctx,dom,api);
  bar.open({clickMode:true});
  bar.applyPattern({prefix:'AT8.01.',start:1,digits:2});
  const host = document.body.children.find(el=>el.id==='tray-tagging-aux-bar');
  const controls = walkNodes(host);
  const system = controls.find(el=>el.id==='tray-sequential-system-tag');
  const button = controls.find(el=>el.textContent?.startsWith('Tag selection'));
  const prefix = controls.find(el=>el.placeholder==='CT01.01.');
  const status = host.children.at(-1);
  const record = id => api.getEffectiveElementRecord('M',id);
  assert.equal(system.value,'');
  system.value='  AT8  ';
  system.input();
  await button.click();
  assert.match(status.textContent,/Already tagged/);
  assert.equal(ctx.tagAssignments.size,3);
  assert.deepEqual(rows.slice(0,4).map(({localId})=>[record(localId).elementTag,record(localId).systemTag]),
    [['AT8.01.03','AT8'],['AT8.01.01','KEEP'],['AT8.01.02','AT8'],['FIXED','KEEP']]);
  assert.equal(record(1).sequenceNumber,'03');
  assert.equal(record(3).plano,'P1');
  assert.equal(bar.getPattern().start,3);
  bar.undoLast();
  assert.equal(ctx.tagAssignments.size,0);
  assert.equal(bar.getPattern().start,1);
  bar.redoLast();
  assert.equal(record(3).systemTag,'AT8');
  assert.equal(bar.getPattern().start,3);
  bar.onElementSelected(rows[3]);
  assert.match(status.textContent,/Already tagged/);
  assert.equal(bar.getPattern().start,3);
  system.value='   ';
  bar.onElementSelected(rows[4]);
  assert.equal(record(5).elementTag,'AT8.01.04');
  assert.equal(record(5).systemTag,'');
  system.value='NEW';
  bar.onElementSelected(rows[4]);
  assert.equal(record(5).systemTag,'NEW');
  assert.equal(record(5).elementTag,'AT8.01.04');
  assert.equal(bar.getPattern().start,5);
  assert.match(status.textContent,/Already tagged/);
  prefix.value='';
  prefix.input();
  system.input();
  const start = bar.getPattern().start;
  assert.equal(start,5);
  bar.onElementSelected(rows[5]);
  assert.equal(record(6).elementTag,'');
  assert.equal(record(6).systemTag,'NEW');
  assert.equal(bar.getPattern().start,start);
});
