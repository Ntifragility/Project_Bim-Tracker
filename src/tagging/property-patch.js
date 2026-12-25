export const paletteFields = {
  'Unique Tag': 'elementTag', 'System Tag': 'systemTag', PLANO: 'plano', REV: 'rev',
  SUB_TIPO: 'subTipo', 'ESC/ACC': 'escAcc', TENSION: 'tension', 'TIPO DE MATERIAL': 'tipoMaterial',
};

export function patchRecord(element, base, patch) {
  const result = {
    ...base, modelId: element.modelId, localId: Number(element.localId), source: 'pending',
  };
  for (const key of ['type','globalId','name','modelName']) result[key] ||= element[key] || '';
  for (const key of Object.values(paletteFields)) {
    if (patch[key] === undefined || patch[key] === '<Varies>') continue;
    result[key] = String(patch[key] ?? '').trim();
  }
  if (patch.elementTag !== undefined && patch.elementTag !== '<Varies>') {
    const tag = result.elementTag === '-' ? '' : result.elementTag;
    result.elementTag = result.componentId = tag;
    result.sequenceNumber = tag ? tag.match(/(\d+)$/)?.[1] || base?.sequenceNumber || '01' : '';
    result.delete = false;
    if (!tag) result.elementKind = result.typeCode = '';
  }
  // A previously removed tag must stay absent, even on legacy deletion records.
  if (result.delete && patch.systemTag !== undefined) {
    result.elementTag = result.componentId = result.sequenceNumber = '';
    result.delete = false;
  }
  return result;
}

export function retainedProperties(record) {
  const fields = {};
  for (const key of ['plano','rev','subTipo','escAcc','tension','tipoMaterial']) {
    if (record?.[key] !== undefined) fields[key] = record[key];
  }
  return fields;
}
