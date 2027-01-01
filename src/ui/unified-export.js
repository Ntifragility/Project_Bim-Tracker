import { writeTrayDimensions } from '../ifc/tray-dimensions.js';
import { applySafeIfcEdits, editedIfcFileName } from '../ifc/ifc-safe-editor.js';
import { addTraySystemAssignmentsToIfc } from '../ifc/ifc-tag-exporter.js';
import { sliceElementsToIndividualIfcs } from '../ifc/ifc-element-exporter.js';
import { createZipStore } from '../ifc/zip-store.js';

/**
 * Exports modified IFC files combining property edits, appearance styling, and tag assignments.
 *
 * @param {Array} loadedModels List of loaded models with sourceIfcBytes
 * @param {Map} pendingIfcPropertyEdits Map of pending property edits
 * @param {Map} pendingIfcColorEdits Map of pending color edits
 * @param {Map} tagAssignments Map of assigned tags
 * @returns {{ exportedModels: number, appliedEditsCount: number, appliedTagsCount: number, skippedCount: number }}
 */
export function exportUnifiedIfc({
  loadedModels = [],
  pendingIfcPropertyEdits = new Map(),
  pendingIfcColorEdits = new Map(),
  tagAssignments = new Map(),
  dimensionRows = [],
} = {}) {
  let exportedModels = 0;
  let appliedEditsCount = 0;
  let appliedTagsCount = 0;
  let skippedCount = 0;

  for (const modelEntry of loadedModels) {
    const modelIds = new Set([modelEntry.uuid, modelEntry.model?.uuid, modelEntry.model?.modelId].filter(Boolean));
    const propertyEdits = Array.from(pendingIfcPropertyEdits.values()).filter((edit) => modelIds.has(edit.modelId));
    const colorEdits = Array.from(pendingIfcColorEdits.values()).filter((edit) => modelIds.has(edit.modelId));
    const assignments = Array.from(tagAssignments.values()).filter((assignment) =>
      modelIds.has(assignment.modelId) || (modelEntry.model && (assignment.modelId === modelEntry.model.modelId || assignment.modelId === modelEntry.model.uuid))
    );

    const hasEdits = propertyEdits.length > 0 || colorEdits.length > 0;
    const hasTags = assignments.length > 0;

    const rows = dimensionRows.filter(r => modelIds.has(r.modelId));
    if (!hasEdits && !hasTags && !rows.length) continue;

    if (!modelEntry.sourceIfcBytes) {
      console.warn(`[Unified IFC Export] No source bytes available for ${modelEntry.name}`);
      skippedCount += propertyEdits.length + colorEdits.length + assignments.length + rows.length;
      continue;
    }

    try {
      let currentBytes = modelEntry.sourceIfcBytes;
      let appliedInModel = 0;

      // 1. Apply property & appearance edits
      if (hasEdits) {
        const editResult = applySafeIfcEdits(currentBytes, { propertyEdits, colorEdits });
        currentBytes = editResult.bytes;
        appliedInModel += editResult.applied.length;
        appliedEditsCount += editResult.applied.length;
        skippedCount += editResult.skipped.length;
      }

      // 2. Apply tag assignments
      if (hasTags) {
        const tagResult = addTraySystemAssignmentsToIfc(currentBytes, assignments, { allowEmpty: true });
        currentBytes = tagResult.bytes;
        appliedInModel += tagResult.applied.length;
        appliedTagsCount += tagResult.applied.length;
        skippedCount += tagResult.skipped.length;
      }

      const dims = writeTrayDimensions(currentBytes, rows);
      currentBytes = dims.bytes;
      appliedInModel += dims.applied;
      appliedEditsCount += dims.applied;
      skippedCount += dims.skipped;

      // Rejected assignments count as skipped, never download an unchanged model.
      if (!appliedInModel) continue;
      // 3. Trigger browser download
      const blob = new Blob([currentBytes], { type: 'application/x-step' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = editedIfcFileName(modelEntry.name);
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      exportedModels += 1;
    } catch (error) {
      console.error(`[Unified IFC Export] Error exporting ${modelEntry.name}:`, error);
      skippedCount += propertyEdits.length + colorEdits.length + assignments.length + rows.length;
    }
  }

  return {
    exportedModels,
    appliedEditsCount,
    appliedTagsCount,
    skippedCount,
  };
}

function defaultTriggerDownload(bytes, fileName, mimeType) {
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function sanitizeArchiveStem(name = 'elements') {
  const stem = String(name || 'elements')
    .replace(/\.[^.]+$/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
  return stem || 'elements';
}

function findModelEntryForId(loadedModels, modelId) {
  return (loadedModels || []).find(
    (entry) =>
      entry.model?.modelId === modelId ||
      entry.model?.uuid === modelId ||
      entry.uuid === modelId,
  );
}

async function resolveModelSourceBytes(modelEntry) {
  if (modelEntry.sourceIfcBytes) return modelEntry.sourceIfcBytes;
  if (modelEntry.sourceFile && typeof modelEntry.sourceFile.arrayBuffer === 'function') {
    const buf = await modelEntry.sourceFile.arrayBuffer();
    return new Uint8Array(buf);
  }
  return null;
}

/**
 * Exports each selected element into its own standalone `.ifc` (STEP) file
 * preserving all IFC/Revizto properties, parent container properties, styles,
 * and optional staged edits/tags.
 *
 * - 1 selected element -> downloads `<element>.ifc` directly
 * - 2+ selected elements -> downloads `<model>_elements_<N>.zip` with a `manifest.json`
 */
export async function exportSelectedElementsAsIndividualIfcs({
  selectionMap = {},
  loadedModels = [],
  pendingIfcPropertyEdits = new Map(),
  pendingIfcColorEdits = new Map(),
  tagAssignments = new Map(),
  dimensionRows = [],
  includeStagedEdits = true,
  triggerDownload = defaultTriggerDownload,
} = {}) {
  const exportedFiles = [];
  const skipped = [];
  const missingSourceModels = [];
  const usedGlobalNames = new Set();
  const modelManifests = [];

  for (const [modelId, rawIds] of Object.entries(selectionMap || {})) {
    const expressIds = Array.from(rawIds instanceof Set ? rawIds : Array.isArray(rawIds) ? rawIds : [])
      .map(Number)
      .filter((id) => Number.isFinite(id));
    if (expressIds.length === 0) continue;

    const modelEntry = findModelEntryForId(loadedModels, modelId);
    if (!modelEntry) {
      for (const id of expressIds) {
        skipped.push({ modelId, expressId: id, reason: 'model-not-loaded' });
      }
      continue;
    }

    const rawBytes = await resolveModelSourceBytes(modelEntry);
    if (!rawBytes) {
      missingSourceModels.push(modelEntry.name || modelId);
      for (const id of expressIds) {
        skipped.push({ modelId, expressId: id, reason: 'missing-source-ifc' });
      }
      continue;
    }

    let workingBytes = rawBytes;
    const selectedIdSet = new Set(expressIds);
    const modelIds = new Set([modelEntry.uuid, modelEntry.model?.uuid, modelEntry.model?.modelId, modelId].filter(Boolean));

    // Build per-element tag metadata for deterministic filenames
    const elementMetadataById = new Map();
    for (const id of expressIds) {
      const existing = modelEntry.existingProjectTags?.get(id);
      if (existing) {
        elementMetadataById.set(id, {
          elementTag: existing.elementTag || '',
        });
      }
    }

    const matchingAssignments = Array.from(tagAssignments.values()).filter((a) =>
      modelIds.has(a.modelId) && selectedIdSet.has(Number(a.localId)),
    );
    for (const a of matchingAssignments) {
      const id = Number(a.localId);
      if (a.delete || a.elementTag === '') {
        elementMetadataById.delete(id);
      } else if (a.elementTag) {
        elementMetadataById.set(id, { elementTag: a.elementTag });
      }
    }

    if (includeStagedEdits) {
      const propertyEdits = Array.from(pendingIfcPropertyEdits.values()).filter((edit) =>
        modelIds.has(edit.modelId) && selectedIdSet.has(Number(edit.localId)),
      );
      const colorEdits = Array.from(pendingIfcColorEdits.values()).filter((edit) =>
        modelIds.has(edit.modelId) && selectedIdSet.has(Number(edit.localId)),
      );

      if (propertyEdits.length > 0 || colorEdits.length > 0) {
        try {
          const editResult = applySafeIfcEdits(workingBytes, { propertyEdits, colorEdits });
          workingBytes = editResult.bytes;
        } catch (err) {
          console.warn('[Element IFC Export] Staged Safe Editor edits could not be applied:', err);
        }
      }

      if (matchingAssignments.length > 0) {
        try {
          const tagResult = addTraySystemAssignmentsToIfc(workingBytes, matchingAssignments);
          workingBytes = tagResult.bytes;
        } catch (err) {
          console.warn('[Element IFC Export] Staged tag assignments could not be applied:', err);
        }
      }
      const dims = writeTrayDimensions(workingBytes, dimensionRows.filter(r =>
        modelIds.has(r.modelId) && selectedIdSet.has(r.localId)));
      workingBytes = dims.bytes;
      for (let i = 0; i < dims.skipped; i++) skipped.push({ modelId, reason: 'dimension-unavailable' });
    }

    const sliced = sliceElementsToIndividualIfcs(workingBytes, expressIds, {
      sourceModelName: modelEntry.name || modelId,
      elementMetadataById,
    });

    for (const f of sliced.files) {
      let finalName = f.fileName;
      if (usedGlobalNames.has(finalName.toLowerCase())) {
        const stem = finalName.replace(/\.ifc$/i, '');
        let counter = 2;
        while (usedGlobalNames.has(`${stem}_${counter}.ifc`.toLowerCase())) counter += 1;
        finalName = `${stem}_${counter}.ifc`;
      }
      usedGlobalNames.add(finalName.toLowerCase());
      exportedFiles.push({
        ...f,
        fileName: finalName,
        sourceModel: modelEntry.name || modelId,
      });
    }
    for (const s of sliced.skipped) {
      skipped.push({ modelId, ...s });
    }
    modelManifests.push({
      sourceModel: modelEntry.name || modelId,
      schema: sliced.manifest.schema,
      exportedCount: sliced.files.length,
    });
  }

  if (exportedFiles.length === 0) {
    return {
      exportedCount: 0,
      skippedCount: skipped.length,
      missingSourceModels,
      archiveName: '',
      files: [],
    };
  }

  let archiveName = '';
  if (exportedFiles.length === 1) {
    const single = exportedFiles[0];
    archiveName = single.fileName;
    triggerDownload(single.bytes, single.fileName, 'application/x-step');
  } else {
    const stem = modelManifests.length === 1
      ? sanitizeArchiveStem(modelManifests[0].sourceModel)
      : 'selected';
    archiveName = `${stem}_elements_${exportedFiles.length}.zip`;
    const combinedManifest = {
      format: 'bim-tracker-ifc-element-export/v1',
      exportedAt: new Date().toISOString(),
      exportedCount: exportedFiles.length,
      skippedCount: skipped.length,
      models: modelManifests,
      elements: exportedFiles.map((f) => ({
        file: f.fileName,
        sourceModel: f.sourceModel,
        expressId: f.expressId,
        globalId: f.globalId,
        ifcType: f.ifcType,
        name: f.name,
        elementTag: f.elementTag,
        schema: f.schema,
        entityCount: f.entityCount,
        byteLength: f.bytes.byteLength,
      })),
      skipped,
    };
    const zipBytes = createZipStore([
      ...exportedFiles.map((f) => ({ name: f.fileName, data: f.bytes })),
      { name: 'manifest.json', data: JSON.stringify(combinedManifest, null, 2) },
    ]);
    triggerDownload(zipBytes, archiveName, 'application/zip');
  }

  return {
    exportedCount: exportedFiles.length,
    skippedCount: skipped.length,
    missingSourceModels,
    archiveName,
    files: exportedFiles,
  };
}
