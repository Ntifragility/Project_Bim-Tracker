import { createSupabaseGatewayClient } from 'supabase-io';
import { handleGatewayRequest } from '../../../supabase/functions/tray-registry-gateway/index.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initSupabaseSync } from '../../../src/ui/supabase-sync.js';
import { resolveTrayElementDimensionsForOutput } from 'viewer-core';
import { planIndependentToDbPush, computeGlobalIdSyncPlan } from '../../../src/tagging/tag-sync.js';
import { dimensionSnapshot } from '../../../src/tagging/dimension-sync.js';

const v = JSON.parse(fs.readFileSync(new URL('../../../spec/vectors/tray/dimension-sync.json', import.meta.url)));
const sourceModelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const rec = { modelId:'m', localId:1, key:'m:1', globalId:'1fLomI4lnAzhimhd8JyB$v', ifcClass:'IfcCableCarrierFitting',
  nativeProperties: [['Width','900 mm'],[v.source,76]].map(([propertyName,raw]) => ({
    propertyName, origin:'instance', psetName:'Dimensions', values:[{raw}], ifcValueType:'IFCLENGTHMEASURE',
  })) };
const mapping = {length:{mode:'property', psetName:'Dimensions', propertyName:v.source, fallbackUnit:v.unit}};
const dimensions = dimensionSnapshot(rec, mapping);
const remote = {sourceModelId, ifcGlobalId:rec.globalId, dimensions, updatedAt:'2026-12-27T10:00:00.000Z'};

test('dimension edits participate in preview, existing version checks and fill-empty', () => {
  assert.equal(dimensions.width.value, v.width);
  assert.equal(dimensions.length.value, v.length);
  const local = {...rec, dimensions};
  const old = {...remote, dimensions:{...dimensions, length:{...dimensions.length, sourceUnit:'cm'}}};
  const push = planIndependentToDbPush([local], [old], {sourceModelId});
  assert.equal(push.counts.needsApprovalCount, 1);
  assert.deepEqual(push.buildWriteRows({approveUnbaselined:true})[0].dimensions, dimensions);
  assert.equal(planIndependentToDbPush([local], [remote], {sourceModelId}).counts.unchangedCount, 1);
  assert.equal(computeGlobalIdSyncPlan([local], [old], {sourceModelId, conflictMode:'fill-empty'}).summary.skippedConflicts,1);
  assert.equal(computeGlobalIdSyncPlan([local], [{...remote,dimensions:null}], {sourceModelId}).dimensionUpdates.length,0);
});

test('To DB and From DB round trip on a fresh viewer without changing tag assignments', async () => {
  let rows = [];
  const client = {
    fetchByGlobalIds:async()=>rows,
    upsertByGlobalId:async({rows:batch})=>{
      rows=batch.map(r=>({...remote,...r}));
      return {rows, upsertedCount:rows.length};
    }
  };
  function viewer(mappings, api = {}) {
    const ctx={loadedModels:[{model:{modelId:'m'}, name:'tray.ifc'}], tagAssignments:new Map(),
      dimensionSourceMappings:mappings,engine:{modelIndex:{getRecords:()=>[rec],getStatus:()=>({indexing:false})}}};
    api.getEffectiveElementRecord=()=>rec;
    api.resolveTrayElementDimensions=()=>resolveTrayElementDimensionsForOutput(rec,mappings.get(rec.key));
    api.applySyncedElementProperties=()=>({appliedCount:0});
    const sync=initSupabaseSync(ctx,api,
      {createClientImpl:()=>client});
    sync.selectSourceModel(sourceModelId,{modelId:'m'});
    return sync;
  }
  const first=viewer(new Map([[rec.key,mapping]]));
  const result=await first.pushToRegistry({confirmPush:async()=>({approved:true})});
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(rows[0].dimensions,dimensions);
  const restored=new Map();
  const api = {};
  const second=viewer(restored, api);
  const pull=await second.synchronize();
  assert.ok(pull.ok, JSON.stringify(pull));
  assert.equal(api.getRegistryDimension(rec, 'length').value,0.076);
  assert.equal(restored.get(rec.key).length.fallbackUnit,'mm');
  assert.equal(resolveTrayElementDimensionsForOutput(rec,restored.get(rec.key)).longitudM,0.076);
  rows[0].dimensions = {...dimensions, length:{...dimensions.length,value:4}};
  const mismatch = await second.synchronize();
  assert.match(mismatch.summaryText, /different from DB/);
  assert.equal(api.getRegistryDimension(rec,'length').value,4);
  assert.equal(api.resolveTrayElementDimensions(rec).longitudM,0.076);
});

test('session gateway verifies dimension receipts, readback and write permission', async () => {
  let canWrite = true, incomplete = false, saved;
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/auth/v1/user')) return Response.json({id:'u1'});
    if (url.includes('/tray_local_access')) return Response.json([{id:'c1',project_code:'P',can_read:true,can_write:canWrite}]);
    if (url.includes('/tray_source_models')) return Response.json([{id:sourceModelId}]);
    if (url.includes('/rpc/tray_registry_apply_batch_v2')) {
      const [row] = JSON.parse(init.body).p_rows;
      assert.deepEqual(row.dimensions, dimensions);
      saved = {...row, id:'1', source_model_id:sourceModelId,updated_at:remote.updatedAt};
      if (incomplete) delete saved.dimensions;
      return Response.json([saved]);
    }
    assert.match(url,/select=.*dimensions/);
    return Response.json([saved],{headers:{'Content-Range':'0-0/1'}});
  };
  const client = createSupabaseGatewayClient({centralUrl:'https://example.supabase.co',publishableKey:'anon'}, {
    connectionId:'c1', getAccessToken:async()=> 'jwt',
    fetchImpl:(url,init)=>handleGatewayRequest(new Request(url,init),{
      fetchImpl,envOverride:{SUPABASE_URL:'https://example.supabase.co',SUPABASE_ANON_KEY:'anon'},
    }),
  });
  const push=()=>client.upsertByGlobalId({sourceModelId,rows:[{ifcGlobalId:rec.globalId,insertOnly:true,dimensions}]});
  await push();
  const [row] = await client.fetchByGlobalIds({sourceModelId,globalIds:[rec.globalId]});
  assert.deepEqual(row.dimensions, dimensions);
  incomplete=true;
  await assert.rejects(push, e=>e.code==='UNVERIFIED_WRITE' && e.partial.unknownOutcome);
  canWrite=false;
  await assert.rejects(push, e=>e.status===403);
});
