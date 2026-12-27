export const paletteFields = {
  // Canonical CCP_TRAY_SYSTEM property names
  CCP_Tag_Unico: 'elementTag',
  SystemTag: 'systemTag',
  Plano: 'plano',
  Rev: 'rev',
  SubTipo: 'subTipo',
  EscAcc: 'escAcc',
  Tension: 'tension',
  TipoMaterial: 'tipoMaterial',
  // Legacy input aliases (normalized to the same record fields)
  'Unique Tag': 'elementTag',
  'UNIQUE TAG': 'elementTag',
  ElementTag: 'elementTag',
  'System Tag': 'systemTag',
  'SYSTEM TAG': 'systemTag',
  PLANO: 'plano',
  REV: 'rev',
  Revision: 'rev',
  SUB_TIPO: 'subTipo',
  'ESC/ACC': 'escAcc',
  ESC_ACC: 'escAcc',
  TENSION: 'tension',
  'TIPO DE MATERIAL': 'tipoMaterial',
  TIPO_MATERIAL: 'tipoMaterial',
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
    result.elementTag = tag;
    // Keep ComponentId independent from CCP_Tag_Unico (never revive cleared tag from ComponentId)
    result.sequenceNumber = tag ? tag.match(/(\d+)$/)?.[1] || base?.sequenceNumber || '01' : '';
    result.delete = false;
    if (!tag) result.elementKind = result.typeCode = '';
  }
  // A previously removed tag must stay absent, even on legacy deletion records.
  if (result.delete && patch.systemTag !== undefined) {
    result.elementTag = result.sequenceNumber = '';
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
