// Pure STEP (ISO-10303-21) per-element IFC subgraph slicer.
//
// Zero DOM, zero Three.js, zero external dependencies.
// Indexes entities by byte offsets over the source Uint8Array (R3) so large
// Revizto/Revit IFC models can be sliced cleanly without duplicating the entire
// file into JS heap strings.

const TEXT_DECODER = new TextDecoder('utf-8');
const TEXT_ENCODER = new TextEncoder();

// Byte constants
const CH_HASH = 35;       // '#'
const CH_SQUOTE = 39;     // '\''
const CH_LPAREN = 40;     // '('
const CH_RPAREN = 41;     // ')'
const CH_STAR = 42;       // '*'
const CH_COMMA = 44;      // ','
const CH_SLASH = 47;      // '/'
const CH_0 = 48;          // '0'
const CH_9 = 57;          // '9'
const CH_SEMI = 59;       // ';'
const CH_EQ = 61;         // '='
const CH_A = 65;          // 'A'
const CH_Z = 90;          // 'Z'
const CH_UNDERSCORE = 95; // '_'
const CH_a = 97;          // 'a'
const CH_z = 122;         // 'z'

const SPATIAL_TYPES = new Set([
  'IFCPROJECT',
  'IFCSITE',
  'IFCBUILDING',
  'IFCBUILDINGSTOREY',
  'IFCSPACE',
  'IFCFACILITY',
  'IFCFACILITYPART',
]);

// Relation types whose object-list argument must be pruned to included slice IDs (R6)
const PRUNABLE_LIST_ARG_INDEX = new Map([
  ['IFCRELDEFINESBYPROPERTIES', 4],
  ['IFCRELDEFINESBYTYPE', 4],
  ['IFCRELASSOCIATESMATERIAL', 4],
  ['IFCRELASSOCIATESCLASSIFICATION', 4],
  ['IFCRELCONTAINEDINSPATIALSTRUCTURE', 4],
  ['IFCRELAGGREGATES', 5],
]);

function toUint8Array(source) {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }
  if (typeof source === 'string') return TEXT_ENCODER.encode(source);
  throw new TypeError('IFC source must be a Uint8Array, ArrayBuffer, or string.');
}

function isWhitespace(b) {
  return b === 32 || b === 9 || b === 10 || b === 13;
}

function isDigit(b) {
  return b >= CH_0 && b <= CH_9;
}

function isIdentChar(b) {
  return (b >= CH_A && b <= CH_Z) || (b >= CH_a && b <= CH_z) || isDigit(b) || b === CH_UNDERSCORE;
}

function escapeStepString(value) {
  return String(value ?? '').replaceAll("'", "''");
}

function unescapeStepString(value) {
  return String(value ?? '').replaceAll("''", "'");
}

function decodeAsciiUpper(bytes, start, end) {
  let out = '';
  for (let i = start; i < end; i += 1) {
    const b = bytes[i];
    out += String.fromCharCode(b >= CH_a && b <= CH_z ? b - 32 : b);
  }
  return out;
}

function decodeSlice(bytes, start, end) {
  return TEXT_DECODER.decode(bytes.subarray(start, end));
}

/**
 * Case-insensitive ASCII substring search directly on Uint8Array bytes.
 */
