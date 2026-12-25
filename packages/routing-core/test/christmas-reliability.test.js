import {initSystemManager} from '../../../src/ui/system-manager.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initSelection} from '../../../src/ui/selection.js';
import {filterTaggedItems,groupItemsByField} from '../../../src/tagging/tag-search.js';
import {addTraySystemAssignmentsToIfc as write, extractTraySystemAssignmentsFromIfc as read} from '../../../src/ifc/ifc-tag-exporter.js';
const v = JSON.parse(readFileSync(new URL('../../../spec/vectors/tray/christmas-reliability.json',import.meta.url)));
const noop = () => {};
function harness() {
  const gate = Promise.withResolvers();
  const model = {modelId:'M', getItemsData: async ([id]) => {
    if (id === 1) await gate.promise;
    return [{Name:{value:'Tray '+id}}];
  }};
  const events = {};
  const ctx = {
    loadedModels:[{model,visible:true}], traySelection:new Map(), batchPreviewAssignments:[],
    highlighter:{events:{select:{onHighlight:{add:f=>events.pick=f},onClear:{add:f=>events.clear=f}}}},
    routingController:{setSelectedElement:noop}, components:{get:()=>({list:{clear:noop},addFromModelIdMap:noop,get:noop})},
  };
  const api = {clearBatchPreview:noop,reconcileSelectionOrder:noop,updateTagAssignmentUi:noop,
    displayElementProperties:noop,displayCombinedProperties:noop,clearElementProperties:noop,refreshLoadedModelsList:noop};
  initSelection(ctx,{},api).wireSelectionEvents();
  return {ctx,api,events,gate};
}
for (const clear of [false,true]) test(clear?'clear invalidates pending group':'new pick wins over slow identity',async()=>{
  const {events,gate,ctx,api}=harness();
  const slow=events.pick({M:new Set(clear?v.picks:[1])});
  if(clear) events.clear(); else await events.pick({M:new Set([2])});
  gate.resolve();
  await slow;
  assert.deepEqual(api.getSelectedModelIdMap(),clear?{}:{M:new Set([2])});
  assert.equal(ctx.selectedIfcElement?.localId,clear?undefined:v.latest);
});
test('tag removal retains PLANO membership in both searches',()=>{
  const rows=v.trays.map(r=>({...r,delete:true,elementTag:'',plano:v.plano}));
  assert.equal(filterTaggedItems(rows,{planoFilter:v.plano}).length,3);
  assert.equal(groupItemsByField(rows,'plano')[0].items.length,3);
});
test('property patch preserves each unique tag including absence and explicit blanks',async()=>{
  const {patchRecord}=await import('../../../src/tagging/property-patch.js');
  const edits=v.trays.map(r=>patchRecord(r,{...r,plano:'P2',escAcc:''},{systemTag:''}));
  assert.deepEqual(edits.map(r=>r.elementTag),v.expectedUnique);
  assert.ok(edits.every(r=>r.plano==='P2' && r.escAcc==='' && r.systemTag===''));
});
test('outside release recovers picking without overriding active tools',async()=>{
  const {bindPickingPolicy}=await import('../../../src/ui/picking-policy.js');
  const win=new EventTarget(), panel=new EventTarget(), config={}, ruler={active:false};
  const policy=bindPickingPolicy(win,{engine:{ruler},highlighter:{config}});
  policy.guard(panel);
  panel.dispatchEvent(new Event('pointerdown'));
  assert.equal(config.selectEnabled,false);
  win.dispatchEvent(new Event('pointerup'));
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(config.selectEnabled,true);
  panel.dispatchEvent(new Event('pointerdown'));
  ruler.active=true;
  win.dispatchEvent(new Event('blur'));
  assert.equal(config.selectEnabled,false);
  policy.dispose();
});
const fixture=new TextEncoder().encode(["ISO-10303-21;","HEADER;","ENDSEC;","DATA;","#1=IFCCABLECARRIERSEGMENT('g',$,'Tray',$,$,$,$,$,.CABLELADDERSEGMENT.);","ENDSEC;","END-ISO-10303-21;"].join('\n'));
const tagged={localId:1,systemTag:'S',elementTag:'A',componentId:'A',sequenceNumber:'01'};
test('IFC clears system separately and adds classification during tag removal',()=>{
  const saved=write(fixture,[tagged]).bytes;
  const modified=write(saved,[{...tagged,systemTag:''}]).bytes;
  assert.equal(read(modified).get(1).systemTag,'');
  assert.equal(read(modified).get(1).elementTag,'A');
  const cleared=write(saved,[{localId:1,delete:true,plano:'P2',subTipo:'Ladder'}]).bytes;
  assert.equal(read(cleared).get(1).plano,'P2');
  assert.equal(read(cleared).get(1).subTipo,'Ladder');
});

