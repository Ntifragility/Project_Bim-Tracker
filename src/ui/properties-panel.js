// IFC element properties inspector for the tray viewer.
//
// Renders the identity header, property sets and quantities of the selected
// element(s), plus the `CCP_TRAY_SYSTEM` tag group synced from the
// assignment state. Extracted verbatim from `src/main.js` (behaviour
// unchanged per R1); assignment lookups arrive via the shared `api` object
// so this module never imports the tagging panel.

import { IFC_TYPE_MAP, getModernIfcTypeName, IFCELEMENTQUANTITY, IFCRELDEFINESBYPROPERTIES } from './ifc-types.js';
import {
  AUTO_SOURCE_REF,
  collectOriginAwareNativeProperties,
  elementKeysToModelIdMap,
  resolveTrayElementDimensionsForOutput,
  summarizeSelectionDimensions,
} from 'viewer-core';
import {
  applyDimensionSourceMapping,
  applyDimensionUnit,
  createDimensionSourceStorage,
  makeDimensionElementKey,
  restoreAndValidateModelDimensionSources,
  serializeModelDimensionSources,
} from '../tagging/dimension-source-store.js';

/**
 * @param {object} ctx app context (`src/ui/context.js`)
 * @param {object} dom DOM handles (`src/ui/dom.js`)
 * @param {object} api shared runtime API populated by feature modules:
 *   getAssignmentForElement(element)
 */
