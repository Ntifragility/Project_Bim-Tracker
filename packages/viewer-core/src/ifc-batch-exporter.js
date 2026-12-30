// packages/viewer-core/src/ifc-batch-exporter.js
// Reusable, product-agnostic single-pass IFC STEP indexer and batch exporter.
// - Indexes the IFC once in O(file_size) with zero full-file regex replacement loops.
// - Copy-on-write protects shared IFCPROPERTYSETs and shared IFCPROPERTYSINGLEVALUEs.
// - Protects geometry, GlobalIds, and unrelated properties.
// - Assembles the modified IFC in one linear pass.

const IFC_GUID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) return globalThis.crypto.getRandomValues(bytes);
  for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}

export function createStepGuid() {
  let value = 0n;
  for (const byte of randomBytes(16)) value = (value << 8n) | BigInt(byte);
  let encoded = '';
  for (let i = 0; i < 22; i += 1) {
    encoded = IFC_GUID_ALPHABET[Number(value & 63n)] + encoded;
    value >>= 6n;
  }
  return encoded;
}

export function escapeStepText(value) {
  return String(value).replaceAll("'", "''");
}

export function unescapeStepText(value) {
  return String(value).replaceAll("''", "'");
}

export function splitStepArgs(value) {
  const result = [];
  let current = '';
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "'") {
      current += ch;
      if (quoted && value[i + 1] === "'") {
        current += value[i + 1];
        i += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (!quoted) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (ch === ',' && depth === 0) {
        result.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  result.push(current.trim());
  return result;
}

function unquoteStepArg(arg) {
  const m = /^'((?:''|[^'])*)'$/.exec(String(arg ?? '').trim());
  return m ? unescapeStepText(m[1]) : null;
}

function parseRefList(listArg) {
  const out = [];
  const str = String(listArg ?? '');
  const re = /#(\d+)/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    out.push(Number(m[1]));
  }
  return out;
}

const NON_ELEMENT_TYPE_RE = /^IFC(?:PROPERTY\w*|REL\w+|PRESENTATIONLAYER\w*|TRIANGULATEDFACESET|POLYGONALFACESET|ELEMENTQUANTITY|QUANTITY\w+)$/;

/**
 * Single-pass STEP indexer. Scans the IFC text once and records exact character spans
 * for every entity plus property-set/relation/single-value tables and reference counts.
 */