function findAsciiIgnoreCase(bytes, needleUpper, fromOffset = 0, endOffset = bytes.byteLength) {
  const len = needleUpper.length;
  const limit = endOffset - len;
  const firstCode = needleUpper.charCodeAt(0);
  for (let i = fromOffset; i <= limit; i += 1) {
    let b = bytes[i];
    if (b >= CH_a && b <= CH_z) b -= 32;
    if (b !== firstCode) continue;
    let matched = true;
    for (let j = 1; j < len; j += 1) {
      let bj = bytes[i + j];
      if (bj >= CH_a && bj <= CH_z) bj -= 32;
      if (bj !== needleUpper.charCodeAt(j)) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

/**
 * Splits a STEP argument string at top-level commas (outside parentheses,
 * single-quoted strings, and block comments).
 */
export function splitTopLevelStepArgs(argsText) {
  const result = [];
  let depth = 0;
  let inString = false;
  let start = 0;

  for (let i = 0; i < argsText.length; i += 1) {
    const ch = argsText[i];
    if (inString) {
      if (ch === "'") {
        if (argsText[i + 1] === "'") {
          i += 1; // escaped ''
        } else {
          inString = false;
        }
      }
      continue;
    }

    if (ch === '/' && argsText[i + 1] === '*') {
      const close = argsText.indexOf('*/', i + 2);
      if (close === -1) break;
      i = close + 1;
      continue;
    }
    if (ch === "'") {
      inString = true;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ',' && depth === 0) {
      result.push(argsText.slice(start, i));
      start = i + 1;
    }
  }
  result.push(argsText.slice(start));
  return result;
}

/**
 * Extracts all #id integer references from a STEP text fragment, ignoring
 * anything inside single-quoted string literals or block comments.
 */
function extractRefsFromText(text) {
  const refs = [];
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === "'") {
        if (text[i + 1] === "'") i += 1;
        else inString = false;
      }
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) break;
      i = close + 1;
      continue;
    }
    if (ch === "'") {
      inString = true;
      continue;
    }
    if (ch === '#') {
      let j = i + 1;
      let val = 0;
      let digits = 0;
      while (j < text.length) {
        const code = text.charCodeAt(j);
        if (code < CH_0 || code > CH_9) break;
        val = val * 10 + (code - CH_0);
        digits += 1;
        j += 1;
      }
      if (digits > 0) {
        refs.push(val);
        i = j - 1;
      }
    }
  }
  return refs;
}

function parseStepStringLiteral(argText) {
  const trimmed = String(argText ?? '').trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return unescapeStepString(trimmed.slice(1, -1));
  }
  return '';
}

function addToIndex(map, key, value) {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(value);
}

/**
 * Parses an IFC STEP buffer once using byte-offset scanning (multi-line and
 * quote-safe) and builds forward + reverse relation indices.
 *
 * @param {Uint8Array | ArrayBuffer | string} sourceBytes
 */