export function initPropertiesPanel(ctx, dom, api) {
  let displayRevision = 0;
  const dimStorage = createDimensionSourceStorage();
  const lastSkippedByDim = { width: [], length: [] };
  if (!(ctx.dimensionSourceMappings instanceof Map)) {
    ctx.dimensionSourceMappings = new Map();
  }

  function startDisplay() {
    const display = ++displayRevision;
    const selection = ctx.selectionRevision;
    return () => display === displayRevision && selection === ctx.selectionRevision;
  }

  function buildFallbackRecordFromGroups({ modelId, expressId, modelName, globalId, groups, rawItem = null }) {
    const key = makeDimensionElementKey(modelId, expressId);
    const indexed = ctx.engine?.modelIndex?.getRecord?.(modelId, Number(expressId)) || null;
    if (indexed && Array.isArray(indexed.nativeProperties) && indexed.nativeProperties.length > 0) {
      return indexed;
    }
    let nativeProperties = [];
    if (rawItem) {
      nativeProperties = collectOriginAwareNativeProperties(rawItem, {
        projectLengthUnit: indexed?.projectLengthUnit || '',
      });
    } else if (groups instanceof Map) {
      for (const group of groups.values()) {
        if (!group?.name) continue;
        const items = Array.isArray(group.originEntries) && group.originEntries.length > 0
          ? group.originEntries
          : Object.entries(group.entries || {}).map(([k, v]) => ({ name: k, value: v, origin: 'Instance' }));
        for (const item of items) {
          const valStr = item.value === null || item.value === undefined ? '' : String(item.value).trim();
          const origin =
            String(item.origin || '').toLowerCase() === 'type'
              ? 'type'
              : String(item.origin || '').toLowerCase() === 'unknown'
                ? 'unknown'
                : 'instance';
          nativeProperties.push({
            origin,
            psetName: group.name,
            propertyName: item.name,
            ifcValueType: '',
            unit: '',
            isQuantity: Boolean(group.isQuantity),
            isBlank: valStr === '' || valStr === '-',
            kind: 'text',
            values: valStr === '' || valStr === '-' ? [] : [{ raw: item.value, display: valStr, kind: 'text', lengthMm: null, numericValue: null }],
          });
        }
      }
    }
    return {
      key,
      modelId: String(modelId),
      modelName: String(modelName || modelId),
      localId: Number(expressId),
      globalId: String(globalId || indexed?.globalId || ''),
      projectLengthUnit: indexed?.projectLengthUnit || '',
      boxSizeM: indexed?.boxSizeM || null,
      dimensionsMm: indexed?.dimensionsMm || null,
      dimensionSource: indexed?.dimensionSource || 'none',
      nativeProperties,
    };
  }

  function persistDimensionSourcesForModelIds(modelIds) {
    for (const mid of modelIds) {
      const entry = api.findLoadedModelEntry?.(mid);
      if (!entry) continue;
      const modelId = entry.model?.modelId || entry.model?.uuid || entry.uuid || mid;
      const byteLength = Number(entry.byteLength || entry.sourceIfcBytes?.byteLength || 0);
      const payload = serializeModelDimensionSources({
        modelId,
        modelName: entry.name || modelId,
        byteLength,
        mappingsMap: ctx.dimensionSourceMappings,
      });
      dimStorage.saveModelMappings(payload);
    }
    api.tagFinder?.refresh?.();
  }

  async function locateDimensionElements(keys = [], reason = 'skipped') {
    const list = Array.isArray(keys) ? keys.filter(Boolean) : [];
    if (list.length === 0) return;
    const modelIdMap = elementKeysToModelIdMap(list);
    const modelIds = Object.keys(modelIdMap);
    if (modelIds.length === 0) return;

    if (list.length === 1 && modelIds.length === 1 && typeof api.selectElementFromUi === 'function') {
      const onlyId = Array.from(modelIdMap[modelIds[0]])[0];
      await api.selectElementFromUi(modelIds[0], Number(onlyId), { zoom: true });
    } else if (ctx.highlighter?.highlightByID) {
      await ctx.highlighter.highlightByID('select', modelIdMap, true, true);
    }
    const label = reason === 'missing' ? 'missing source' : 'skipped';
    api.updateTagAssignmentUi?.(`Located ${list.length} ${label} element${list.length === 1 ? '' : 's'}.`, 'info');
  }

  function buildDimensionSourceRows(targetRecords = []) {
    const records = (targetRecords || []).filter(Boolean);
    const makeRow = (dimension, label) => {
      const summary = summarizeSelectionDimensions(records, dimension, ctx.dimensionSourceMappings);
      const activeSkipped = (lastSkippedByDim[dimension] || []).filter((k) =>
        records.some((r) => (r.key || makeDimensionElementKey(r.modelId, r.localId)) === k),
      );
      return {
        name: label,
        value: summary.resolvedDisplay,
        type: 'dimension-source',
        readonly: true,
        dimensionMeta: {
          ...summary,
          registryValue: records.length === 1 ? api.getRegistryDimension?.(records[0], dimension)?.value : undefined,
          lastSkippedKeys: activeSkipped,
          onSelectUnit(unit) {
            const count = applyDimensionUnit(ctx.dimensionSourceMappings, summary, unit);
            persistDimensionSourcesForModelIds(new Set(records.map(r => r.modelId)));
            api.updateTagAssignmentUi?.(label + ' source unit updated on ' + count + ' of ' + records.length + ' elements.', 'info');
            refreshSelectedPropertiesTag();
          },
          onSelectSource(sourceRef, opts = {}) {
            const availKeys = opts.partial && Array.isArray(opts.availableKeys) ? opts.availableKeys : null;
            const res = applyDimensionSourceMapping(
              ctx.dimensionSourceMappings,
              records,
              dimension,
              sourceRef || AUTO_SOURCE_REF,
              { availableKeys: availKeys },
            );
            lastSkippedByDim[dimension] = Array.isArray(res.skippedKeys) ? res.skippedKeys : [];
            const touchedModels = new Set(records.map((r) => r.modelId).filter(Boolean));
            persistDimensionSourcesForModelIds(touchedModels);
            if (res.skippedKeys.length > 0) {
              api.updateTagAssignmentUi?.(
                `Updated ${label} source on ${res.appliedKeys.length} element${res.appliedKeys.length === 1 ? '' : 's'}; ${res.skippedKeys.length} skipped kept previous mapping.`,
                'info',
              );
            } else {
              api.updateTagAssignmentUi?.(
                `Updated ${label} source on ${res.appliedKeys.length} element${res.appliedKeys.length === 1 ? '' : 's'}.`,
                'success',
              );
            }
            refreshSelectedPropertiesTag();
          },
          onLocateElements(keys, reason) {
            void locateDimensionElements(keys, reason);
          },
        },
      };
    };

    return [makeRow('width', 'Width'), makeRow('length', 'Length')];
  }

  const pendingValidationModelIds = new Set();
  let indexListenerAttached = false;

  function ensureModelIndexValidationListener() {
    if (indexListenerAttached) return;
    const subscribe = ctx.engine?.modelIndex?.onStatusChange || ctx.engine?.modelIndex?.onChange;
    if (typeof subscribe !== 'function') return;
    indexListenerAttached = true;
    subscribe(() => {
      if (pendingValidationModelIds.size === 0) return;
      const status = ctx.engine?.modelIndex?.getStatus?.();
      if (status?.indexing) return;
      for (const mid of Array.from(pendingValidationModelIds)) {
        const entry = api.findLoadedModelEntry?.(mid);
        pendingValidationModelIds.delete(mid);
        if (entry) restoreDimensionSourcesForModel(entry, { fromIndexReady: true });
      }
    });
  }

  function restoreDimensionSourcesForModel(modelEntry, { fromIndexReady = false } = {}) {
    if (!modelEntry?.model) return { restoredCount: 0, missingCount: 0 };
    const modelId = modelEntry.model.modelId || modelEntry.model.uuid || modelEntry.uuid;
    const byteLength = Number(modelEntry.byteLength || modelEntry.sourceIfcBytes?.byteLength || 0);
    const saved = dimStorage.loadModelMappings(modelEntry.name, byteLength);
    const embedded = modelEntry.ifcDimensionSources;
    if (!saved && !embedded?.size) return { restoredCount: 0, missingCount: 0 };

    const allRecords = ctx.engine?.modelIndex?.getRecords?.({ visibleOnly: false }) || [];
    const recordsByLocalId = new Map();
    const globalIdToLocalId = new Map();
    let projectLengthUnit = '';
    for (const rec of allRecords) {
      if (rec?.modelId !== modelId) continue;
      recordsByLocalId.set(Number(rec.localId), rec);
      if (rec.globalId) globalIdToLocalId.set(rec.globalId, Number(rec.localId));
      if (!projectLengthUnit && rec.projectLengthUnit) projectLengthUnit = rec.projectLengthUnit;
    }

    // If model indexing hasn't populated records yet, queue validation for when indexing finishes
    if (saved && !fromIndexReady && recordsByLocalId.size === 0) {
      pendingValidationModelIds.add(modelId);
      ensureModelIndexValidationListener();
    }

    const result = restoreAndValidateModelDimensionSources(saved, {
      modelId,
      recordsByLocalId,
      globalIdToLocalId,
      projectLengthUnit,
    });
    for (const item of result.restoredEntries) {
      if (fromIndexReady && embedded?.has(item.localId)) continue;
      ctx.dimensionSourceMappings.set(item.key, {
        modelId: item.modelId,
        localId: item.localId,
        globalId: item.globalId,
        ...(item.width ? { width: item.width } : {}),
        ...(item.length ? { length: item.length } : {}),
      });
    }
    // Direct IFC relations identify the element even before geometry indexing completes.
    if (!fromIndexReady && embedded) {
      for (const [localId, axes] of embedded) {
        const element = {modelId, localId, globalId: recordsByLocalId.get(localId)?.globalId};
        for (const [axis, ref] of Object.entries(axes)) {
          applyDimensionSourceMapping(ctx.dimensionSourceMappings, [element], axis, ref);
        }
      }
    }
    const missingCount = result.missingWidthKeys.length + result.missingLengthKeys.length;
    if (missingCount > 0) {
      api.updateTagAssignmentUi?.(
        `Restored ${result.restoredEntries.length} dimension source mapping(s); ${missingCount} mapped source(s) are missing and left blank.`,
        'warning',
      );
    }
    refreshSelectedPropertiesTag();
    api.tagFinder?.refresh?.();
    return { restoredCount: result.restoredEntries.length, missingCount };
  }

  function clearDimensionSourcesForModel(modelId) {
    if (!modelId) return;
    for (const [k, v] of Array.from(ctx.dimensionSourceMappings.entries())) {
      if (v?.modelId === modelId) ctx.dimensionSourceMappings.delete(k);
    }
  }

  function resolveTrayElementDimensions(item) {
    if (!item?.modelId || !Number.isFinite(Number(item.localId))) {
      return { Width: '', Length: '', anchoMm: '', longitudM: '', width: null, length: null };
    }
    const modelId = String(item.modelId);
    const localId = Number(item.localId);
    const key = makeDimensionElementKey(modelId, localId);
    const rec = ctx.engine?.modelIndex?.getRecord?.(modelId, localId) || null;
    if (!rec) {
      return null; // caller can fall back to async IFC read if not indexed
    }
    const mapping = ctx.dimensionSourceMappings.get(key) || null;
    return resolveTrayElementDimensionsForOutput(rec, mapping);
  }

  api.persistDimensionSourcesForModelIds = persistDimensionSourcesForModelIds;
  api.restoreDimensionSourcesForModel = restoreDimensionSourcesForModel;
  api.clearDimensionSourcesForModel = clearDimensionSourcesForModel;
  api.resolveTrayElementDimensions = resolveTrayElementDimensions;

  // Format a property value for display
  function formatPropValue(value) {
    if (value === null || value === undefined) return '-';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (typeof value === 'number') {
      if (Number.isInteger(value)) return String(value);
      return value.toFixed(3);
    }
    if (value === '.T.') return 'Yes';
    if (value === '.F.') return 'No';
    if (value === '.U.') return 'Unknown';
    return String(value);
  }

  function syncRevitPropertiesPalette({
    modelId, expressId,
    typeName,
    name,
    globalId,
    modelName,
    attributes = {},
    groups = new Map(),
    assignment = null,
    existing = null,
    count = 1,
  }) {
    if (!api.propertiesPalette) return;

    let width = null;
    let height = null;
    let length = null;
    let level = null;
    let elevation = null;

    for (const group of groups.values()) {
      for (const [k, v] of Object.entries(group.entries || {})) {
        const keyLower = k.toLowerCase();
        if (!width && (keyLower === 'width' || keyLower === 'nominalwidth' || keyLower === 'overallwidth' || keyLower === 'crosssectionwidth' || keyLower === 'ancho')) {
          width = formatPropValue(v);
        }
        if (!height && (keyLower === 'height' || keyLower === 'nominalheight' || keyLower === 'overallheight' || keyLower === 'crosssectionheight' || keyLower === 'alto' || keyLower === 'altura')) {
          height = formatPropValue(v);
        }
        if (!length && (keyLower === 'length' || keyLower === 'nominallength' || keyLower === 'grosslength' || keyLower === 'longitud' || keyLower === 'largo')) {
          length = formatPropValue(v);
        }
        if (!level && (keyLower.includes('level') || keyLower.includes('storey') || keyLower.includes('story') || keyLower.includes('nivel'))) {
          level = formatPropValue(v);
        }
        if (!elevation && (keyLower.includes('elevation') || keyLower.includes('offset') || keyLower.includes('elevacion'))) {
          elevation = formatPropValue(v);
        }
      }
    }

    const uniqueTag = assignment?.delete
      ? ''
      : (assignment?.elementTag !== undefined ? assignment.elementTag : (existing?.elementTag ?? ''));
    const systemTag = assignment?.delete
      ? ''
      : (assignment?.systemTag ?? existing?.systemTag ?? '');
    const plano = assignment?.plano !== undefined
      ? assignment.plano
      : (existing?.plano || '');
    const rev = assignment?.rev !== undefined
      ? assignment.rev
      : (existing?.rev || '');
    const subTipo = assignment?.subTipo !== undefined
      ? assignment.subTipo
      : (existing?.subTipo || '');
    const escAcc = assignment?.escAcc !== undefined
      ? assignment.escAcc
      : existing?.escAccPropertyId || existing?.escAcc
        ? existing.escAcc
        : uniqueTag.includes('.02.')
          ? 'Accesorio'
          : uniqueTag.includes('.01.')
            ? 'Bandeja'
            : '';
    const tension = assignment?.tension !== undefined
      ? assignment.tension
      : (existing?.tension || '');
    const tipoMaterial = assignment?.tipoMaterial !== undefined
      ? assignment.tipoMaterial
      : (existing?.tipoMaterial || '');

    const parameters = {
      'Constraints': [
        { name: 'Reference Level', value: level || '-', readonly: true },
        { name: 'Elevation', value: elevation || '-', readonly: true },
      ],
      'Dimensions': [
        { name: 'Width', value: width || '-', readonly: true },
        { name: 'Height', value: height || '-', readonly: true },
        { name: 'Length', value: length || '-', readonly: true },
      ],
      'Identity Data': [
        { name: 'Entity', value: typeName || 'IfcElement', readonly: true },
        { name: 'Name', value: formatPropValue(name), readonly: true },
        { name: 'GlobalId', value: globalId || '-', readonly: true },
        { name: 'Express ID', value: String(expressId), readonly: true },
        { name: 'Model', value: modelName || '-', readonly: true },
      ],
    };

    // Include raw IFC Attributes if present
    const attrEntries = Object.entries(attributes || {});
    if (attrEntries.length > 0) {
      parameters['IFC Attributes'] = attrEntries.map(([k, v]) => ({
        name: k,
        value: formatPropValue(v),
        readonly: true,
      }));
    }

    // Forward ALL native IFC Property Sets & Quantities from the model (full Revizto parity).
    // Preserve core Identity Data / Dimensions rows intact first; qualify same-named native rows
    // and multi-origin (Instance vs Type) collisions explicitly so core identifiers are never overwritten.
    for (const group of groups.values()) {
      if (!group?.name || !group.entries) continue;
      if (group.name.trim().toUpperCase() === 'CCP_TRAY_SYSTEM') continue;

      const rawItems = Array.isArray(group.originEntries) && group.originEntries.length > 0
        ? group.originEntries
        : Object.entries(group.entries).map(([k, v]) => ({ name: k, value: v, origin: 'Instance' }));

      // Detect properties present in multiple origins within the same group
      const originsByProp = new Map();
      for (const item of rawItems) {
        const lower = String(item.name || '').toLowerCase();
        if (!originsByProp.has(lower)) originsByProp.set(lower, new Set());
        originsByProp.get(lower).add(item.origin || 'Instance');
      }

      const existingRows = Array.isArray(parameters[group.name])
        ? (group.name === 'Dimensions'
            ? parameters[group.name].filter((r) => r.value !== '-' && r.value !== '')
            : parameters[group.name])
        : null;
      const existingNames = new Set((existingRows || []).map((r) => String(r.name || '').toLowerCase()));

      const nativeRows = rawItems.map((item) => {
        const lower = String(item.name || '').toLowerCase();
        const originLabel = item.origin || 'Instance';
        const hasCoreCollision = existingNames.has(lower);
        const hasMultiOrigin = (originsByProp.get(lower)?.size || 0) > 1;
        let displayName = item.name;
        if (hasCoreCollision) {
          displayName = `${item.name} (Native · ${originLabel})`;
        } else if (hasMultiOrigin) {
          displayName = `${item.name} (${originLabel})`;
        }
        return {
          name: displayName,
          value: formatPropValue(item.value),
          readonly: true,
        };
      });

      if (nativeRows.length > 0) {
        if (existingRows) {
          parameters[group.name] = [...existingRows, ...nativeRows];
        } else {
          parameters[group.name] = nativeRows;
        }
      }
    }

    // Editable engineering group (pinned first & expanded by default, canonical CCP_TRAY_SYSTEM keys only)
    // Plus read-only Width & Length with independent source selectors backed by the unified resolver.
    const targetRecord = buildFallbackRecordFromGroups({
      modelId,
      expressId,
      modelName,
      globalId,
      groups,
    });
    const dimensionRows = buildDimensionSourceRows([targetRecord]);

    parameters['CCP_TRAY_SYSTEM'] = [
      { name: 'CCP_Tag_Unico', value: uniqueTag, type: 'text', readonly: false },
      { name: 'SystemTag', value: systemTag, type: 'text', readonly: false },
      { name: 'Plano', value: plano, type: 'text', readonly: false },
      { name: 'Rev', value: rev, type: 'text', readonly: false },
      { name: 'SubTipo', value: subTipo, type: 'text', readonly: false },
      { name: 'EscAcc', value: escAcc, type: 'text', readonly: false },
      { name: 'Tension', value: tension, type: 'text', readonly: false },
      { name: 'TipoMaterial', value: tipoMaterial, type: 'text', readonly: false },
      ...dimensionRows,
    ];

    const paletteData = {
      id: String(expressId),
      selectionRevision: ctx.selectionRevision,
      editTargets: [{ modelId, localId: Number(expressId), modelName, globalId, name, type: typeName }],
      name: name || `Tray #${expressId}`,
      family: typeName?.includes('Fitting') ? 'Cable Tray Fitting' : 'Cable Tray',
      type: typeName || 'IfcCableTraySegment',
      types: [typeName || 'IfcCableTraySegment', 'IfcCableTrayFitting', 'IfcFlowSegment'],
      count: count || 1,
      filterLabel: `${typeName || 'IfcCableTraySegment'} (${count || 1})`,
      parameters,
    };

    ctx._lastRevitPaletteArgs = {
      modelId, expressId,
      typeName,
      name,
      globalId,
      modelName,
      attributes,
      groups,
      count,
    };
    api.propertiesPalette.setElement(paletteData);
  }

  function refreshSelectedPropertiesTag() {
    if (ctx.multiSelectionElements?.length > 1 && ctx.multiSelectionIndex === -1) {
      void displayCombinedProperties(ctx.multiSelectionElements);
      return;
    }
    if (!ctx.selectedIfcElement || !ctx._lastRevitPaletteArgs) return;
    if (ctx._lastRevitPaletteArgs.modelId !== ctx.selectedIfcElement.modelId) return;
    if (Number(ctx._lastRevitPaletteArgs.expressId) !== Number(ctx.selectedIfcElement.localId)) return;
    const assignment = api.getAssignmentForElement ? api.getAssignmentForElement(ctx.selectedIfcElement) : null;
    const existing = api.findLoadedModelEntry?.(ctx.selectedIfcElement.modelId)?.existingProjectTags?.get(Number(ctx.selectedIfcElement.localId));
    const model = api.findLoadedModelEntry?.(ctx.selectedIfcElement.modelId)?.model;
    if (model) syncProjectTagPropertyGroup(model, ctx.selectedIfcElement.localId);
    syncRevitPropertiesPalette({
      ...ctx._lastRevitPaletteArgs,
      assignment,
      existing,
    });
  }
  api.refreshSelectedPropertiesTag = refreshSelectedPropertiesTag;

  // Render a single property set group (collapsible <details>)
  function renderPsetGroup(name, entries, isQuantity = false) {
    const entryKeys = Object.keys(entries);
    if (entryKeys.length === 0) return;

    const normalizedName = name.trim().toUpperCase();
    if (normalizedName === 'CCP_TRAY_SYSTEM') {
      dom.propPsetsContainer.querySelector(`[data-pset-name="${normalizedName}"]`)?.remove();
    }

    const details = document.createElement('details');
    details.className = `pset-group${isQuantity ? ' quantity-group' : ''}`;
    details.dataset.psetName = normalizedName;

    const summary = document.createElement('summary');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = name;
    const countSpan = document.createElement('span');
    countSpan.className = 'pset-count';
    countSpan.textContent = `${entryKeys.length}`;
    summary.appendChild(nameSpan);
    summary.appendChild(countSpan);

    const propsDiv = document.createElement('div');
    propsDiv.className = 'pset-properties';

    for (const [key, value] of Object.entries(entries)) {
      const row = document.createElement('div');
      row.className = 'prop-row';
      if (!isQuantity && normalizedName !== 'IFC ATTRIBUTES') {
        row.dataset.editableProperty = 'true';
        row.tabIndex = 0;
        row.title = 'Select this property for safe editing';
        const selectForEditing = () => {
          dom.ifcEditPset.value = name;
          dom.ifcEditProperty.value = key;
          dom.ifcEditValue.value = value === null || value === undefined ? '' : String(value);
          dom.ifcEditValue.focus();
          dom.ifcEditValue.select();
          dom.ifcEditStatus.textContent = `Editing ${name}.${key} on element #${ctx.selectedIfcElement?.localId || '-'}.`;
        };
        row.addEventListener('click', selectForEditing);
        row.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            selectForEditing();
          }
        });
      }
      const label = document.createElement('span');
      label.className = 'prop-label';
      label.textContent = key;
      const val = document.createElement('span');
      val.className = 'prop-value';
      const displayVal = formatPropValue(value);
      val.textContent = displayVal;
      val.title = displayVal;
      row.appendChild(label);
      row.appendChild(val);
      propsDiv.appendChild(row);
    }

    details.appendChild(summary);
    details.appendChild(propsDiv);
    if (normalizedName === 'CCP_TRAY_SYSTEM') {
      dom.propPsetsContainer.insertBefore(details, dom.propPsetsContainer.firstChild);
    } else {
      dom.propPsetsContainer.appendChild(details);
    }
  }

  function syncProjectTagPropertyGroup(model, localId) {
    if (!model || !localId) return;
    const element = { modelId: model.modelId || model.uuid, localId: Number(localId) };
    const assignment = api.getAssignmentForElement(element);
    const existing = ctx.loadedModels.find((entry) =>
      entry.model.modelId === element.modelId || entry.model.uuid === element.modelId
    )?.existingProjectTags?.get(element.localId);
    const systemTag = assignment?.delete ? '' : (assignment?.systemTag ?? existing?.systemTag ?? '');
    const sequenceNumber = assignment?.delete ? '' : (assignment?.sequenceNumber ?? existing?.sequenceNumber ?? '');
    const elementTag = assignment?.delete ? '' : (assignment?.elementTag ?? existing?.elementTag ?? '');
    const elementKind = assignment?.delete ? '' : (assignment?.elementKind ?? existing?.elementKind ?? '');
    const typeCode = assignment?.delete ? '' : (assignment?.typeCode ?? existing?.typeCode ?? '');
    const plano = assignment?.plano !== undefined ? assignment.plano : (existing?.plano || '');
    const rev = assignment?.rev !== undefined ? assignment.rev : (existing?.rev || '');
    const subTipo = assignment?.subTipo !== undefined ? assignment.subTipo : (existing?.subTipo || '');
    const escAcc = assignment?.escAcc !== undefined ? assignment.escAcc : (existing?.escAcc || '');
    const tension = assignment?.tension !== undefined ? assignment.tension : (existing?.tension || '');
    const tipoMaterial = assignment?.tipoMaterial !== undefined ? assignment.tipoMaterial : (existing?.tipoMaterial || '');

    if (!systemTag && !elementTag && !plano && !rev && !subTipo && !escAcc && !tension && !tipoMaterial) {
      dom.propPsetsContainer.querySelector('[data-pset-name="CCP_TRAY_SYSTEM"]')?.remove();
      return;
    }
    renderPsetGroup('CCP_TRAY_SYSTEM', {
      SystemTag: systemTag,
      CCP_Tag_Unico: elementTag,
      Plano: plano,
      Rev: rev,
      SubTipo: subTipo,
      EscAcc: escAcc,
      Tension: tension,
      TipoMaterial: tipoMaterial,
      ElementKind: elementKind,
      TypeCode: typeCode,
      SequenceNumber: sequenceNumber,
    });
  }

  // Extract property set entries from an IfcPropertySet or IfcElementQuantity
  async function extractPsetEntries(model, psetProps) {
    const entries = {};

    // IfcPropertySet → HasProperties
    if (psetProps.HasProperties) {
      for (const propRef of psetProps.HasProperties) {
        const propId = propRef.value ?? propRef;
        try {
          const sp = await model.getProperties(propId);
          if (sp && sp.Name) {
            const name = sp.Name.value ?? sp.Name;
            let value = '-';
            if (sp.NominalValue !== undefined && sp.NominalValue !== null) {
              value = sp.NominalValue.value ?? sp.NominalValue;
            }
            entries[name] = value;
          }
        } catch (_) { /* skip */ }
      }
    }

    // IfcElementQuantity → Quantities
    if (psetProps.Quantities) {
      for (const qRef of psetProps.Quantities) {
        const qId = qRef.value ?? qRef;
        try {
          const qp = await model.getProperties(qId);
          if (qp && qp.Name) {
            const name = qp.Name.value ?? qp.Name;
            let value = qp.LengthValue?.value ??
                        qp.AreaValue?.value ??
                        qp.VolumeValue?.value ??
                        qp.CountValue?.value ??
                        qp.WeightValue?.value ??
                        qp.TimeValue?.value ?? '-';
            if (typeof value === 'number') value = Math.round(value * 1000) / 1000;
            entries[name] = value;
          }
        } catch (_) { /* skip */ }
      }
    }

    return entries;
  }

  // Strategy 1: Use IfcRelationsIndexer (fast, indexed lookup)
  async function displayPsetsViaIndexer(model, expressId, current) {
    if (!ctx.indexer) return false;
    try {
      const rels = ctx.indexer.getEntityRelations(model, expressId, 'IsDefinedBy');
      if (!rels || rels.length === 0) return false;

      for (const relExpressId of rels) {
        const psetProps = await model.getProperties(relExpressId);
        if (!psetProps) continue;
        const psetName = psetProps.Name?.value || `PropertySet (${relExpressId})`;
        const isQuantity = psetProps.type === IFCELEMENTQUANTITY;
        const entries = await extractPsetEntries(model, psetProps);
        if (!current()) return;
        renderPsetGroup(psetName, entries, isQuantity);
      }
      return true;
    } catch (e) {
      console.warn('[Props] Indexer lookup failed:', e);
      return false;
    }
  }

  // Strategy 2: Manual traversal of IfcRelDefinesByProperties (fallback)
  async function displayPsetsManual(model, expressId, current) {
    try {
      const allRels = await model.getAllPropertiesOfType(IFCRELDEFINESBYPROPERTIES);
      if (!allRels) return;

      for (const relId in allRels) {
        const rel = allRels[relId];
        if (!rel || !rel.RelatedObjects) continue;

        const relatedIds = Array.isArray(rel.RelatedObjects) ? rel.RelatedObjects : [rel.RelatedObjects];
        const isRelated = relatedIds.some((obj) => Number(obj.value ?? obj) === Number(expressId));
        if (!isRelated) continue;

        const psetRef = rel.RelatingPropertyDefinition;
        if (!psetRef) continue;

        const psetId = psetRef.value ?? psetRef;
        const psetProps = await model.getProperties(psetId);
        if (!psetProps) continue;

        const psetName = psetProps.Name?.value || `PropertySet (${psetId})`;
        const isQuantity = psetProps.type === IFCELEMENTQUANTITY;
        const entries = await extractPsetEntries(model, psetProps);
        if (!current()) return;
        renderPsetGroup(psetName, entries, isQuantity);
      }
    } catch (e) {
      console.warn('[Props] Manual pset retrieval failed:', e);
    }
  }

  function unwrapItemValue(attribute) {
    if (attribute && typeof attribute === 'object' && !Array.isArray(attribute) && 'value' in attribute) {
      return attribute.value;
    }
    return attribute;
  }

  function buildGroupsFromIndexedRecord(indexedRecord) {
    const groups = new Map();
    const nativeList = Array.isArray(indexedRecord?.nativeProperties) ? indexedRecord.nativeProperties : [];
    for (const entry of nativeList) {
      if (!entry?.psetName || !entry?.propertyName) continue;
      if (entry.psetName.trim().toUpperCase() === 'CCP_TRAY_SYSTEM') continue;

      const groupKey = `${entry.isQuantity ? 'quantity' : 'property'}:${entry.psetName}`;
      if (!groups.has(groupKey)) {
        groups.set(groupKey, {
          name: entry.psetName,
          entries: {},
          originEntries: [],
          seenOriginKeys: new Set(),
          isQuantity: Boolean(entry.isQuantity),
        });
      }
      const group = groups.get(groupKey);
      const originLabel =
        entry.origin === 'type' ? 'Type' : entry.origin === 'unknown' ? 'Unknown' : 'Instance';
      const displayVal = entry.isBlank
        ? ''
        : (entry.values || []).map((v) => v.display).join(', ');

      if (originLabel === 'Instance' || !(entry.propertyName in group.entries)) {
        group.entries[entry.propertyName] = displayVal;
      }
      const origKey = `${originLabel}\0${entry.propertyName}\0${displayVal}`;
      if (!group.seenOriginKeys.has(origKey)) {
        group.seenOriginKeys.add(origKey);
        group.originEntries.push({
          name: entry.propertyName,
          value: displayVal,
          origin: originLabel,
          inheritedFromParentId: entry.inheritedFromParentId ?? null,
        });
      }
    }
    return groups;
  }

  async function displayElementPropertiesModern(model, localId, modelName, current) {
    const modelId = model.modelId || model.uuid;
    const results = await model.getItemsData([localId], {
      attributesDefault: true,
      relations: {
        IsDefinedBy: { attributes: true, relations: true },
        IsTypedBy: { attributes: true, relations: true },
        DefinesOccurrence: { attributes: true, relations: true },
        Decomposes: { attributes: true, relations: false },
        ContainedInStructure: { attributes: true, relations: false },
        HasAssociations: { attributes: true, relations: true },
      },
      relationsDefault: { attributes: false, relations: false },
    });
    if (!current()) return;
    const itemData = results?.[0];
    if (!itemData) throw new Error(`No IFC data found for local ID ${localId}.`);

    const name = unwrapItemValue(itemData.Name);
    const globalId = unwrapItemValue(itemData.GlobalId ?? itemData._guid);
    const tag = unwrapItemValue(itemData.Tag);

    dom.propTypeBadge.textContent = getModernIfcTypeName(itemData);
    dom.propName.textContent = formatPropValue(name);
    dom.propName.title = formatPropValue(name);
    dom.propGlobalId.textContent = formatPropValue(globalId);
    dom.propGlobalId.title = formatPropValue(globalId);
    dom.propTag.textContent = formatPropValue(tag);
    dom.propTag.title = formatPropValue(tag);
    dom.propExpressId.textContent = localId;
    dom.propModel.textContent = modelName || '-';
    dom.propModel.title = modelName || '';

    dom.propPsetsContainer.innerHTML = '';

    const attributes = {};
    const relationNames = new Set(['IsDefinedBy', 'DefinesOccurrence', 'Decomposes']);
    for (const [key, rawValue] of Object.entries(itemData)) {
      if (key.startsWith('_') || relationNames.has(key) || Array.isArray(rawValue)) continue;
      const value = unwrapItemValue(rawValue);
      if (value === undefined || value === null || typeof value === 'object') continue;
      if (['Name', 'GlobalId', 'Tag'].includes(key)) continue;
      attributes[key] = value;
    }
    renderPsetGroup('IFC Attributes', attributes);

    // Consume the exact same resolved nativeProperties record as Selection Tree when indexed
    const indexedRecord = ctx.engine?.modelIndex?.getRecord?.(modelId, localId) || null;
    let groups;
    if (indexedRecord && Array.isArray(indexedRecord.nativeProperties) && indexedRecord.nativeProperties.length > 0) {
      groups = buildGroupsFromIndexedRecord(indexedRecord);
      // Also surface parent ElementId alongside child ElementId if distinct
      const parentIds = ctx.engine?.modelIndex?.getParentElementChain?.(modelId, localId) || [];
      for (const pid of parentIds) {
        const pRec = ctx.engine?.modelIndex?.getRecord?.(modelId, pid);
        const pElId = pRec?.nativeProperties?.find((e) => !e.isBlank && e.psetName === 'ElementId' && e.propertyName === 'Value')?.values?.[0]?.display;
        const elGroup = groups.get('property:ElementId');
        if (pElId && elGroup && String(elGroup.entries.Value ?? '') !== String(pElId)) {
          const pk = `Parent\0Value (Parent)\0${pElId}`;
          if (!elGroup.seenOriginKeys.has(pk)) {
            elGroup.seenOriginKeys.add(pk);
            elGroup.originEntries.push({ name: 'Value (Parent)', value: pElId, origin: 'Parent' });
          }
          break;
        }
      }
    } else {
      // Fallback when modelIndex hasn't finished indexing yet: collect child + Decomposes parents
      groups = new Map();
      collectModernPropertySets(itemData, groups);
      const SPATIAL = new Set(['IFCPROJECT', 'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCSPACE']);
      const fallbackParentIds = [];
      if (Array.isArray(itemData.Decomposes)) {
        for (const rel of itemData.Decomposes) {
          const pid = Number(unwrapItemValue(rel?._localId));
          const pcat = String(unwrapItemValue(rel?._category) || '').trim().toUpperCase();
          if (Number.isFinite(pid) && pid > 0 && pid !== Number(localId) && !SPATIAL.has(pcat)) {
            fallbackParentIds.push(pid);
          }
        }
      }
      if (fallbackParentIds.length > 0) {
        try {
          const sortedParentIds = [...new Set(fallbackParentIds)].sort((a, b) => a - b);
          const pRes = await model.getItemsData(sortedParentIds, {
            attributesDefault: true,
            relations: {
              IsDefinedBy: { attributes: true, relations: true },
              IsTypedBy: { attributes: true, relations: true },
              DefinesOccurrence: { attributes: true, relations: true },
            },
            relationsDefault: { attributes: false, relations: false },
          });
          if (!current()) return;
          for (const parentData of pRes || []) {
            if (!parentData) continue;
            const parentGroups = new Map();
            collectModernPropertySets(parentData, parentGroups);
            for (const [gKey, pGroup] of parentGroups.entries()) {
              if (!pGroup?.name || pGroup.name.trim().toUpperCase() === 'CCP_TRAY_SYSTEM') continue;
              if (!groups.has(gKey)) {
                groups.set(gKey, {
                  name: pGroup.name,
                  entries: { ...pGroup.entries },
                  originEntries: [...(pGroup.originEntries || [])],
                  seenOriginKeys: new Set(pGroup.seenOriginKeys || []),
                  isQuantity: pGroup.isQuantity,
                });
                continue;
              }
              const target = groups.get(gKey);
              const existingLower = new Set((target.originEntries || []).map((e) => String(e.name || '').toLowerCase()));
              for (const item of pGroup.originEntries || []) {
                const lower = String(item.name || '').toLowerCase();
                if (!existingLower.has(lower)) {
                  existingLower.add(lower);
                  target.originEntries.push(item);
                  if (!(item.name in target.entries)) target.entries[item.name] = item.value;
                }
              }
            }
          }
        } catch {
          /* fallback optional */
        }
      }
    }

    groups.forEach(({ name: groupName, entries, isQuantity }) => {
      renderPsetGroup(groupName, entries, isQuantity);
    });
    syncProjectTagPropertyGroup(model, localId);

    const element = { modelId: model.modelId || model.uuid, localId: Number(localId) };
    const assignment = api.getAssignmentForElement ? api.getAssignmentForElement(element) : null;
    const existing = ctx.loadedModels.find((entry) =>
      entry.model.modelId === element.modelId || entry.model.uuid === element.modelId
    )?.existingProjectTags?.get(element.localId);

    syncRevitPropertiesPalette({
      modelId: element.modelId, expressId: localId,
      typeName: getModernIfcTypeName(itemData),
      name,
      globalId,
      modelName,
      attributes,
      groups,
      assignment,
      existing,
    });
  }

  function collectModernPropertySets(value, groups = new Map(), visited = new Set(), origin = 'Instance') {
    if (!value || typeof value !== 'object' || visited.has(value)) return groups;
    visited.add(value);

    if (Array.isArray(value)) {
      value.forEach((item) => collectModernPropertySets(item, groups, visited, origin));
      return groups;
    }

    const rawCat = String(unwrapItemValue(value._category ?? value.category) || '').trim().toUpperCase();
    const effectiveOrigin =
      rawCat && (rawCat.endsWith('TYPE') || rawCat.endsWith('STYLE')) ? 'Type' : origin;

    const properties = Array.isArray(value.HasProperties) ? value.HasProperties : null;
    const quantities = Array.isArray(value.Quantities) ? value.Quantities : null;
    const members = properties || quantities;

    if (members) {
      const groupName = formatPropValue(unwrapItemValue(value.Name) || (quantities ? 'Quantities' : 'Property Set'));
      const groupKey = `${quantities ? 'quantity' : 'property'}:${groupName}`;
      if (!groups.has(groupKey)) {
        groups.set(groupKey, { name: groupName, entries: {}, originEntries: [], seenOriginKeys: new Set(), isQuantity: Boolean(quantities) });
      }
      const group = groups.get(groupKey);

      for (const member of members) {
        if (!member || typeof member !== 'object') continue;
        const propertyName = unwrapItemValue(member.Name);
        if (!propertyName) continue;

        const propertyValue = unwrapItemValue(
          member.NominalValue ??
          member.LengthValue ??
          member.AreaValue ??
          member.VolumeValue ??
          member.CountValue ??
          member.WeightValue ??
          member.TimeValue
        );
        const displayVal = propertyValue ?? '-';
        // Instance precedence for legacy flat entries map
        if (effectiveOrigin === 'Instance' || !(propertyName in group.entries)) {
          group.entries[propertyName] = displayVal;
        }
        const origKey = `${effectiveOrigin}\0${propertyName}\0${String(displayVal)}`;
        if (!group.seenOriginKeys.has(origKey)) {
          group.seenOriginKeys.add(origKey);
          group.originEntries.push({ name: propertyName, value: displayVal, origin: effectiveOrigin });
        }
      }
    }

    for (const [k, nested] of Object.entries(value)) {
      if (k.startsWith('_') || k === 'HasProperties' || k === 'Quantities' || k === 'RelatedObjects' || k === 'Types' || k === 'ObjectTypeOf') {
        continue;
      }
      if (nested && typeof nested === 'object') {
        const nextOrigin =
          k === 'IsTypedBy' || k === 'DefinesOccurrence' || k === 'RelatingType'
            ? 'Type'
            : k === 'IsDefinedBy'
              ? 'Instance'
              : effectiveOrigin;
        collectModernPropertySets(nested, groups, visited, nextOrigin);
      }
    }
    return groups;
  }

  // Main display function: show full element properties panel
  async function displayElementProperties(model, expressId, modelName) {
    const current = startDisplay();
    // Activate panel, show loading
    dom.elementPropsPanel.classList.remove('empty');
    dom.elementPropsPanel.classList.add('active');
    dom.elementPropsPanel.querySelector('.element-props-placeholder').style.display = 'none';
    dom.elementPropsPanel.querySelector('.element-props-content').style.display = 'flex';
    dom.propPsetsContainer.innerHTML = '<div class="props-loading"><div class="props-loading-spinner"></div>Loading properties…</div>';

    try {
      if (typeof model.getItemsData === 'function') {
        try {
          await displayElementPropertiesModern(model, expressId, modelName, current);
          if (!current()) return;
          if (dom.propPsetsContainer.children.length === 0) {
            dom.propPsetsContainer.innerHTML = '<div style="color: var(--text-muted); font-size: 0.8rem; padding: 8px 0; text-align: center;">No additional properties found for this element.</div>';
          }
          return;
        } catch (modernErr) {
          if (!current()) return;
          console.warn('[Element Properties] displayElementPropertiesModern failed, falling back to getProperties:', modernErr);
        }
      }

      const props = await model.getProperties(expressId);

      if (!current()) return;
      // Identity fields
      const typeName = (props && IFC_TYPE_MAP[props.type]) || (props ? `IFC Type ${props.type}` : 'Unknown');
      dom.propTypeBadge.textContent = typeName;
      dom.propName.textContent = props?.Name?.value ?? '-';
      dom.propName.title = props?.Name?.value ?? '';
      dom.propGlobalId.textContent = props?.GlobalId?.value ?? '-';
      dom.propGlobalId.title = props?.GlobalId?.value ?? '';
      dom.propTag.textContent = props?.Tag?.value ?? '-';
      dom.propTag.title = props?.Tag?.value ?? '';
      dom.propExpressId.textContent = expressId;
      dom.propModel.textContent = modelName || '-';
      dom.propModel.title = modelName || '';

      // Property sets — try indexed first, fall back to manual
      dom.propPsetsContainer.innerHTML = '';
      const foundViaIndexer = await displayPsetsViaIndexer(model, expressId, current);
      if (!current()) return;
      if (!foundViaIndexer) {
        await displayPsetsManual(model, expressId, current);
      }
      if (!current()) return;
      syncProjectTagPropertyGroup(model, expressId);

      const element = { modelId: model.modelId || model.uuid, localId: Number(expressId) };
      const assignment = api.getAssignmentForElement ? api.getAssignmentForElement(element) : null;
      const existing = ctx.loadedModels.find((entry) =>
        entry.model.modelId === element.modelId || entry.model.uuid === element.modelId
      )?.existingProjectTags?.get(element.localId);

      syncRevitPropertiesPalette({
        modelId: element.modelId, expressId,
        typeName,
        name: props?.Name?.value,
        globalId: props?.GlobalId?.value,
        modelName,
        groups: new Map(),
        assignment,
        existing,
      });

      // If no psets found at all, show a note
      if (dom.propPsetsContainer.children.length === 0) {
        dom.propPsetsContainer.innerHTML = '<div style="color: var(--text-muted); font-size: 0.8rem; padding: 8px 0; text-align: center;">No property sets found for this element.</div>';
      }
    } catch (err) {
      if (!current()) return;
      console.warn('[Element Properties] Failed:', err);
      dom.propPsetsContainer.innerHTML = '<div style="color: var(--text-muted); font-size: 0.8rem; padding: 8px 0; text-align: center;">Could not load properties.</div>';
    }
  }

  function renderMultiSelectHeader() {
    if (!dom.multiSelectHeader) return;
    const count = ctx.multiSelectionElements.length;
    if (count < 2) {
      dom.multiSelectHeader.style.display = 'none';
      return;
    }
    dom.multiSelectHeader.style.display = 'flex';
    dom.multiSelectBadge.textContent = `${count} Elements Selected`;

    const typeCounts = new Map();
    ctx.multiSelectionElements.forEach((e) => {
      const type = e.type || 'IfcElement';
      typeCounts.set(type, (typeCounts.get(type) || 0) + 1);
    });
    const breakdownParts = Array.from(typeCounts.entries()).map(([type, c]) => `${c}× ${type}`);
    dom.multiSelectTypeBreakdown.textContent = breakdownParts.join(' · ');

    const isCombined = ctx.multiSelectionIndex === -1;
    dom.btnMultiCombined.classList.toggle('active', isCombined);

    if (isCombined) {
      dom.multiSelectIndex.textContent = `All ${count}`;
      dom.btnMultiPrev.disabled = true;
      dom.btnMultiNext.disabled = false;
    } else {
      dom.multiSelectIndex.textContent = `${ctx.multiSelectionIndex + 1} of ${count}`;
      dom.btnMultiPrev.disabled = ctx.multiSelectionIndex <= 0;
      dom.btnMultiNext.disabled = ctx.multiSelectionIndex >= count - 1;
    }
  }

  async function displayCombinedProperties(elements) {
    const current = startDisplay();
    if (!elements || elements.length === 0) return;

    dom.elementPropsPanel.classList.remove('empty');
    dom.elementPropsPanel.classList.add('active');
    dom.elementPropsPanel.querySelector('.element-props-placeholder').style.display = 'none';
    dom.elementPropsPanel.querySelector('.element-props-content').style.display = 'flex';
    dom.propPsetsContainer.innerHTML = '<div class="props-loading"><div class="props-loading-spinner"></div>Aggregating properties across elements…</div>';

    renderMultiSelectHeader();

    const types = new Set(elements.map((e) => e.type).filter(Boolean));
    const names = new Set(elements.map((e) => e.name).filter(Boolean));
    const tags = new Set(elements.map((e) => e.ifcTag).filter(Boolean));
    const models = new Set(elements.map((e) => e.modelName).filter(Boolean));

    const typeText = types.size === 1 ? Array.from(types)[0] : `Multiple Types (${types.size})`;
    const nameText = names.size === 1 ? Array.from(names)[0] : '<Varies>';
    const tagText = tags.size === 1 ? (Array.from(tags)[0] || '-') : (tags.size === 0 ? '-' : '<Varies>');
    const modelText = models.size === 1 ? Array.from(models)[0] : `<Varies> (${models.size} models)`;

    dom.propTypeBadge.textContent = typeText;

    dom.propName.textContent = nameText;
    dom.propName.title = names.size === 1 ? nameText : Array.from(names).join(', ');
    if (names.size !== 1) dom.propName.classList.add('prop-value-varies'); else dom.propName.classList.remove('prop-value-varies');

    dom.propGlobalId.textContent = '<Varies>';
    dom.propGlobalId.title = 'GlobalId is unique per element';
    dom.propGlobalId.classList.add('prop-value-varies');

    dom.propTag.textContent = tagText;
    dom.propTag.title = tags.size === 1 ? tagText : Array.from(tags).join(', ');
    if (tags.size > 1) dom.propTag.classList.add('prop-value-varies'); else dom.propTag.classList.remove('prop-value-varies');

    dom.propExpressId.textContent = '<Varies>';
    dom.propExpressId.title = 'Express ID is unique per element';
    dom.propExpressId.classList.add('prop-value-varies');

    dom.propModel.textContent = modelText;
    dom.propModel.title = models.size === 1 ? modelText : Array.from(models).join(', ');
    if (models.size !== 1) dom.propModel.classList.add('prop-value-varies'); else dom.propModel.classList.remove('prop-value-varies');

    if (api.propertiesPalette) {
      const uniqueTagValues = new Set();
      const systemTagValues = new Set();
      const planoValues = new Set();
      const revValues = new Set();
      const subTipoValues = new Set();
      const escAccValues = new Set();
      const tensionValues = new Set();
      const tipoMaterialValues = new Set();
      for (const el of elements) {
        const a = api.getEffectiveElementRecord?.(el) || api.getAssignmentForElement?.(el);
        systemTagValues.add(a?.systemTag ?? '');
        uniqueTagValues.add(a ? (a.elementTag || '') : '');
        planoValues.add(a ? (a.plano || '') : '');
        revValues.add(a ? (a.rev || '') : '');
        subTipoValues.add(a ? (a.subTipo || '') : '');
        escAccValues.add(a ? (a.escAcc || '') : '');
        tensionValues.add(a ? (a.tension || '') : '');
        tipoMaterialValues.add(a ? (a.tipoMaterial || '') : '');
      }
      const uniqueTagText = uniqueTagValues.size === 1 ? Array.from(uniqueTagValues)[0] : '<Varies>';
      const planoText = planoValues.size === 1 ? Array.from(planoValues)[0] : '<Varies>';
      const revText = revValues.size === 1 ? Array.from(revValues)[0] : '<Varies>';
      const subTipoText = subTipoValues.size === 1 ? Array.from(subTipoValues)[0] : '<Varies>';
      const escAccText = escAccValues.size === 1 ? Array.from(escAccValues)[0] : '<Varies>';
      const tensionText = tensionValues.size === 1 ? Array.from(tensionValues)[0] : '<Varies>';
      const tipoMaterialText = tipoMaterialValues.size === 1 ? Array.from(tipoMaterialValues)[0] : '<Varies>';

      const multiRecords = elements.map((el) =>
        buildFallbackRecordFromGroups({
          modelId: el.modelId,
          expressId: el.localId,
          modelName: el.modelName,
          globalId: el.globalId,
          groups: new Map(),
        }),
      );
      const multiDimensionRows = buildDimensionSourceRows(multiRecords);

      api.propertiesPalette.setElement({
        id: 'multi',
        selectionRevision: ctx.selectionRevision,
        editTargets: elements.slice(),
        name: `${elements.length} Elements`,
        family: 'Cable Tray',
        type: typeText,
        types: [typeText],
        count: elements.length,
        filterLabel: `${typeText} (${elements.length})`,
        parameters: {
          'Constraints': [
            { name: 'Reference Level', value: '<Varies>', readonly: true },
            { name: 'Elevation', value: '<Varies>', readonly: true },
          ],
          'Dimensions': [
            { name: 'Width', value: '<Varies>', readonly: true },
            { name: 'Height', value: '<Varies>', readonly: true },
            { name: 'Length', value: '<Varies>', readonly: true },
          ],
          'Identity Data': [
            { name: 'Entity', value: typeText, readonly: true },
            { name: 'GlobalId', value: '<Varies>', readonly: true },
            { name: 'Express ID', value: '<Varies>', readonly: true },
            { name: 'Model', value: modelText, readonly: true },
          ],
          'CCP_TRAY_SYSTEM': [
            { name: 'CCP_Tag_Unico', value: uniqueTagText, type: 'text', readonly: false },
            { name: 'SystemTag', value: systemTagValues.size === 1 ? [...systemTagValues][0] : '<Varies>', type: 'text', readonly: false },
            { name: 'Plano', value: planoText, type: 'text', readonly: false },
            { name: 'Rev', value: revText, type: 'text', readonly: false },
            { name: 'SubTipo', value: subTipoText, type: 'text', readonly: false },
            { name: 'EscAcc', value: escAccText, type: 'text', readonly: false },
            { name: 'Tension', value: tensionText, type: 'text', readonly: false },
            { name: 'TipoMaterial', value: tipoMaterialText, type: 'text', readonly: false },
            ...multiDimensionRows,
          ],
        },
      });
    }

    const cappedElements = elements.slice(0, 50);
    const elementPsetsList = [];

    if (!current()) return;
    for (const elem of cappedElements) {
      const modelEntry = ctx.loadedModels.find((m) =>
        m.model?.modelId === elem.modelId ||
        m.model?.uuid === elem.modelId ||
        m.uuid === elem.modelId
      );
      if (!modelEntry || !modelEntry.model || typeof modelEntry.model.getItemsData !== 'function') continue;

      try {
        const itemData = (await modelEntry.model.getItemsData([elem.localId], {
          attributesDefault: true,
          relations: {
            IsDefinedBy: { attributes: true, relations: true },
            DefinesOccurrence: { attributes: true, relations: true },
          },
        }))?.[0];

        if (!current()) return;
        if (itemData) {
          // Single-argument call returns the filled Map (default param);
          // the legacy verbatim-quirk throw is fixed, the try/catch stays
          // as a per-element guard (see spec Q1, now resolved).
          const psets = collectModernPropertySets(itemData);
          elementPsetsList.push(psets);
        }
      } catch (err) {
        console.warn(`[Combined Properties] Could not fetch psets for element #${elem.localId}:`, err);
      }
    }

    if (!current()) return;
    dom.propPsetsContainer.innerHTML = '';

    if (elements.length > 50) {
      const capNote = document.createElement('div');
      capNote.style.cssText = 'color: #fcd34d; font-size: 0.72rem; padding: 6px 0; font-style: italic; text-align: center;';
      capNote.textContent = `Property set comparison capped at first 50 elements (${elements.length} selected).`;
      dom.propPsetsContainer.appendChild(capNote);
    }

    if (!elementPsetsList.length) {
      const note = document.createElement('div');
      note.style.cssText = 'color: var(--text-muted); font-size: 0.8rem; padding: 8px 0; text-align: center;';
      note.textContent = 'No property sets found for the selected elements.';
      dom.propPsetsContainer.appendChild(note);
      return;
    }

    const psetMap = new Map();

    elementPsetsList.forEach((psets) => {
      for (const { name: psetName, entries: props } of psets.values()) {
        if (!psetMap.has(psetName)) psetMap.set(psetName, { elementCount: 0, propMap: new Map() });
        const psetData = psetMap.get(psetName);
        psetData.elementCount += 1;

        for (const [propKey, propVal] of Object.entries(props)) {
          if (!psetData.propMap.has(propKey)) psetData.propMap.set(propKey, []);
          psetData.propMap.get(propKey).push(propVal);
        }
      }
    });

    const totalSampled = elementPsetsList.length;

    for (const [psetName, psetData] of psetMap) {
      const details = document.createElement('details');
      details.className = 'pset-group';
      details.open = true;

      const summary = document.createElement('summary');
      const titleSpan = document.createElement('span');
      titleSpan.textContent = psetName;
      summary.appendChild(titleSpan);

      if (psetData.elementCount < totalSampled) {
        const note = document.createElement('span');
        note.className = 'pset-partial-note';
        note.textContent = `(${psetData.elementCount}/${totalSampled} elements)`;
        summary.appendChild(note);
      }

      details.appendChild(summary);

      const content = document.createElement('div');
      content.className = 'pset-content';

      for (const [propKey, values] of psetData.propMap) {
        const row = document.createElement('div');
        row.className = 'prop-row';

        const labelSpan = document.createElement('span');
        labelSpan.className = 'prop-label';
        labelSpan.textContent = propKey;

        const valSpan = document.createElement('span');
        valSpan.className = 'prop-value';

        const distinctValues = new Set(values.map((v) => String(v ?? '')));

        if (values.length < psetData.elementCount || distinctValues.size > 1) {
          valSpan.textContent = '<Varies>';
          valSpan.classList.add('prop-value-varies');
          valSpan.title = `${distinctValues.size} distinct value(s): ${Array.from(distinctValues).slice(0, 5).join(', ')}`;
        } else {
          valSpan.textContent = values[0] ?? '-';
          valSpan.title = String(values[0] ?? '');
        }

        row.append(labelSpan, valSpan);
        content.appendChild(row);
      }

      details.appendChild(content);
      dom.propPsetsContainer.appendChild(details);
    }
  }

  // Clear the element properties panel back to placeholder state
  function clearElementProperties() {
    displayRevision++;
    ctx._lastRevitPaletteArgs = null;
    ctx.multiSelectionElements = [];
    ctx.multiSelectionIndex = -1;
    if (dom.multiSelectHeader) dom.multiSelectHeader.style.display = 'none';
    if (dom.elementPropsPanel) {
      dom.elementPropsPanel.classList.add('empty');
      dom.elementPropsPanel.classList.remove('active');
      const placeholder = dom.elementPropsPanel.querySelector('.element-props-placeholder');
      if (placeholder) placeholder.style.display = 'flex';
      const content = dom.elementPropsPanel.querySelector('.element-props-content');
      if (content) content.style.display = 'none';
    }
    if (dom.propPsetsContainer) dom.propPsetsContainer.innerHTML = '';
    if (typeof api.resetRevitPropertiesPalette === 'function') {
      api.resetRevitPropertiesPalette();
    } else if (api.propertiesPalette) {
      api.propertiesPalette.clear();
    }
  }

  api.displayElementProperties = displayElementProperties;
  api.displayCombinedProperties = displayCombinedProperties;
  api.clearElementProperties = clearElementProperties;
  api.renderMultiSelectHeader = renderMultiSelectHeader;
  api.renderPsetGroup = renderPsetGroup;
  api.syncProjectTagPropertyGroup = syncProjectTagPropertyGroup;
  api.formatPropValue = formatPropValue;
  api.collectModernPropertySets = collectModernPropertySets;

  return {
    displayElementProperties,
    displayCombinedProperties,
    clearElementProperties,
    renderPsetGroup,
    syncProjectTagPropertyGroup,
    formatPropValue,
  };
}