export function indexIfcStepOnce(sourceText, { onProgress = null, checkCancelled = null } = {}) {
  const len = sourceText.length;
  const entities = new Map(); // id -> { id, type, start, end, argsStart, argsEnd }
  const propertySets = new Map(); // psetId -> { id, name, propIds, psetGuid, ownerHist, desc }
  const singleValues = new Map(); // propId -> { id, name, value, valueType, desc, unit }
  const relations = new Map(); // relId -> { id, guid, ownerHist, name, desc, targetIds, psetId }
  const propRefCount = new Map(); // propId -> count of referencing IFCPROPERTYSETs
  const nonElementTargets = new Set();

  let maxId = 0;
  let pos = 0;
  let lastProgressPct = -1;

  while (pos < len) {
    // Skip leading whitespace/newlines
    while (pos < len && (sourceText.charCodeAt(pos) <= 32)) pos += 1;
    if (pos >= len) break;

    // Skip /* ... */ block comments
    if (sourceText.charCodeAt(pos) === 47 && sourceText.charCodeAt(pos + 1) === 42) {
      const endComment = sourceText.indexOf('*/', pos + 2);
      pos = endComment >= 0 ? endComment + 2 : len;
      continue;
    }

    const lineStart = pos;
    if (sourceText.charCodeAt(pos) !== 35 /* '#' */) {
      const nl = sourceText.indexOf('\n', pos);
      pos = nl >= 0 ? nl + 1 : len;
      continue;
    }

    // Parse #digits
    let p = pos + 1;
    while (p < len) {
      const c = sourceText.charCodeAt(p);
      if (c >= 48 && c <= 57) p += 1;
      else break;
    }
    if (p === pos + 1) {
      const nl = sourceText.indexOf('\n', pos);
      pos = nl >= 0 ? nl + 1 : len;
      continue;
    }
    const id = Number(sourceText.slice(pos + 1, p));

    // Skip spaces to '='
    while (p < len && sourceText.charCodeAt(p) <= 32) p += 1;
    if (sourceText.charCodeAt(p) !== 61 /* '=' */) {
      const nl = sourceText.indexOf('\n', pos);
      pos = nl >= 0 ? nl + 1 : len;
      continue;
    }
    p += 1;
    while (p < len && sourceText.charCodeAt(p) <= 32) p += 1;

    // Parse entity TYPE name
    const typeStart = p;
    while (p < len) {
      const c = sourceText.charCodeAt(p);
      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95) p += 1;
      else break;
    }
    const type = sourceText.slice(typeStart, p).toUpperCase();
    while (p < len && sourceText.charCodeAt(p) <= 32) p += 1;
    if (sourceText.charCodeAt(p) !== 40 /* '(' */) {
      const nl = sourceText.indexOf('\n', pos);
      pos = nl >= 0 ? nl + 1 : len;
      continue;
    }
    const argsStart = p + 1;

    // Scan to closing ');' respecting single-quoted STEP strings ('' escape)
    let quoted = false;
    let semiPos = -1;
    let lastParen = -1;
    for (let q = argsStart; q < len; q += 1) {
      const c = sourceText.charCodeAt(q);
      if (c === 39 /* "'" */) {
        if (quoted && sourceText.charCodeAt(q + 1) === 39) {
          q += 1;
        } else {
          quoted = !quoted;
        }
        continue;
      }
      if (!quoted) {
        if (c === 41 /* ')' */) lastParen = q;
        else if (c === 59 /* ';' */) {
          semiPos = q;
          break;
        }
      }
    }

    if (semiPos < 0 || lastParen < argsStart) {
      pos = len;
      break;
    }

    const stmtEnd = semiPos + 1;
    pos = stmtEnd;

    if (id > maxId) maxId = id;
    entities.set(id, { id, type, start: lineStart, end: stmtEnd, argsStart, argsEnd: lastParen });

    if (NON_ELEMENT_TYPE_RE.test(type)) {
      nonElementTargets.add(id);
    }

    if (type === 'IFCPROPERTYSET') {
      const args = splitStepArgs(sourceText.slice(argsStart, lastParen));
      const name = unquoteStepArg(args[2]);
      if (name !== null && args.length >= 5) {
        const propIds = parseRefList(args[4]);
        propertySets.set(id, {
          id,
          guid: args[0],
          ownerHist: args[1],
          name,
          desc: args[3],
          propIds,
        });
        for (const pid of propIds) {
          propRefCount.set(pid, (propRefCount.get(pid) || 0) + 1);
        }
      }
    } else if (type === 'IFCPROPERTYSINGLEVALUE') {
      const args = splitStepArgs(sourceText.slice(argsStart, lastParen));
      const name = unquoteStepArg(args[0]);
      if (name !== null && args.length >= 3) {
        const valExpr = args[2] || '';
        const typedMatch = /^([A-Z0-9_]+)\(\s*'((?:''|[^'])*)'\s*\)$/i.exec(valExpr);
        const valueType = typedMatch ? typedMatch[1].toUpperCase() : 'IFCLABEL';
        const value = typedMatch ? unescapeStepText(typedMatch[2]) : '';
        singleValues.set(id, {
          id,
          name,
          desc: args[1] ?? '$',
          valueType,
          value,
          rawValueExpr: valExpr,
          unit: args[3] ?? '$',
        });
      }
    } else if (type === 'IFCRELDEFINESBYPROPERTIES') {
      const args = splitStepArgs(sourceText.slice(argsStart, lastParen));
      if (args.length >= 6) {
        const targetIds = parseRefList(args[4]);
        const psetMatch = /^#(\d+)$/.exec(args[5] || '');
        if (psetMatch) {
          relations.set(id, {
            id,
            guid: args[0],
            ownerHist: args[1],
            name: args[2],
            desc: args[3],
            targetIds,
            psetId: Number(psetMatch[1]),
          });
        }
      }
    }

    if (onProgress) {
      const pct = Math.min(45, Math.floor((pos / len) * 45));
      if (pct >= lastProgressPct + 5) {
        lastProgressPct = pct;
        checkCancelled?.();
        onProgress({ stage: 'indexing', percent: pct });
      }
    }
  }

  // Locate DATA section terminator
  const termMatch = /ENDSEC\s*;\s*END-ISO-10303-21\s*;\s*$/i.exec(sourceText);
  if (!termMatch) {
    throw new Error('The IFC DATA section terminator was not found.');
  }

  // Build element -> Map<UPPER_PSET_NAME, { psetId, relId }>
  const elementToPsets = new Map();
  for (const rel of relations.values()) {
    const pset = propertySets.get(rel.psetId);
    if (!pset) continue;
    const upperName = pset.name.toUpperCase();
    for (const targetId of rel.targetIds) {
      if (nonElementTargets.has(targetId)) continue;
      if (!elementToPsets.has(targetId)) elementToPsets.set(targetId, new Map());
      elementToPsets.get(targetId).set(upperName, { psetId: rel.psetId, relId: rel.id });
    }
  }

  return {
    entities,
    propertySets,
    singleValues,
    relations,
    propRefCount,
    elementToPsets,
    maxId,
    dataEndIndex: termMatch.index,
  };
}