export function parseStepGraph(sourceBytes) {
  const bytes = toUint8Array(sourceBytes);
  const len = bytes.byteLength;

  const headerIdx = findAsciiIgnoreCase(bytes, 'HEADER;', 0, len);
  const dataIdx = findAsciiIgnoreCase(bytes, 'DATA;', headerIdx >= 0 ? headerIdx : 0, len);
  if (dataIdx < 0) {
    throw new Error('The IFC DATA; section was not found.');
  }

  let headerText = '';
  if (headerIdx >= 0) {
    const headerEnd = findAsciiIgnoreCase(bytes, 'ENDSEC;', headerIdx, dataIdx);
    headerText = decodeSlice(bytes, headerIdx, headerEnd >= 0 ? headerEnd + 7 : dataIdx).trim();
  }

  let schema = 'IFC4';
  const schemaMatch = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(headerText);
  if (schemaMatch) schema = schemaMatch[1].trim().toUpperCase();

  const entities = new Map();
  const projectIds = [];
  const definedByProps = new Map();       // targetId -> relId[]
  const definedByType = new Map();        // targetId -> relId[]
  const associatedMaterial = new Map();   // targetId -> relId[]
  const associatedClassification = new Map(); // targetId -> relId[]
  const containedIn = new Map();          // elementId -> relId[]
  const relStructure = new Map();         // relId -> structureId
  const parentAggregates = new Map();     // childId -> relId[]
  const relParent = new Map();            // relId -> parentId
  const styledBy = new Map();             // geomItemId -> styledItemId[]
  const coordinateOps = new Map();        // contextId -> mapConvId[]
  const voidsByElement = new Map();       // elementId -> relId[]

  let pos = dataIdx + 5; // right after 'DATA;'
  while (pos < len) {
    // Skip whitespace & comments before statement
    while (pos < len) {
      const b = bytes[pos];
      if (isWhitespace(b)) {
        pos += 1;
      } else if (b === CH_SLASH && pos + 1 < len && bytes[pos + 1] === CH_STAR) {
        pos += 2;
        while (pos + 1 < len && !(bytes[pos] === CH_STAR && bytes[pos + 1] === CH_SLASH)) pos += 1;
        pos += 2;
      } else {
        break;
      }
    }
    if (pos >= len) break;

    // Check for ENDSEC;
    if (bytes[pos] !== CH_HASH) {
      if (findAsciiIgnoreCase(bytes, 'ENDSEC;', pos, Math.min(len, pos + 10)) === pos) {
        break;
      }
      // Advance to next semicolon or newline if unexpected token
      while (pos < len && bytes[pos] !== CH_SEMI && bytes[pos] !== 10) pos += 1;
      pos += 1;
      continue;
    }

    const stmtStart = pos;
    pos += 1; // skip '#'
    let id = 0;
    let idDigits = 0;
    while (pos < len && isDigit(bytes[pos])) {
      id = id * 10 + (bytes[pos] - CH_0);
      idDigits += 1;
      pos += 1;
    }
    if (idDigits === 0) {
      while (pos < len && bytes[pos] !== CH_SEMI) pos += 1;
      pos += 1;
      continue;
    }

    // Skip whitespace to '='
    while (pos < len && isWhitespace(bytes[pos])) pos += 1;
    if (pos >= len || bytes[pos] !== CH_EQ) {
      while (pos < len && bytes[pos] !== CH_SEMI) pos += 1;
      pos += 1;
      continue;
    }
    pos += 1; // skip '='
    while (pos < len && isWhitespace(bytes[pos])) pos += 1;

    // Read uppercase entity type name
    const typeStart = pos;
    while (pos < len && isIdentChar(bytes[pos])) pos += 1;
    const typeEnd = pos;
    const type = decodeAsciiUpper(bytes, typeStart, typeEnd);

    while (pos < len && isWhitespace(bytes[pos])) pos += 1;
    const argsOpenPos = pos < len && bytes[pos] === CH_LPAREN ? pos : -1;

    // Scan to statement terminator ';' while collecting #id refs outside strings/comments
    const refs = [];
    let inString = false;
    let lastRparen = -1;
    while (pos < len) {
      const b = bytes[pos];
      if (inString) {
        if (b === CH_SQUOTE) {
          if (pos + 1 < len && bytes[pos + 1] === CH_SQUOTE) {
            pos += 2;
            continue;
          }
          inString = false;
        }
        pos += 1;
        continue;
      }

      if (b === CH_SLASH && pos + 1 < len && bytes[pos + 1] === CH_STAR) {
        pos += 2;
        while (pos + 1 < len && !(bytes[pos] === CH_STAR && bytes[pos + 1] === CH_SLASH)) pos += 1;
        pos += 2;
        continue;
      }
      if (b === CH_SQUOTE) {
        inString = true;
        pos += 1;
        continue;
      }
      if (b === CH_RPAREN) {
        lastRparen = pos;
        pos += 1;
        continue;
      }
      if (b === CH_HASH) {
        let j = pos + 1;
        let refVal = 0;
        let refDigits = 0;
        while (j < len && isDigit(bytes[j])) {
          refVal = refVal * 10 + (bytes[j] - CH_0);
          refDigits += 1;
          j += 1;
        }
        if (refDigits > 0) {
          refs.push(refVal);
          pos = j;
          continue;
        }
      }
      if (b === CH_SEMI) {
        pos += 1;
        break;
      }
      pos += 1;
    }

    const stmtEnd = pos;
    const argsStart = argsOpenPos >= 0 ? argsOpenPos + 1 : typeEnd;
    const argsEnd = lastRparen >= argsStart ? lastRparen : stmtEnd - 1;

    entities.set(id, {
      id,
      type,
      start: stmtStart,
      end: stmtEnd,
      argsStart,
      argsEnd,
      refs,
    });

    // Populate reverse relation indices on relevant IFC types only
    if (type === 'IFCPROJECT') {
      projectIds.push(id);
    } else if (type === 'IFCRELDEFINESBYPROPERTIES') {
      const args = splitTopLevelStepArgs(decodeSlice(bytes, argsStart, argsEnd));
      if (args.length >= 6) {
        for (const targetId of extractRefsFromText(args[4])) {
          addToIndex(definedByProps, targetId, id);
        }
      }
    } else if (type === 'IFCRELDEFINESBYTYPE') {
      const args = splitTopLevelStepArgs(decodeSlice(bytes, argsStart, argsEnd));
      if (args.length >= 6) {
        for (const targetId of extractRefsFromText(args[4])) {
          addToIndex(definedByType, targetId, id);
        }
      }
    } else if (type === 'IFCRELASSOCIATESMATERIAL') {
      const args = splitTopLevelStepArgs(decodeSlice(bytes, argsStart, argsEnd));
      if (args.length >= 6) {
        for (const targetId of extractRefsFromText(args[4])) {
          addToIndex(associatedMaterial, targetId, id);
        }
      }
    } else if (type === 'IFCRELASSOCIATESCLASSIFICATION') {
      const args = splitTopLevelStepArgs(decodeSlice(bytes, argsStart, argsEnd));
      if (args.length >= 6) {
        for (const targetId of extractRefsFromText(args[4])) {
          addToIndex(associatedClassification, targetId, id);
        }
      }
    } else if (type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') {
      const args = splitTopLevelStepArgs(decodeSlice(bytes, argsStart, argsEnd));
      if (args.length >= 6) {
        const structureRefs = extractRefsFromText(args[5]);
        if (structureRefs.length > 0) relStructure.set(id, structureRefs[0]);
        for (const elemId of extractRefsFromText(args[4])) {
          addToIndex(containedIn, elemId, id);
        }
      }
    } else if (type === 'IFCRELAGGREGATES') {
      const args = splitTopLevelStepArgs(decodeSlice(bytes, argsStart, argsEnd));
      if (args.length >= 6) {
        const parentRefs = extractRefsFromText(args[4]);
        if (parentRefs.length > 0) relParent.set(id, parentRefs[0]);
        for (const childId of extractRefsFromText(args[5])) {
          addToIndex(parentAggregates, childId, id);
        }
      }
    } else if (type === 'IFCSTYLEDITEM') {
      const args = splitTopLevelStepArgs(decodeSlice(bytes, argsStart, argsEnd));
      if (args.length >= 2) {
        const itemRefs = extractRefsFromText(args[0]);
        if (itemRefs.length > 0) addToIndex(styledBy, itemRefs[0], id);
      }
    } else if (type === 'IFCMAPCONVERSION' || type === 'IFCCOORDINATEOPERATION') {
      const args = splitTopLevelStepArgs(decodeSlice(bytes, argsStart, argsEnd));
      if (args.length >= 2) {
        const ctxRefs = extractRefsFromText(args[0]);
        if (ctxRefs.length > 0) addToIndex(coordinateOps, ctxRefs[0], id);
      }
    } else if (type === 'IFCRELVOIDSELEMENT') {
      const args = splitTopLevelStepArgs(decodeSlice(bytes, argsStart, argsEnd));
      if (args.length >= 6) {
        const elemRefs = extractRefsFromText(args[4]);
        if (elemRefs.length > 0) addToIndex(voidsByElement, elemRefs[0], id);
      }
    }
  }

  return {
    bytes,
    headerText,
    schema,
    entities,
    projectIds,
    definedByProps,
    definedByType,
    associatedMaterial,
    associatedClassification,
    containedIn,
    relStructure,
    parentAggregates,
    relParent,
    styledBy,
    coordinateOps,
    voidsByElement,
  };
}

