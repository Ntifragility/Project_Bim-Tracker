import { applyIfcBatchOperations } from 'viewer-core';

const IFC_GUID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) return globalThis.crypto.getRandomValues(bytes);
  for (let index = 0; index < length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  return bytes;
}

export function createIfcGuid() {
  let value = 0n;
  for (const byte of randomBytes(16)) value = (value << 8n) | BigInt(byte);
  let encoded = '';
  for (let index = 0; index < 22; index += 1) {
    encoded = IFC_GUID_ALPHABET[Number(value & 63n)] + encoded;
    value >>= 6n;
  }
  return encoded;
}

function escapeStepString(value) {
  return String(value).replaceAll("'", "''");
}

function unescapeStepString(value) {
  return String(value).replaceAll("''", "'");
}

function decodeIfc(sourceBytes) {
  return typeof sourceBytes === 'string' ? sourceBytes : new TextDecoder('utf-8').decode(sourceBytes);
}

const DEFAULT_SCAN_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MB sliding window

/**
 * Streams an IFC string or Uint8Array in line-aligned UTF-8 text chunks so V8's
 * 512 MB max string length is never exceeded on 1.5 GB+ models.
 */
export function scanIfcChunks(sourceBytes, onChunkText, chunkSize = DEFAULT_SCAN_CHUNK_BYTES) {
  if (typeof sourceBytes === 'string') {
    onChunkText(sourceBytes);
    return;
  }
  const bytes = sourceBytes instanceof Uint8Array ? sourceBytes : new Uint8Array(sourceBytes);
  if (bytes.byteLength <= chunkSize) {
    onChunkText(new TextDecoder('utf-8').decode(bytes));
    return;
  }

  const decoder = new TextDecoder('utf-8');
  let tail = '';
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const end = Math.min(bytes.byteLength, offset + chunkSize);
    const isLast = end >= bytes.byteLength;
    const chunk = decoder.decode(bytes.subarray(offset, end), { stream: !isLast });
    const combined = tail + chunk;
    if (isLast) {
      if (combined) onChunkText(combined);
      tail = '';
    } else {
      const lastNewline = combined.lastIndexOf('\n');
      if (lastNewline >= 0) {
        onChunkText(combined.slice(0, lastNewline + 1));
        tail = combined.slice(lastNewline + 1);
      } else {
        tail = combined;
      }
    }
  }
}

function findDataTerminator(source) {
  const match = /ENDSEC\s*;\s*END-ISO-10303-21\s*;\s*$/i.exec(source);
  if (!match) throw new Error('The IFC DATA section terminator was not found.');
  return match.index;
}