/**
 * Assembles the final IFC text in ONE linear pass over the original string.
 */
export function assembleIfcSinglePass(
  sourceText,
  entities,
  replacements,
  appendedLines,
  dataEndIndex,
  commentBanner = '/* BIM Tracker batch IFC edits */',
) {
  const spans = [];
  for (const [id, replacementText] of replacements.entries()) {
    const ent = entities.get(id);
    if (!ent) continue;
    spans.push({ start: ent.start, end: ent.end, text: replacementText });
  }
  spans.sort((a, b) => a.start - b.start);

  const parts = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    if (span.start > cursor) parts.push(sourceText.slice(cursor, span.start));
    parts.push(span.text);
    cursor = span.end;
  }

  if (appendedLines.length > 0) {
    const beforeTerm = sourceText.slice(cursor, dataEndIndex).replace(/\s*$/, '');
    parts.push(beforeTerm);
    parts.push(`\r\n${commentBanner}\r\n${appendedLines.join('\r\n')}\r\n`);
    parts.push(sourceText.slice(dataEndIndex));
  } else {
    parts.push(sourceText.slice(cursor));
  }

  return parts.join('');
}

/**
 * Applies a batch of generic property-set and native-tag operations in a single pass.
 * Protects shared property sets & shared single-value entities via copy-on-write,
 * preserves geometry, GlobalIds, and unrelated properties.
 *
 * Operation shapes:
 * - {
 *     kind: 'upsert-pset',
 *     localId: number,
 *     propertySetName: string,
 *     properties: Array<{
 *       name: string,
 *       value: string,
 *       valueType?: string,
 *       alwaysCreate?: boolean,
 *       legacyAliases?: string[],     // e.g. ['ElementTag'] -> renamed/removed when canonical written
 *     }>,
 *     removeAliases?: string[],
 *     nativeTag?: { value: string, mode: 'set' | 'clear-if-matches', matchValue?: string, allowedTypes: Set<string> | string[] }
 *   }
 */