/**
 * Rewrites the shared object-list argument on prunable relation entities so
 * only `#id`s present in `includedIds` remain (R6: zero dangling references).
 * Returns `null` if the pruned list would become empty.
 */
function renderEntityForSlice(graph, entity, includedIds) {
  const listArgIdx = PRUNABLE_LIST_ARG_INDEX.get(entity.type);
  if (listArgIdx === undefined) {
    return decodeSlice(graph.bytes, entity.start, entity.end);
  }

  const argsText = decodeSlice(graph.bytes, entity.argsStart, entity.argsEnd);
  const args = splitTopLevelStepArgs(argsText);
  if (listArgIdx >= args.length) {
    return decodeSlice(graph.bytes, entity.start, entity.end);
  }

  const originalRefs = extractRefsFromText(args[listArgIdx]);
  const kept = [];
  const seen = new Set();
  for (const refId of originalRefs) {
    if (includedIds.has(refId) && !seen.has(refId)) {
      seen.add(refId);
      kept.push(`#${refId}`);
    }
  }
  if (kept.length === 0) return null;

  args[listArgIdx] = `(${kept.join(',')})`;
  return `#${entity.id}=${entity.type}(${args.join(',')});`;
}

function buildUpdatedHeader(headerText, fileName, schema) {
  if (!headerText) {
    const safeName = escapeStepString(fileName || 'element.ifc');
    const nowIso = new Date().toISOString().replace(/\.\d+Z$/, '');
    return [
      'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      `FILE_NAME('${safeName}','${nowIso}',(''),(''),'BIM Tracker Element Exporter','','');`,
      `FILE_SCHEMA(('${escapeStepString(schema || 'IFC4')}'));`,
      'ENDSEC;',
    ].join('\n');
  }

  if (!fileName) return headerText;
  const safeName = escapeStepString(fileName);
  return headerText.replace(
    /(FILE_NAME\s*\(\s*)'(?:''|[^'])*'(\s*,)/i,
    `$1'${safeName}'$2`,
  );
}