test('a click survives an unfinished tag-color refresh',async()=>{
  const {initAppearance}=await import('../../../src/ui/appearance.js');
  const {ctx,api,events}=harness();
  const gate=Promise.withResolvers();
  const started=Promise.withResolvers();
  ctx.isTaggedHighlightActive=true;
  ctx.highlighter.clear=()=>{started.resolve();return gate.promise;};
  initAppearance(ctx,{},api);
  const coloring=api.refreshTaggedTrayHighlights();
  await started.promise;
  await events.pick({M:new Set([2])});
  gate.resolve();
  await coloring;
  assert.equal(ctx.selectedIfcElement.localId,2);
});
test('index publication batches writes, undo and final removal',async()=>{
  const {AssignmentMap}=await import('../../../src/ui/context.js');
  const store=new AssignmentMap(), sizes=[];
  store.onChange=()=>sizes.push(store.size);
  for(let id=1;id<=100;id++)store.set(id,{localId:id,plano:'A'});
  await Promise.resolve();
  for(let id=1;id<=10;id++)store.set(id,{localId:id,plano:'B'});
  await Promise.resolve();
  store.clear();
  await Promise.resolve();
  assert.deepEqual(sizes,[100,100,0]);
});
test('PLANO counts survive session restore and IFC export after independent edits',async()=>{
  const {patchRecord}=await import('../../../src/tagging/property-patch.js');
  const {serializeTagSession,reconcileRestoredTags}=await import('../../../src/tagging/session-cache.js');
  const rows=Array.from({length:100},(_,i)=>({...tagged,localId:i+1,modelId:'M',plano:'A',
    elementTag:'T'+i,componentId:'T'+i,sequenceNumber:String(i+1)}));
  const bytes=new TextEncoder().encode(['ISO-10303-21;','HEADER;','ENDSEC;','DATA;',
    ...rows.map(r=>"#"+r.localId+"=IFCCABLECARRIERSEGMENT('g"+r.localId+"',$,'Tray',$,$,$,$,$,.CABLELADDERSEGMENT.);"),
    'ENDSEC;','END-ISO-10303-21;'].join('\n'));
  const initial=write(bytes,rows);
  const edits=rows.map((r,i)=>patchRecord(r,r,i<20?{elementTag:''}:i<50?{systemTag:''}:{}));
  assert.equal(filterTaggedItems(edits,{planoFilter:'A'}).length,100);
  for(let i=0;i<15;i++)edits[i]=patchRecord(edits[i],edits[i],{plano:i<10?'B':''});
  const session=serializeTagSession({tagAssignments:new Map(edits.map(r=>[r.localId,r]))});
  const restored=reconcileRestoredTags(session.tags,{modelId:'NEW'});
  const result=read(write(initial.bytes,restored).bytes);
  for(const records of [restored,[...result.values()]]) {
    assert.equal(filterTaggedItems(records,{planoFilter:'A'}).length,85);
    assert.equal(filterTaggedItems(records,{planoFilter:'B'}).length,10);
    assert.equal(records.filter(r=>!r.plano).length,5);
  }
  assert.equal(result.get(1).systemTag,'S');
  assert.equal(result.get(1).elementTag,'');
  assert.equal(result.get(21).elementTag,'T20');
  assert.equal(result.get(21).systemTag,'');
});

test('system lookup skips revision-only records and respects pending overrides', () => {
  const ctx = {
    tagAssignments: new Map([['m:1', {rev: 'R1'}]]),
    loadedModels: [{model: {modelId: 'm'}, existingProjectTags: new Map([
      [1, {systemTag: 'QA'}], [2, {rev: 'R2'}], [3, {systemTag: 'qa'}],
    ])}],
  };
  const manager = initSystemManager(ctx, {}, {});
  assert.deepEqual(manager.findSystemMembers('QA').map(item => item.localId), [3]);
});

test('untagged IFC tray exports with independent annotations', () => {
  const row = read(write(fixture, [{localId:1, elementTag:'', plano:'P3', subTipo:'900'}]).bytes).get(1);
  assert.equal(row.plano, 'P3');
  assert.equal(row.subTipo, '900');
  assert.ok(!row.elementTag);
});