export function applyIfcBatchOperations(
  sourceBytes,
  operations = [],
  {
    commentBanner = '/* BIM Tracker tray-system assignments */',
    onProgress = null,
    checkCancelled = null,
  } = {},
) {
  const sourceText =
    typeof sourceBytes === 'string'
      ? sourceBytes
      : new TextDecoder('utf-8').decode(sourceBytes instanceof Uint8Array ? sourceBytes : new Uint8Array(sourceBytes));

  onProgress?.({ stage: 'indexing', percent: 0 });
  const index = indexIfcStepOnce(sourceText, { onProgress, checkCancelled });
  checkCancelled?.();

  let nextId = index.maxId + 1;
  const replacements = new Map(); // entityId -> full replacement line
  const appendedLines = [];
  const applied = [];
  const skipped = [];

  // Track relations whose targetIds are modified by copy-on-write splits
  const mutableRelTargets = new Map(); // relId -> number[]
  const getRelTargets = (relId) => {
    if (!mutableRelTargets.has(relId)) {
      const rel = index.relations.get(relId);
      mutableRelTargets.set(relId, rel ? rel.targetIds.slice() : []);
    }
    return mutableRelTargets.get(relId);
  };

  // Track property sets whose propIds list is mutated
  const mutablePsetPropIds = new Map(); // psetId -> number[]
  const getPsetPropIds = (psetId) => {
    if (!mutablePsetPropIds.has(psetId)) {
      const pset = index.propertySets.get(psetId);
      mutablePsetPropIds.set(psetId, pset ? pset.propIds.slice() : []);
    }
    return mutablePsetPropIds.get(psetId);
  };

  const formatSingleValueLine = (id, name, value, valueType = 'IFCLABEL', desc = '$', unit = '$') =>
    `#${id}=IFCPROPERTYSINGLEVALUE('${escapeStepText(name)}',${desc},${valueType}('${escapeStepText(value)}'),${unit});`;

  const formatPsetLine = (pset, propIds) =>
    `#${pset.id}=IFCPROPERTYSET(${pset.guid},${pset.ownerHist},'${escapeStepText(pset.name)}',${pset.desc},(${propIds.map((pid) => `#${pid}`).join(',')}));`;

  const formatRelLine = (rel, targetIds) =>
    `#${rel.id}=IFCRELDEFINESBYPROPERTIES(${rel.guid},${rel.ownerHist},${rel.name},${rel.desc},(${targetIds.map((tid) => `#${tid}`).join(',')}),#${rel.psetId});`;

  const totalOps = operations.length;
  for (let opIdx = 0; opIdx < totalOps; opIdx += 1) {
    if (opIdx % 50 === 0) {
      checkCancelled?.();
      if (onProgress && totalOps > 0) {
        onProgress({ stage: 'patching', percent: 45 + Math.floor((opIdx / totalOps) * 40) });
      }
    }

    const op = operations[opIdx];
    const localId = Number(op?.localId);
    const entity = Number.isInteger(localId) ? index.entities.get(localId) : null;
    if (!entity) {
      skipped.push({ operation: op, reason: 'element-not-found-in-source-ifc' });
      continue;
    }

    const psetName = String(op.propertySetName || 'CCP_TRAY_SYSTEM');
    const upperPsetName = psetName.toUpperCase();
    const existingLink = index.elementToPsets.get(localId)?.get(upperPsetName) || null;

    let action = 'created';
    if (existingLink) {
      const rel = index.relations.get(existingLink.relId);
      const pset = index.propertySets.get(existingLink.psetId);
      const currentTargets = rel ? getRelTargets(rel.id) : [];

      if (rel && pset && currentTargets.length > 1) {
        // COPY-ON-WRITE: Pset is shared with other elements!
        // Remove localId from the shared relation and create a dedicated cloned pset for localId.
        const remaining = currentTargets.filter((tid) => tid !== localId);
        mutableRelTargets.set(rel.id, remaining);
        replacements.set(rel.id, formatRelLine(rel, remaining));

        // Build cloned properties starting from existing pset's values, then applying op.properties
        const byLower = new Map();
        for (const pid of pset.propIds) {
          const sv = index.singleValues.get(pid);
          if (sv) byLower.set(sv.name.toLowerCase(), { name: sv.name, value: sv.value, valueType: sv.valueType, desc: sv.desc, unit: sv.unit });
        }
        const removeAliasSet = new Set((op.removeAliases || []).map((a) => a.toLowerCase()));
        for (const a of removeAliasSet) byLower.delete(a);

        for (const prop of op.properties || []) {
          for (const alias of prop.legacyAliases || []) byLower.delete(alias.toLowerCase());
          const lower = prop.name.toLowerCase();
          if (prop.value || prop.alwaysCreate || byLower.has(lower)) {
            const prev = byLower.get(lower);
            byLower.set(lower, {
              name: prop.name,
              value: prop.value,
              valueType: prop.valueType || prev?.valueType || 'IFCLABEL',
              desc: prev?.desc || '$',
              unit: prev?.unit || '$',
            });
          }
        }

        const newPropIds = [];
        for (const entry of byLower.values()) {
          const newPid = nextId++;
          appendedLines.push(formatSingleValueLine(newPid, entry.name, entry.value, entry.valueType, entry.desc, entry.unit));
          newPropIds.push(newPid);
        }
        const newPsetId = nextId++;
        const newRelId = nextId++;
        appendedLines.push(
          `#${newPsetId}=IFCPROPERTYSET('${createStepGuid()}',$,'${escapeStepText(psetName)}',$,(${newPropIds.map((pid) => `#${pid}`).join(',')}));`,
          `#${newRelId}=IFCRELDEFINESBYPROPERTIES('${createStepGuid()}',$,$,$,(#${localId}),#${newPsetId});`,
        );
        action = op.actionHint || 'updated';
      } else if (pset) {
        // Element-owned pset: update in place (still copy-on-write any shared IFCPROPERTYSINGLEVALUE!)
        const propIds = getPsetPropIds(pset.id);
        let psetDirty = false;

        const findPropIdByLower = (lowerName) =>
          propIds.find((pid) => {
            const sv = index.singleValues.get(pid);
            return sv && sv.name.toLowerCase() === lowerName;
          });

        for (const prop of op.properties || []) {
          const lower = prop.name.toLowerCase();
          let targetPid = findPropIdByLower(lower);

          // Check legacy aliases if canonical property does not exist yet
          const legacyPids = (prop.legacyAliases || [])
            .map((a) => findPropIdByLower(a.toLowerCase()))
            .filter(Boolean);

          if (targetPid) {
            const sv = index.singleValues.get(targetPid);
            const isSharedSv = (index.propRefCount.get(targetPid) || 1) > 1;
            if (isSharedSv) {
              const newPid = nextId++;
              appendedLines.push(formatSingleValueLine(newPid, prop.name, prop.value, prop.valueType || 'IFCLABEL', sv.desc, sv.unit));
              const idx = propIds.indexOf(targetPid);
              if (idx >= 0) propIds[idx] = newPid;
              psetDirty = true;
            } else {
              replacements.set(targetPid, formatSingleValueLine(targetPid, prop.name, prop.value, prop.valueType || 'IFCLABEL', sv.desc, sv.unit));
              sv.value = prop.value;
            }
            // Remove any duplicate legacy alias references from this pset
            for (const lpid of legacyPids) {
              const lidx = propIds.indexOf(lpid);
              if (lidx >= 0) {
                propIds.splice(lidx, 1);
                psetDirty = true;
              }
            }
          } else if (legacyPids.length > 0) {
            const firstLegacyPid = legacyPids[0];
            const sv = index.singleValues.get(firstLegacyPid);
            const isSharedSv = (index.propRefCount.get(firstLegacyPid) || 1) > 1;
            if (isSharedSv) {
              const newPid = nextId++;
              appendedLines.push(formatSingleValueLine(newPid, prop.name, prop.value, prop.valueType || 'IFCLABEL', sv.desc, sv.unit));
              const idx = propIds.indexOf(firstLegacyPid);
              if (idx >= 0) propIds[idx] = newPid;
              psetDirty = true;
            } else {
              replacements.set(firstLegacyPid, formatSingleValueLine(firstLegacyPid, prop.name, prop.value, prop.valueType || 'IFCLABEL', sv.desc, sv.unit));
              sv.name = prop.name;
              sv.value = prop.value;
            }
            for (const extraPid of legacyPids.slice(1)) {
              const eidx = propIds.indexOf(extraPid);
              if (eidx >= 0) {
                propIds.splice(eidx, 1);
                psetDirty = true;
              }
            }
          } else if (prop.value || prop.alwaysCreate) {
            const newPid = nextId++;
            appendedLines.push(formatSingleValueLine(newPid, prop.name, prop.value, prop.valueType || 'IFCLABEL'));
            propIds.push(newPid);
            psetDirty = true;
          }
        }

        if (psetDirty) {
          replacements.set(pset.id, formatPsetLine(pset, propIds));
        }
        action = op.actionHint || 'updated';
      }
    } else {
      // Create brand-new element-owned property set
      const newPropIds = [];
      for (const prop of op.properties || []) {
        if (!prop.value && !prop.alwaysCreate) continue;
        const newPid = nextId++;
        appendedLines.push(formatSingleValueLine(newPid, prop.name, prop.value, prop.valueType || 'IFCLABEL'));
        newPropIds.push(newPid);
      }
      if (newPropIds.length > 0) {
        const newPsetId = nextId++;
        const newRelId = nextId++;
        appendedLines.push(
          `#${newPsetId}=IFCPROPERTYSET('${createStepGuid()}',$,'${escapeStepText(psetName)}',$,(${newPropIds.map((pid) => `#${pid}`).join(',')}));`,
          `#${newRelId}=IFCRELDEFINESBYPROPERTIES('${createStepGuid()}',$,$,$,(#${localId}),#${newPsetId});`,
        );
      }
      action = 'created';
    }

    // Optional native Tag attribute (arg index 7 on allowed IFC product entities; never touches GlobalId at arg 0!)
    let nativeTagUpdated = false;
    if (op.nativeTag) {
      const allowed = op.nativeTag.allowedTypes instanceof Set
        ? op.nativeTag.allowedTypes
        : new Set(op.nativeTag.allowedTypes || []);
      if (allowed.has(entity.type)) {
        const rawArgs = sourceText.slice(entity.argsStart, entity.argsEnd);
        const args = splitStepArgs(rawArgs);
        if (args.length >= 8) {
          const currentNative = unquoteStepArg(args[7]) ?? '';
          if (op.nativeTag.mode === 'clear-if-matches') {
            if (op.nativeTag.matchValue && currentNative === op.nativeTag.matchValue) {
              args[7] = "''";
              const prefix = sourceText.slice(entity.start, entity.argsStart);
              const suffix = sourceText.slice(entity.argsEnd, entity.end);
              replacements.set(entity.id, `${prefix}${args.join(',')}${suffix}`);
              nativeTagUpdated = true;
            }
          } else if (op.nativeTag.mode === 'set') {
            args[7] = `'${escapeStepText(op.nativeTag.value)}'`;
            const prefix = sourceText.slice(entity.start, entity.argsStart);
            const suffix = sourceText.slice(entity.argsEnd, entity.end);
            replacements.set(entity.id, `${prefix}${args.join(',')}${suffix}`);
            nativeTagUpdated = true;
          }
        }
      }
    }

    applied.push({
      localId,
      action,
      nativeTagUpdated,
      meta: op.meta || null,
    });
  }

  checkCancelled?.();
  onProgress?.({ stage: 'assembling', percent: 88 });

  if (applied.length === 0) {
    return {
      bytes: sourceBytes instanceof Uint8Array ? sourceBytes : new TextEncoder().encode(sourceText),
      text: sourceText,
      applied,
      skipped,
    };
  }

  const output = assembleIfcSinglePass(
    sourceText,
    index.entities,
    replacements,
    appendedLines,
    index.dataEndIndex,
    commentBanner,
  );
  const bytes = new TextEncoder().encode(output);
  onProgress?.({ stage: 'done', percent: 100 });

  return { bytes, text: output, applied, skipped };
}