/**
 * Produces a deterministic, cross-platform filesystem-safe `.ifc` filename for
 * an individual exported element (R10).
 */
export function elementIfcFileName({
  expressId,
  elementTag = '',
  name = '',
  ifcType = 'IfcElement',
  usedNames = null,
} = {}) {
  const idNum = Number(expressId);
  const rawBase = String(elementTag || '').trim() || String(name || '').trim() || String(ifcType || 'IfcElement').trim();
  let sanitized = rawBase
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');

  if (!sanitized) sanitized = 'IfcElement';
  if (sanitized.length > 60) {
    sanitized = sanitized.slice(0, 60).replace(/[._-]+$/g, '') || 'IfcElement';
  }

  const suffix = Number.isFinite(idNum) ? `_${idNum}` : '';
  let candidate = `${sanitized}${suffix}.ifc`;

  if (usedNames instanceof Set) {
    const baseStem = `${sanitized}${suffix}`;
    let counter = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${baseStem}_${counter}.ifc`;
      counter += 1;
    }
    usedNames.add(candidate.toLowerCase());
  }

  return candidate;
}

/**
 * Extracts a single standalone, schema-valid `.ifc` STEP file for `targetExpressId`
 * preserving all native properties, parent container properties, materials,
 * styles, geometry, units, and spatial/coordinate context (R1-R8).
 */
export function sliceElementToIfc(graphOrSource, targetExpressId, options = {}) {
  const graph = graphOrSource && graphOrSource.entities instanceof Map
    ? graphOrSource
    : parseStepGraph(graphOrSource);

  const targetId = Number(targetExpressId);
  const targetEntity = graph.entities.get(targetId);
  if (!targetEntity) {
    throw new Error(`Element ExpressID #${targetId} was not found in the source IFC.`);
  }

  const includeParentContainers = options.includeParentContainers !== false;
  const includeStyles = options.includeStyles !== false;

  const includedIds = new Set();
  const relationIds = new Set(); // Prunable relation IDs (we don't walk their sibling refs)
  const forwardQueue = [];

  const enqueueForward = (id) => {
    if (!graph.entities.has(id) || includedIds.has(id)) return;
    includedIds.add(id);
    forwardQueue.push(id);
  };

  // 1. Seed project skeleton + target element
  for (const projId of graph.projectIds) enqueueForward(projId);
  enqueueForward(targetId);

  // 2. Walk UP ancestors (spatial structure + Revizto parent IfcRelAggregates)
  const propertyOwnerIds = new Set([targetId]);
  const ancestorQueue = [targetId];
  const visitedAncestors = new Set([targetId]);

  while (ancestorQueue.length > 0) {
    const currId = ancestorQueue.shift();

    // Spatial containment (IfcRelContainedInSpatialStructure)
    for (const relId of graph.containedIn.get(currId) || []) {
      relationIds.add(relId);
      const structureId = graph.relStructure.get(relId);
      if (structureId !== undefined) {
        enqueueForward(structureId);
        if (!visitedAncestors.has(structureId)) {
          visitedAncestors.add(structureId);
          ancestorQueue.push(structureId);
        }
      }
    }

    // Aggregation parent (IfcRelAggregates: Project->Site->Building->Storey AND Revizto parent containers)
    for (const relId of graph.parentAggregates.get(currId) || []) {
      const parentId = graph.relParent.get(relId);
      if (parentId === undefined) continue;
      const parentEntity = graph.entities.get(parentId);
      const isSpatialParent = parentEntity ? SPATIAL_TYPES.has(parentEntity.type) : false;

      if (isSpatialParent || includeParentContainers) {
        relationIds.add(relId);
        enqueueForward(parentId);
        if (!isSpatialParent) {
          // Non-spatial parent assembly/container (e.g. Revizto parent holding Revit Family/Type Psets)
          propertyOwnerIds.add(parentId);
        }
        if (!visitedAncestors.has(parentId)) {
          visitedAncestors.add(parentId);
          ancestorQueue.push(parentId);
        }
      }
    }
  }

  // 3. Attach reverse property/type/material/classification/void relations for target + non-spatial parents
  const attachRelationsForOwner = (ownerId) => {
    for (const relId of graph.definedByProps.get(ownerId) || []) {
      relationIds.add(relId);
      const rel = graph.entities.get(relId);
      if (rel) {
        const args = splitTopLevelStepArgs(decodeSlice(graph.bytes, rel.argsStart, rel.argsEnd));
        // Forward-follow ownerHistory (arg 1) and RelatingPropertyDefinition (arg 5), never siblings in arg 4
        if (args[1]) extractRefsFromText(args[1]).forEach(enqueueForward);
        if (args[5]) extractRefsFromText(args[5]).forEach(enqueueForward);
      }
    }
    for (const relId of graph.definedByType.get(ownerId) || []) {
      relationIds.add(relId);
      const rel = graph.entities.get(relId);
      if (rel) {
        const args = splitTopLevelStepArgs(decodeSlice(graph.bytes, rel.argsStart, rel.argsEnd));
        if (args[1]) extractRefsFromText(args[1]).forEach(enqueueForward);
        if (args[5]) extractRefsFromText(args[5]).forEach(enqueueForward);
      }
    }
    for (const relId of graph.associatedMaterial.get(ownerId) || []) {
      relationIds.add(relId);
      const rel = graph.entities.get(relId);
      if (rel) {
        const args = splitTopLevelStepArgs(decodeSlice(graph.bytes, rel.argsStart, rel.argsEnd));
        if (args[1]) extractRefsFromText(args[1]).forEach(enqueueForward);
        if (args[5]) extractRefsFromText(args[5]).forEach(enqueueForward);
      }
    }
    for (const relId of graph.associatedClassification.get(ownerId) || []) {
      relationIds.add(relId);
      const rel = graph.entities.get(relId);
      if (rel) {
        const args = splitTopLevelStepArgs(decodeSlice(graph.bytes, rel.argsStart, rel.argsEnd));
        if (args[1]) extractRefsFromText(args[1]).forEach(enqueueForward);
        if (args[5]) extractRefsFromText(args[5]).forEach(enqueueForward);
      }
    }
    for (const relId of graph.voidsByElement.get(ownerId) || []) {
      enqueueForward(relId);
    }
  };

  for (const ownerId of propertyOwnerIds) {
    attachRelationsForOwner(ownerId);
  }

  // Also follow OwnerHistory (arg 1) on collected spatial/aggregation relations
  for (const relId of relationIds) {
    const rel = graph.entities.get(relId);
    if (!rel) continue;
    const args = splitTopLevelStepArgs(decodeSlice(graph.bytes, rel.argsStart, rel.argsEnd));
    if (args[1]) extractRefsFromText(args[1]).forEach(enqueueForward);
  }

  // 4. Full forward reference closure + inverse IfcStyledItem & IfcMapConversion attachment
  const drainForwardQueue = () => {
    while (forwardQueue.length > 0) {
      const id = forwardQueue.shift();
      const entity = graph.entities.get(id);
      if (!entity) continue;

      for (const refId of entity.refs) {
        enqueueForward(refId);
      }

      // Preserve georeferencing (IfcMapConversion) linked inversely to geometric context
      const ops = graph.coordinateOps.get(id);
      if (ops) {
        for (const opId of ops) enqueueForward(opId);
      }

      // Preserve visual colors/styles (IfcStyledItem) linked inversely to geometry items
      if (includeStyles) {
        const styles = graph.styledBy.get(id);
        if (styles) {
          for (const styleId of styles) enqueueForward(styleId);
        }
      }
    }
  };

  drainForwardQueue();

  // Combine final entity ID set (forward closure + kept relations)
  for (const relId of relationIds) includedIds.add(relId);

  // Extract metadata of the target element (GlobalId = arg 0, Name = arg 2)
  const targetArgs = splitTopLevelStepArgs(decodeSlice(graph.bytes, targetEntity.argsStart, targetEntity.argsEnd));
  const globalId = targetArgs.length > 0 ? parseStepStringLiteral(targetArgs[0]) : '';
  const name = targetArgs.length > 2 ? parseStepStringLiteral(targetArgs[2]) : '';

  const sortedIds = Array.from(includedIds).sort((a, b) => a - b);
  const dataLines = [];
  for (const id of sortedIds) {
    const entity = graph.entities.get(id);
    if (!entity) continue;
    const rendered = renderEntityForSlice(graph, entity, includedIds);
    if (rendered !== null) dataLines.push(rendered);
  }

  const header = buildUpdatedHeader(graph.headerText, options.fileName, graph.schema);
  const text = `ISO-10303-21;\n${header}\nDATA;\n${dataLines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;

  return {
    bytes: TEXT_ENCODER.encode(text),
    text,
    expressId: targetId,
    globalId,
    ifcType: targetEntity.type,
    name,
    entityCount: dataLines.length,
    includedIds: sortedIds,
    schema: graph.schema,
  };
}

/**
 * Slices an array of ExpressIDs from a single source IFC into individual
 * standalone `.ifc` buffers plus a `manifest` summary (parsing the source once).
 */
export function sliceElementsToIndividualIfcs(sourceBytes, targetExpressIds = [], options = {}) {
  const graph = parseStepGraph(sourceBytes);
  const usedNames = new Set();
  const seenIds = new Set();
  const files = [];
  const skipped = [];
  const metadataById = options.elementMetadataById instanceof Map ? options.elementMetadataById : null;

  for (const rawId of targetExpressIds) {
    const expressId = Number(rawId);
    if (!Number.isFinite(expressId) || seenIds.has(expressId)) continue;
    seenIds.add(expressId);

    const entity = graph.entities.get(expressId);
    if (!entity) {
      skipped.push({ expressId, reason: `ExpressID #${expressId} not found in source IFC.` });
      continue;
    }

    const meta = metadataById?.get(expressId) || {};
    const entityArgs = splitTopLevelStepArgs(decodeSlice(graph.bytes, entity.argsStart, entity.argsEnd));
    const parsedName = entityArgs.length > 2 ? parseStepStringLiteral(entityArgs[2]) : '';

    const fileName = elementIfcFileName({
      expressId,
      elementTag: meta.elementTag || meta.componentId || '',
      name: meta.name || parsedName,
      ifcType: entity.type,
      usedNames,
    });

    const sliced = sliceElementToIfc(graph, expressId, {
      ...options,
      fileName,
    });

    files.push({
      fileName,
      bytes: sliced.bytes,
      expressId: sliced.expressId,
      globalId: sliced.globalId,
      ifcType: sliced.ifcType,
      name: sliced.name,
      elementTag: meta.elementTag || meta.componentId || '',
      entityCount: sliced.entityCount,
      schema: sliced.schema,
    });
  }

  const manifest = {
    format: 'bim-tracker-ifc-element-export/v1',
    exportedAt: new Date().toISOString(),
    sourceModel: options.sourceModelName || '',
    schema: graph.schema,
    exportedCount: files.length,
    skippedCount: skipped.length,
    elements: files.map((f) => ({
      file: f.fileName,
      expressId: f.expressId,
      globalId: f.globalId,
      ifcType: f.ifcType,
      name: f.name,
      elementTag: f.elementTag,
      entityCount: f.entityCount,
      byteLength: f.bytes.byteLength,
    })),
    skipped,
  };

  return { files, skipped, manifest };
}