function getEntityIds(source) {
  return new Set(Array.from(source.matchAll(/^\s*#(\d+)\s*=/gm), (match) => Number(match[1])));
}

export function extractProjectTagsFromIfc(sourceBytes, options = {}) {
  const propertySetName = options.propertySetName || 'CCP_TAG';
  const propertyName = options.propertyName || 'Tag';
  const stringPattern = "((?:''|[^'])*)";
  const propertySets = new Map(); // psetId -> Set<propId>
  const wantedPropIds = new Set();
  const rawRelations = [];

  const propertySetRegex = new RegExp(
    `^\\s*#(\\d+)\\s*=\\s*IFCPROPERTYSET\\([^;]*?,\\s*'${stringPattern}'\\s*,[^;]*?\\(([^)]*)\\)\\s*\\)\\s*;`,
    'gmi',
  );
  const relationRegex = /^\s*#\d+\s*=\s*IFCRELDEFINESBYPROPERTIES\([^;]*?\(([^)]*)\)\s*,\s*#(\d+)\s*\)\s*;/gmi;

  // Pass 1: locate matching IFCPROPERTYSET + IFCRELDEFINESBYPROPERTIES
  scanIfcChunks(sourceBytes, (chunkText) => {
    for (const match of chunkText.matchAll(propertySetRegex)) {
      if (unescapeStepString(match[2]).toLowerCase() !== propertySetName.toLowerCase()) continue;
      const psetId = Number(match[1]);
      const propIds = [];
      for (const ref of match[3].matchAll(/#(\d+)/g)) {
        const pid = Number(ref[1]);
        propIds.push(pid);
        wantedPropIds.add(pid);
      }
      if (propIds.length > 0) propertySets.set(psetId, propIds);
    }
    for (const match of chunkText.matchAll(relationRegex)) {
      rawRelations.push({ targetsText: match[1], psetId: Number(match[2]) });
    }
  }, options.chunkSize);

  if (propertySets.size === 0 || wantedPropIds.size === 0) {
    return new Map();
  }

  // Pass 2: resolve only the referenced IFCPROPERTYSINGLEVALUE entries
  const properties = new Map();
  const propertyRegex = new RegExp(
    `^\\s*#(\\d+)\\s*=\\s*IFCPROPERTYSINGLEVALUE\\(\\s*'${stringPattern}'\\s*,[^,]*,\\s*[A-Z0-9_]+\\(\\s*'${stringPattern}'\\s*\\)`,
    'gmi',
  );
  scanIfcChunks(sourceBytes, (chunkText) => {
    for (const match of chunkText.matchAll(propertyRegex)) {
      const pid = Number(match[1]);
      if (!wantedPropIds.has(pid)) continue;
      if (unescapeStepString(match[2]).toLowerCase() !== propertyName.toLowerCase()) continue;
      properties.set(pid, unescapeStepString(match[3]));
    }
  }, options.chunkSize);

  const tags = new Map();
  for (const rel of rawRelations) {
    const propIds = propertySets.get(rel.psetId);
    if (!propIds) continue;
    const propertyId = propIds.find((id) => properties.has(id));
    if (!propertyId) continue;
    for (const reference of rel.targetsText.matchAll(/#(\d+)/g)) {
      tags.set(Number(reference[1]), { tag: properties.get(propertyId), propertyId });
    }
  }
  return tags;
}

function extractNamedPropertySets(sourceBytes, filterSetNames = null) {
  const stringPattern = "((?:''|[^'])*)";
  const propertySets = new Map(); // psetId -> { name, propIds }
  const wantedPropIds = new Set();
  const rawRelations = [];
  const nonElementTargets = new Set();

  const propertySetRegex = new RegExp(
    `^\\s*#(\\d+)\\s*=\\s*IFCPROPERTYSET\\([^;]*?,\\s*'${stringPattern}'\\s*,[^;]*?\\(([^)]*)\\)\\s*\\)\\s*;`,
    'gmi',
  );
  const relationRegex = /^\s*#\d+\s*=\s*IFCRELDEFINESBYPROPERTIES\([^;]*?\(([^)]*)\)\s*,\s*#(\d+)\s*\)\s*;/gmi;

  scanIfcChunks(sourceBytes, (chunkText) => {
    // Some IFCs also attach CCP sets to properties, relations or geometry.
    // Keep those IDs out of the element assignment map.
    const metadata = /^\s*#(\d+)\s*=\s*IFC(?:PROPERTY\w*|REL\w+|PRESENTATIONLAYER\w*|TRIANGULATEDFACESET|POLYGONALFACESET|ELEMENTQUANTITY|QUANTITY\w+)\s*\(/gmi;
    for (const match of chunkText.matchAll(metadata)) nonElementTargets.add(Number(match[1]));
    for (const match of chunkText.matchAll(propertySetRegex)) {
      const name = unescapeStepString(match[2]);
      if (filterSetNames && !filterSetNames.has(name.toUpperCase())) continue;
      const propIds = [];
      for (const reference of match[3].matchAll(/#(\d+)/g)) {
        const pid = Number(reference[1]);
        propIds.push(pid);
        wantedPropIds.add(pid);
      }
      propertySets.set(Number(match[1]), { name, propIds });
    }
    for (const match of chunkText.matchAll(relationRegex)) {
      rawRelations.push({ targetsText: match[1], psetId: Number(match[2]) });
    }
  });

  const elementSets = new Map();
  if (propertySets.size === 0) return elementSets;

  const properties = new Map();
  if (wantedPropIds.size > 0) {
    const propertyRegex = new RegExp(
      `^\\s*#(\\d+)\\s*=\\s*IFCPROPERTYSINGLEVALUE\\(\\s*'${stringPattern}'\\s*,[^,]*,\\s*[A-Z0-9_]+\\(\\s*'${stringPattern}'\\s*\\)`,
      'gmi',
    );
    scanIfcChunks(sourceBytes, (chunkText) => {
      for (const match of chunkText.matchAll(propertyRegex)) {
        const pid = Number(match[1]);
        if (!wantedPropIds.has(pid)) continue;
        properties.set(pid, {
          name: unescapeStepString(match[2]),
          value: unescapeStepString(match[3]),
        });
      }
    });
  }

  for (const rel of rawRelations) {
    const pset = propertySets.get(rel.psetId);
    if (!pset) continue;
    const values = new Map();
    for (const propertyId of pset.propIds) {
      const property = properties.get(propertyId);
      if (property) values.set(property.name.toLowerCase(), { ...property, propertyId });
    }
    const resolvedSet = { name: pset.name, psetId: rel.psetId, values };
    for (const reference of rel.targetsText.matchAll(/#(\d+)/g)) {
      const localId = Number(reference[1]);
      if (nonElementTargets.has(localId)) continue;
      if (!elementSets.has(localId)) elementSets.set(localId, new Map());
      elementSets.get(localId).set(pset.name.toUpperCase(), resolvedSet);
    }
  }
  return elementSets;
}

export function extractTraySystemAssignmentsFromIfc(sourceBytes, { includeEmpty = false } = {}) {
  const elementSets = extractNamedPropertySets(sourceBytes, new Set(['CCP_TRAY_SYSTEM']));
  const assignments = new Map();
  for (const [localId, sets] of elementSets) {
    const system = sets.get('CCP_TRAY_SYSTEM');
    const systemTag = system?.values.get('systemtag')?.value || '';
    const componentIdEntry = system?.values.get('componentid');
    const componentId = componentIdEntry?.value || '';
    const ccpTagUnicoEntry = system?.values.get('ccp_tag_unico');
    const legacyElementTagEntry = system?.values.get('elementtag');
    const ccpTagUnico = ccpTagUnicoEntry?.value ?? '';
    const legacyElementTag = legacyElementTagEntry?.value ?? '';
    const aliasConflict = Boolean(
      ccpTagUnicoEntry &&
      legacyElementTagEntry &&
      ccpTagUnico.trim() &&
      legacyElementTag.trim() &&
      ccpTagUnico.trim() !== legacyElementTag.trim(),
    );
    // Canonical precedence: CCP_Tag_Unico (even when explicitly empty) > legacy ElementTag.
    // ComponentId stays strictly independent and never revives a cleared tag.
    const elementTag = ccpTagUnicoEntry
      ? ccpTagUnico
      : legacyElementTagEntry
        ? legacyElementTag
        : '';
    const planoEntry = system?.values.get('plano');
    const revEntry = system?.values.get('rev') || system?.values.get('revision');
    const subTipoEntry = system?.values.get('subtipo') || system?.values.get('sub_tipo');
    const escAccEntry =
      system?.values.get('escacc') || system?.values.get('esc_acc') || system?.values.get('esc/acc');
    const tensionEntry = system?.values.get('tension');
    const tipoMaterialEntry =
      system?.values.get('tipomaterial') ||
      system?.values.get('tipo_material') ||
      system?.values.get('tipo de material');
    const plano = planoEntry?.value || '';
    const rev = revEntry?.value || '';
    const subTipo = subTipoEntry?.value || '';
    const escAcc = escAccEntry?.value || '';
    const tension = tensionEntry?.value || '';
    const tipoMaterial = tipoMaterialEntry?.value || '';
    if (!includeEmpty && !systemTag && !elementTag && !plano && !rev && !subTipo && !escAcc && !tension && !tipoMaterial) {
      continue;
    }
    assignments.set(localId, {
      psetId: system?.psetId,
      systemTag,
      elementTag,
      ccpTagUnico,
      legacyElementTag,
      aliasConflict,
      componentId,
      plano,
      rev,
      subTipo,
      escAcc,
      tension,
      tipoMaterial,
      elementKind: system?.values.get('elementkind')?.value || '',
      typeCode: system?.values.get('typecode')?.value || '',
      sequenceNumber: system?.values.get('sequencenumber')?.value || '',
      schemeVersion: system?.values.get('schemeversion')?.value || '',
      originalIfcTag: system?.values.get('originalifctag')?.value || '',
      systemTagPropertyId: system?.values.get('systemtag')?.propertyId,
      ccpTagUnicoPropertyId: ccpTagUnicoEntry?.propertyId,
      elementTagPropertyId: legacyElementTagEntry?.propertyId,
      planoPropertyId: planoEntry?.propertyId,
      revPropertyId: revEntry?.propertyId,
      subTipoPropertyId: subTipoEntry?.propertyId,
      escAccPropertyId: escAccEntry?.propertyId,
      tensionPropertyId: tensionEntry?.propertyId,
      tipoMaterialPropertyId: tipoMaterialEntry?.propertyId,
      elementKindPropertyId: system?.values.get('elementkind')?.propertyId,
      typeCodePropertyId: system?.values.get('typecode')?.propertyId,
      sequencePropertyId: system?.values.get('sequencenumber')?.propertyId,
      schemeVersionPropertyId: system?.values.get('schemeversion')?.propertyId,
      originalIfcTagPropertyId: system?.values.get('originalifctag')?.propertyId,
    });
  }
  return assignments;
}

function appendPropertyIdsToPropertySet(source, psetId, newPropertyIds = []) {
  if (!psetId || !newPropertyIds.length) return source;
  const psetLine = new RegExp(
    `(^\\s*#${psetId}\\s*=\\s*IFCPROPERTYSET\\([^;]*?\\()([^)]*)(\\)\\s*\\)\\s*;)`,
    'gmi',
  );
  return source.replace(psetLine, (_m, prefix, listText, suffix) => {
    const trimmed = listText.trim();
    const additions = newPropertyIds.map((id) => `#${id}`).join(',');
    const combined = trimmed ? `${trimmed},${additions}` : additions;
    return `${prefix}${combined}${suffix}`;
  });
}

function removePropertyIdsFromPropertySet(source, psetId, removeIds = []) {
  if (!psetId || !removeIds.length) return source;
  const removeSet = new Set(removeIds.map(Number));
  const psetLine = new RegExp(
    `(^\\s*#${psetId}\\s*=\\s*IFCPROPERTYSET\\([^;]*?\\()([^)]*)(\\)\\s*\\)\\s*;)`,
    'gmi',
  );
  return source.replace(psetLine, (_m, prefix, listText, suffix) => {
    const kept = listText
      .split(',')
      .map((s) => s.trim())
      .filter((s) => {
        const m = /^#(\d+)$/.exec(s);
        return !(m && removeSet.has(Number(m[1])));
      });
    return `${prefix}${kept.join(',')}${suffix}`;
  });
}

function replacePropertyNameAndValue(source, propertyId, newName, value) {
  const propertyLine = new RegExp(
    `(^\\s*#${propertyId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\(\\s*)'(?:''|[^'])*'(\\s*,\\s*[^,]*,\\s*)[A-Z0-9_]+\\(\\s*'(?:''|[^'])*'\\s*\\)(\\s*,[^;]*\\)\\s*;)`,
    'gmi',
  );
  return source.replace(
    propertyLine,
    `$1'${escapeStepString(newName)}'$2IFCLABEL('${escapeStepString(value)}')$3`,
  );
}

function replacePropertyValue(source, propertyId, value) {
  const propertyLine = new RegExp(
    `(^\\s*#${propertyId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\(\\s*'(?:''|[^'])*'\\s*,\\s*[^,]*,\\s*)[A-Z0-9_]+\\(\\s*'(?:''|[^'])*'\\s*\\)(\\s*,[^;]*\\)\\s*;)`,
    'gmi',
  );
  return source.replace(propertyLine, `$1IFCLABEL('${escapeStepString(value)}')$2`);
}

const NATIVE_TAG_ENTITY_TYPES = new Set([
  'IFCBUILDINGELEMENTPART',
  'IFCCABLECARRIERSEGMENT',
  'IFCCABLECARRIERFITTING',
  'IFCCABLEFITTING',
  'IFCFLOWSEGMENT',
  'IFCFLOWFITTING',
  'IFCDUCTSEGMENT',
  'IFCDUCTFITTING',
]);

function splitStepArguments(value) {
  const result = [];
  let current = '';
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "'") {
      current += character;
      if (quoted && value[index + 1] === "'") {
        current += value[index + 1];
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (!quoted) {
      if (character === '(') depth += 1;
      else if (character === ')') depth -= 1;
      else if (character === ',' && depth === 0) {
        result.push(current.trim());
        current = '';
        continue;
      }
    }
    current += character;
  }
  result.push(current.trim());
  return result;
}

function replaceNativeElementTag(source, localId, tag) {
  const entityPattern = new RegExp(`(^\\s*#${localId}\\s*=\\s*([A-Z0-9_]+)\\s*\\()([\\s\\S]*?)(\\)\\s*;)`, 'gmi');
  let updated = false;
  let supported = false;
  const nextSource = source.replace(entityPattern, (line, prefix, entityType, argumentsText, suffix) => {
    if (!NATIVE_TAG_ENTITY_TYPES.has(entityType.toUpperCase())) return line;
    supported = true;
    const args = splitStepArguments(argumentsText);
    if (args.length < 8) return line;
    args[7] = `'${escapeStepString(tag)}'`;
    updated = true;
    return `${prefix}${args.join(',')}${suffix}`;
  });
  return { source: nextSource, updated, supported };
}

function readNativeElementTag(source, localId) {
  const entityPattern = new RegExp(`^\\s*#${localId}\\s*=\\s*([A-Z0-9_]+)\\s*\\(([\\s\\S]*?)\\)\\s*;`, 'mi');
  const match = entityPattern.exec(source);
  if (!match || !NATIVE_TAG_ENTITY_TYPES.has(match[1].toUpperCase())) return '';
  const args = splitStepArguments(match[2]);
  const rawTag = args[7] || '';
  const quoted = /^'((?:''|[^'])*)'$/.exec(rawTag);
  return quoted ? unescapeStepString(quoted[1]) : '';
}

/**
 * Cable Tray adapter: translates Cable Tray assignments into generic, product-agnostic
 * IFC batch operations for `applyIfcBatchOperations` / `runIfcBatchExport`.
 * Preserves all Cable Tray rules: canonical CCP_Tag_Unico, independent SystemTag &
 * UNIQUE TAG, explicit clears, SequenceNumber leading zeros, OriginalIfcTag,
 * alias-conflict rejection, and NEVER introduces ComponentId.
 */
export function buildTraySystemExportOperations(sourceBytes, assignments = []) {
  const existing = extractTraySystemAssignmentsFromIfc(sourceBytes, { includeEmpty: true });
  const operations = [];
  const preSkipped = [];

  for (const assignment of assignments) {
    const localId = Number(assignment.localId);
    const current = existing.get(localId);
    if (current?.aliasConflict && !assignment.resolveAliasConflict) {
      throw new Error(
        `Conflicting CCP_Tag_Unico ("${current.ccpTagUnico}") and legacy ElementTag ("${current.legacyElementTag}") on element #${localId}. Resolve the conflict before exporting.`,
      );
    }
    const removeAssignment = assignment.delete === true || assignment.action === 'delete';
    const field = (key) => String(assignment[key] ?? current?.[key] ?? '').trim();
    const systemTag = removeAssignment ? '' : field('systemTag');
    // Imported legacy ComponentId is read-only; never introduce or overwrite it.
    const componentId = current?.componentId ?? '';
    const elementTag = removeAssignment
      ? ''
      : String(assignment.elementTag !== undefined ? assignment.elementTag : (current?.elementTag ?? '')).trim();
    const plano = field('plano');
    const rev = field('rev');
    const subTipo = field('subTipo');
    const escAcc = field('escAcc');
    const tension = field('tension');
    const tipoMaterial = field('tipoMaterial');
    const elementKind = removeAssignment ? '' : field('elementKind');
    const typeCode = removeAssignment ? '' : field('typeCode');
    const sequenceNumber = removeAssignment ? '' : field('sequenceNumber');
    const schemeVersion = field('schemeVersion');
    const originalIfcTag = field('originalIfcTag');

    if (!Number.isInteger(localId)) {
      preSkipped.push({ assignment, reason: 'element-not-found-in-source-ifc' });
      continue;
    }
    const hasTagFields = Boolean(systemTag || elementTag);
    const hasCustomProps = Boolean(plano || rev || subTipo || escAcc || tension || tipoMaterial);
    if (!current && !hasTagFields && !hasCustomProps) {
      preSkipped.push({
        assignment,
        reason: removeAssignment ? 'tray-assignment-not-found-in-source-ifc' : 'incomplete-tray-assignment',
      });
      continue;
    }

    const properties = [];
    if (current) {
      if (
        removeAssignment ||
        hasTagFields ||
        current.elementTag ||
        current.systemTag ||
        current.ccpTagUnicoPropertyId ||
        current.elementTagPropertyId
      ) {
        properties.push(
          { name: 'SystemTag', value: systemTag, alwaysCreate: true },
          { name: 'CCP_Tag_Unico', value: elementTag, alwaysCreate: true, legacyAliases: ['ElementTag'] },
          { name: 'ElementKind', value: elementKind, alwaysCreate: Boolean(current.elementKindPropertyId) },
          { name: 'TypeCode', value: typeCode, alwaysCreate: Boolean(current.typeCodePropertyId) },
          { name: 'SequenceNumber', value: sequenceNumber, alwaysCreate: true },
          { name: 'SchemeVersion', value: schemeVersion, alwaysCreate: Boolean(current.schemeVersionPropertyId) },
        );
        if (originalIfcTag || current.originalIfcTagPropertyId) {
          properties.push({ name: 'OriginalIfcTag', value: originalIfcTag, alwaysCreate: Boolean(current.originalIfcTagPropertyId) });
        }
      }
      properties.push(
        { name: 'Plano', value: plano, alwaysCreate: hasCustomProps || Boolean(current.planoPropertyId) },
        { name: 'Rev', value: rev, alwaysCreate: hasCustomProps || Boolean(current.revPropertyId), legacyAliases: ['Revision'] },
        { name: 'SubTipo', value: subTipo, alwaysCreate: hasCustomProps || Boolean(current.subTipoPropertyId), legacyAliases: ['SUB_TIPO'] },
        { name: 'EscAcc', value: escAcc, alwaysCreate: hasCustomProps || Boolean(current.escAccPropertyId), legacyAliases: ['ESC_ACC', 'ESC/ACC'] },
        { name: 'Tension', value: tension, alwaysCreate: hasCustomProps || Boolean(current.tensionPropertyId) },
        { name: 'TipoMaterial', value: tipoMaterial, alwaysCreate: hasCustomProps || Boolean(current.tipoMaterialPropertyId), legacyAliases: ['TIPO_MATERIAL', 'TIPO DE MATERIAL'] },
      );
    } else {
      if (hasTagFields) {
        properties.push(
          { name: 'SystemTag', value: systemTag, alwaysCreate: true },
          { name: 'CCP_Tag_Unico', value: elementTag, alwaysCreate: true },
          { name: 'ElementKind', value: elementKind, alwaysCreate: true },
          { name: 'TypeCode', value: typeCode, alwaysCreate: true },
          { name: 'SequenceNumber', value: sequenceNumber, alwaysCreate: true },
          { name: 'SchemeVersion', value: schemeVersion, alwaysCreate: true },
        );
        if (originalIfcTag) {
          properties.push({ name: 'OriginalIfcTag', value: originalIfcTag, alwaysCreate: true });
        }
      }
      properties.push(
        { name: 'Plano', value: plano, alwaysCreate: true },
        { name: 'Rev', value: rev, alwaysCreate: true },
        { name: 'SubTipo', value: subTipo, alwaysCreate: true },
        { name: 'EscAcc', value: escAcc, alwaysCreate: true },
        { name: 'Tension', value: tension, alwaysCreate: true },
        { name: 'TipoMaterial', value: tipoMaterial, alwaysCreate: true },
      );
    }

    let nativeTag = null;
    if (current) {
      if (!elementTag && current.elementTag) {
        nativeTag = {
          mode: 'clear-if-matches',
          matchValue: current.elementTag,
          value: '',
          allowedTypes: Array.from(NATIVE_TAG_ENTITY_TYPES),
        };
      } else if (elementTag && elementTag !== current.elementTag) {
        nativeTag = {
          mode: 'set',
          value: elementTag,
          allowedTypes: Array.from(NATIVE_TAG_ENTITY_TYPES),
        };
      }
    } else if (elementTag) {
      nativeTag = {
        mode: 'set',
        value: elementTag,
        allowedTypes: Array.from(NATIVE_TAG_ENTITY_TYPES),
      };
    }

    operations.push({
      kind: 'upsert-pset',
      localId,
      propertySetName: 'CCP_TRAY_SYSTEM',
      properties,
      nativeTag,
      actionHint: current ? (removeAssignment ? 'deleted' : 'updated') : 'created',
      meta: {
        assignment,
        localId,
        systemTag,
        elementTag,
        componentId,
        sequenceNumber,
        plano,
        rev,
        subTipo,
        escAcc,
        tension,
        tipoMaterial,
        action: current ? (removeAssignment ? 'deleted' : 'updated') : 'created',
      },
    });
  }

  return { operations, preSkipped };
}

export function addTraySystemAssignmentsToIfc(sourceBytes, assignments, { allowEmpty = false, onProgress = null, checkCancelled = null } = {}) {
  const { operations, preSkipped } = buildTraySystemExportOperations(sourceBytes, assignments);
  const batchRes = applyIfcBatchOperations(sourceBytes, operations, {
    commentBanner: '/* BIM Tracker tray-system assignments */',
    onProgress,
    checkCancelled,
  });

  const applied = batchRes.applied.map((entry) => ({
    localId: entry.localId,
    systemTag: entry.meta?.systemTag ?? '',
    elementTag: entry.meta?.elementTag ?? '',
    componentId: entry.meta?.componentId ?? '',
    sequenceNumber: entry.meta?.sequenceNumber ?? '',
    plano: entry.meta?.plano ?? '',
    rev: entry.meta?.rev ?? '',
    subTipo: entry.meta?.subTipo ?? '',
    escAcc: entry.meta?.escAcc ?? '',
    tension: entry.meta?.tension ?? '',
    tipoMaterial: entry.meta?.tipoMaterial ?? '',
    nativeTagUpdated: Boolean(entry.nativeTagUpdated),
    action: entry.meta?.action || entry.action,
  }));

  const skipped = [
    ...preSkipped,
    ...batchRes.skipped.map((s) => ({
      assignment: s.operation?.meta?.assignment || s.operation,
      reason: s.reason,
    })),
  ];

  if (!applied.length) {
    if (allowEmpty) return { bytes: batchRes.bytes, text: batchRes.text, applied, skipped };
    throw new Error('No tray-system assignments matched elements in the source IFC.');
  }

  return { bytes: batchRes.bytes, text: batchRes.text, applied, skipped };
}

export function addProjectTagsToIfc(sourceBytes, assignments, options = {}) {
  const propertySetName = options.propertySetName || 'CCP_TAG';
  const propertyName = options.propertyName || 'Tag';
  const encoder = new TextEncoder();
  let source = decodeIfc(sourceBytes);
  const entityIds = getEntityIds(source);
  const existingTags = extractProjectTagsFromIfc(source, { propertySetName, propertyName });
  let maximumEntityId = 0;
  for (const entityId of entityIds) maximumEntityId = Math.max(maximumEntityId, entityId);
  let nextId = maximumEntityId + 1;
  const entityLines = [];
  const applied = [];
  const skipped = [];

  for (const assignment of assignments) {
    const localId = Number(assignment.localId);
    const tag = String(assignment.tag ?? '').trim();
    if (!Number.isInteger(localId) || !entityIds.has(localId)) {
      skipped.push({ assignment, reason: 'element-not-found-in-source-ifc' });
      continue;
    }
    if (!tag) {
      skipped.push({ assignment, reason: 'empty-tag' });
      continue;
    }

    const existingTag = existingTags.get(localId);
    if (existingTag) {
      const propertyLine = new RegExp(
        `(^\\s*#${existingTag.propertyId}\\s*=\\s*IFCPROPERTYSINGLEVALUE\\(\\s*'(?:''|[^'])*'\\s*,\\s*[^,]*,\\s*)[A-Z0-9_]+\\(\\s*'(?:''|[^'])*'\\s*\\)(\\s*,[^;]*\\)\\s*;)`,
        'gmi',
      );
      source = source.replace(propertyLine, `$1IFCLABEL('${escapeStepString(tag)}')$2`);
      applied.push({ localId, tag, propertyId: existingTag.propertyId, action: 'updated' });
      continue;
    }

    const propertyId = nextId++;
    const propertySetId = nextId++;
    const relationshipId = nextId++;
    entityLines.push(
      `#${propertyId}=IFCPROPERTYSINGLEVALUE('${escapeStepString(propertyName)}',$,IFCLABEL('${escapeStepString(tag)}'),$);`,
      `#${propertySetId}=IFCPROPERTYSET('${createIfcGuid()}',$,'${escapeStepString(propertySetName)}',$,(#${propertyId}));`,
      `#${relationshipId}=IFCRELDEFINESBYPROPERTIES('${createIfcGuid()}',$,$,$,(#${localId}),#${propertySetId});`,
    );
    applied.push({ localId, tag, propertyId, propertySetId, relationshipId, action: 'created' });
  }

  if (!applied.length) {
    throw new Error('No tag assignments matched elements in the source IFC.');
  }

  const insertionIndex = findDataTerminator(source);
  const prefix = source.slice(0, insertionIndex).replace(/\s*$/, '');
  const suffix = source.slice(insertionIndex);
  const output = `${prefix}\r\n/* BIM Tracker project tags */\r\n${entityLines.join('\r\n')}\r\n${suffix}`;
  return { bytes: encoder.encode(output), text: output, applied, skipped };
}

export function taggedIfcFileName(sourceName) {
  const name = sourceName || 'model.ifc';
  return /\.ifc$/i.test(name) ? name.replace(/\.ifc$/i, '_tagged.ifc') : `${name}_tagged.ifc`;
}
