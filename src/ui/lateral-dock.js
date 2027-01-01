import { paletteFields } from '../tagging/property-patch.js';
// Autodesk Revit Lateral Dock integration for Cable Tray Viewer.
//
// Mounts and manages:
// 1. Revit Properties Palette (upper pane)
// 2. Revit Project Browser (lower pane)
// 3. Views switching ({3D View}, Top View, Front View, Right View)
// 4. Schedules / Quantities (Tag Mapping Register, Continuity Diagnostics)
// 5. Revit / IFC Links with visibility eye toggles
// 6. Dock tabs ([Split], [Properties], [Project Browser]) & Resizer

import { createViewerPreferences, createPropertiesPalette, createProjectBrowser } from 'ribbon-chrome';

/**
 * Builds the hierarchical Project Browser tree based on app context.
 *
 * @param {object} ctx
 * @returns {Array} Tree nodes
 */
export function buildProjectBrowserTree(ctx) {
  const modelLinks = (ctx.loadedModels || []).map((entry, idx) => ({
    id: `link-${entry.uuid || idx}`,
    modelUuid: entry.uuid,
    label: entry.name,
    type: 'link',
    hasVisibility: true,
    visible: entry.visible !== false,
  }));

  return [
    {
      id: 'views',
      label: 'Views (all)',
      type: 'category',
      expanded: true,
      children: [
        {
          id: 'views-3d',
          label: '3D Views',
          type: 'folder',
          expanded: true,
          children: [
            { id: 'view-3d', label: '{3D View}', type: 'view' },
            { id: 'view-top', label: 'Top View', type: 'view' },
            { id: 'view-front', label: 'Front View', type: 'view' },
            { id: 'view-right', label: 'Right View', type: 'view' },
          ],
        },
      ],
    },
    {
      id: 'schedules',
      label: 'Schedules / Quantities',
      type: 'category',
      expanded: true,
      children: [
        { id: 'sch-tag-mapping', label: 'Tag Mapping Register', type: 'schedule' },
        { id: 'sch-continuity', label: 'Continuity Diagnostics', type: 'schedule' },
      ],
    },
    {
      id: 'links',
      label: 'Revit / IFC Links',
      type: 'category',
      expanded: true,
      children: modelLinks.length > 0 ? modelLinks : [
        { id: 'link-empty', label: 'No models loaded', type: 'info', disabled: true },
      ],
    },
  ];
}

/**
 * Handles camera view changes for {3D View}, Top View, Front View, Right View.
 */
function handleViewSelection(viewId, ctx) {
  const controls = ctx.world?.camera?.controls;
  if (!controls) return;

  let center = { x: 0, y: 2, z: 0 };
  let dist = 20;

  if (ctx.loadedModels && ctx.loadedModels.length > 0) {
    const visibleEntries = ctx.loadedModels.filter((m) => m.visible);
    if (visibleEntries.length > 0) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let hasValid = false;
      for (const entry of visibleEntries) {
        const box = entry.model?.box;
        if (box && !box.isEmpty()) {
          minX = Math.min(minX, box.min.x);
          minY = Math.min(minY, box.min.y);
          minZ = Math.min(minZ, box.min.z);
          maxX = Math.max(maxX, box.max.x);
          maxY = Math.max(maxY, box.max.y);
          maxZ = Math.max(maxZ, box.max.z);
          hasValid = true;
        }
      }
      if (hasValid) {
        center = {
          x: (minX + maxX) / 2,
          y: (minY + maxY) / 2,
          z: (minZ + maxZ) / 2,
        };
        const spanX = maxX - minX;
        const spanY = maxY - minY;
        const spanZ = maxZ - minZ;
        dist = Math.max(spanX, spanY, spanZ, 10) * 1.5;
      }
    }
  }

  switch (viewId) {
    case 'view-3d':
      controls.setLookAt(center.x + dist * 0.8, center.y + dist * 0.8, center.z + dist * 0.8, center.x, center.y, center.z, true);
      break;
    case 'view-top':
      controls.setLookAt(center.x, center.y + dist * 1.6, center.z, center.x, center.y, center.z, true);
      break;
    case 'view-front':
      controls.setLookAt(center.x, center.y, center.z + dist * 1.6, center.x, center.y, center.z, true);
      break;
    case 'view-right':
      controls.setLookAt(center.x + dist * 1.6, center.y, center.z, center.x, center.y, center.z, true);
      break;
  }
}

/**
 * Handles Schedule opening from the Project Browser.
 */
function openSchedulePanel(scheduleId, api, dom) {
  if (scheduleId === 'sch-tag-mapping') {
    if (dom.excelPanel) {
      dom.excelPanel.hidden = false;
      dom.excelPanel.classList.remove('collapsed');
      if (typeof api.renderExcelTable === 'function') {
        api.renderExcelTable();
      }
    }
  } else if (scheduleId === 'sch-continuity') {
    if (typeof api.checkTraySystemContinuity === 'function') {
      api.checkTraySystemContinuity();
    } else if (dom.btnManagerCheckContinuity) {
      dom.btnManagerCheckContinuity.click();
    }
    if (dom.traySystemContinuityPanel) {
      dom.traySystemContinuityPanel.hidden = false;
    }
  }
}

/**
 * Handles visibility eye toggle for loaded IFC models in Project Browser.
 */
function handleVisibilityToggle(node, visible, ctx, api) {
  if (!node.modelUuid) return;
  const entry = (ctx.loadedModels || []).find((m) => m.uuid === node.modelUuid);
  if (!entry) return;

  entry.visible = visible;
  const modelObject = entry.model?.object || entry.model;
  if (modelObject) {
    modelObject.visible = visible;
  }
  if (typeof api.refreshLoadedModelsList === 'function') {
    api.refreshLoadedModelsList();
  }
}

/**
 * Sets up vertical resizer between Properties Palette and Project Browser.
 */
function setupDockResizer(resizerEl, propsPane) {
  if (!resizerEl || !propsPane) return;

  let isDragging = false;
  let startY = 0;
  let startPropsHeight = 0;

  resizerEl.addEventListener('mousedown', (e) => {
    isDragging = true;
    startY = e.clientY;
    startPropsHeight = propsPane.getBoundingClientRect().height;
    document.body.style.cursor = 'row-resize';
    e.preventDefault();
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    const deltaY = e.clientY - startY;
    const newPropsHeight = Math.max(120, startPropsHeight + deltaY);
    propsPane.style.flex = `0 0 ${newPropsHeight}px`;
  });

  window.addEventListener('mouseup', () => {
    if (isDragging) {
      isDragging = false;
      document.body.style.cursor = '';
    }
  });
}

/**
 * Sets up bottom dock navigation tabs: [Properties], [Project Browser], [Schedules].
 */
function setupDockTabs(sidebarEl, propsPane, api, dom) {
  const btnProps = document.getElementById('btn-dock-tab-properties');
  const btnBrowser = document.getElementById('btn-dock-tab-browser');
  const btnSchedules = document.getElementById('btn-dock-tab-schedules');

  const tabs = [btnProps, btnBrowser, btnSchedules].filter(Boolean);

  function setMode(mode) {
    if (!sidebarEl) return;
    sidebarEl.dataset.dockMode = mode;
    tabs.forEach((tab) => {
      const isActive = tab.id.endsWith(mode);
      tab.classList.toggle('active', isActive);
      tab.setAttribute('aria-selected', String(isActive));
    });
    if (propsPane) propsPane.style.flex = '';
  }

  btnProps?.addEventListener('click', () => setMode('properties'));
  btnBrowser?.addEventListener('click', () => setMode('browser'));
  btnSchedules?.addEventListener('click', () => {
    if (dom.excelPanel) {
      const willOpen = dom.excelPanel.hidden || dom.excelPanel.classList.contains('collapsed');
      dom.excelPanel.hidden = !willOpen;
      dom.excelPanel.classList.toggle('collapsed', !willOpen);
      if (willOpen && typeof api.renderExcelTable === 'function') {
        api.renderExcelTable();
      }
    }
  });

  // Default to properties mode (matching Revit)
  setMode('properties');
}

/**
 * Initializes Revit Lateral Dock: Properties Palette and Project Browser.
 *
 * @param {object} ctx
 * @param {object} dom
 * @param {object} api
 * @returns {object} { propertiesPalette, projectBrowser }
 */
export function initLateralDock(ctx, dom, api) {
  const propsPane = document.getElementById('dock-properties-pane');
  const browserPane = document.getElementById('dock-browser-pane');
  const resizer = document.getElementById('dock-resizer');
  const sidebar = document.getElementById('sidebar');

  if (!propsPane || !browserPane) {
    console.warn('[Lateral Dock] Dock panes not found in DOM.');
    return null;
  }

  function closeSidebar() {
    if (!sidebar) return;
    sidebar.classList.add('collapsed');
    document.body.classList.add('sidebar-is-collapsed');
    if (ctx.world?.renderer?.resize) {
      ctx.world.renderer.resize();
    }
  }

  // 1. Properties Palette
  // Pin CCP_TRAY_SYSTEM at the top (expanded by default); all remaining categories
  // (Constraints, Dimensions, Identity Data, IFC Attributes, native IFC Psets) sort alphabetically below.
  const propertiesPalette = createPropertiesPalette(propsPane, {
    preferences: createViewerPreferences({
      app: 'cable-tray',
      getUserId: () => api.supabaseSync?.getSession?.()?.user?.id,
    }),
    title: 'Properties',
    categories: ['CCP_TRAY_SYSTEM'],
    sortOtherCategories: 'asc',
    onTypeChange(newType, element) {
      console.log('[Properties] Type changed to:', newType, element);
    },
    onEditType(element) {
      console.log('[Properties] Edit Type for:', element);
    },
    onApply(pendingChanges, element) {
      // Bind to the palette that was edited, including individual pages of a multi-selection.
      if (!element) return;
      if (!api.selectionConfirmed() || element.selectionRevision !== ctx.selectionRevision) {
        api.updateTagAssignmentUi('Selection changed. Edit cancelled.', 'warning');
        return;
      }
      const patch = {};
      for (const [label, key] of Object.entries(paletteFields)) {
        if (label in pendingChanges && pendingChanges[label] !== '<Varies>') patch[key] = pendingChanges[label];
      }
      if (Object.keys(patch).length) {
        const targets = element.editTargets || [];
        const selected = api.getSelectedModelIdMap();
        const count = api.countModelIdMapItems(selected);
        const individual = ctx.multiSelectionElements[ctx.multiSelectionIndex];
        const wrongPage = element.id === 'multi'
          ? ctx.multiSelectionIndex !== -1 || targets.length !== count
          : targets.length !== 1 || (count > 1 && (!individual || individual.modelId !== targets[0]?.modelId ||
              Number(individual.localId) !== Number(targets[0]?.localId)));
        if (!targets.length || wrongPage ||
            targets.some(t => !selected[t.modelId]?.has(Number(t.localId)) || !api.findLoadedModelEntry(t.modelId))) {
          api.updateTagAssignmentUi('Selection changed. Reselect before applying.', 'warning');
          return;
        }
        api.setElementsProperties(targets, patch);
        return;
      }
      if (typeof api.stagePropertyChange === 'function' && element?.id) {
        for (const [key, val] of Object.entries(pendingChanges)) {
          api.stagePropertyChange('BIM_TRACKER_EDIT', key, val);
        }
      }
    },
    onCancel(element) {
      console.log('[Properties] Cancelled changes for:', element);
    },
    onClose: closeSidebar,
  });

  if (dom.multiSelectHeader) {
    propsPane.prepend(dom.multiSelectHeader);
    dom.multiSelectHeader.style.display = 'none';
    dom.btnMultiCombined.textContent = 'Combined';
    dom.btnMultiPrev.textContent = '‹';
    dom.btnMultiNext.textContent = '›';
    dom.btnMultiPrev.setAttribute('aria-label', 'Previous selected element');
    dom.btnMultiNext.setAttribute('aria-label', 'Next selected element');
  }

  function setIdleProperties() {
    propertiesPalette.setElement({
      id: 'tray-system',
      name: 'Cable Tray System',
      family: 'Cable Tray System',
      count: 0,
      filterLabel: 'Cable Tray (No selection)',
      type: 'Ladder Tray - 300x100 mm',
      types: [
        { id: 'Ladder Tray - 150x100 mm', name: 'Ladder Tray - 150x100 mm' },
        { id: 'Ladder Tray - 300x100 mm', name: 'Ladder Tray - 300x100 mm' },
        { id: 'Ladder Tray - 450x100 mm', name: 'Ladder Tray - 450x100 mm' },
        { id: 'Ladder Tray - 600x100 mm', name: 'Ladder Tray - 600x100 mm' },
        { id: 'Solid Bottom - 300x100 mm', name: 'Solid Bottom - 300x100 mm' },
      ],
      parameters: {
        'Constraints': [
          { name: 'Reference Elevation', value: '3.20 m', type: 'text' },
          { name: 'Workplane state', value: 'Active (Grid Visible)', readonly: true },
          { name: 'Standard Clearance', value: '300 mm above ceiling', readonly: true },
        ],
        'Dimensions': [
          { name: 'Width', value: '300 mm', readonly: true },
          { name: 'Height', value: '100 mm', readonly: true },
          { name: 'Rung Spacing', value: '228 mm (9")', readonly: true },
          { name: 'Bend Radius', value: '300 mm (12")', readonly: true },
        ],
        'Electrical': [
          { name: 'Fill Ratio Limit', value: '40% (NEC 392.22)', readonly: true },
          { name: 'System Class', value: 'Power & Control (LV)', readonly: true },
          { name: 'Grounding Conductor', value: 'Required (NEC 392.60)', readonly: true },
        ],
        'Identity Data': [
          { name: 'Family', value: 'Cable Tray with Fittings', readonly: true },
          { name: 'System Type', value: 'Power', options: ['Power', 'Data / Telecom', 'Control', 'Security', 'Fire Alarm'] },
          { name: 'Comments', value: 'No selection', type: 'text' },
        ],
      },
    });
  }

  // Set initial idle state matching Revit
  setIdleProperties();

  // 2. Project Browser
  const activeModelName = ctx.activeModel?.name || ctx.loadedModels?.[0]?.name || 'Active Model';
  const projectBrowser = createProjectBrowser(browserPane, {
    activeModel: activeModelName,
    treeData: buildProjectBrowserTree(ctx),
    onNodeSelect(node) {
      if (node.id.startsWith('view-')) {
        handleViewSelection(node.id, ctx);
      } else if (node.id.startsWith('sch-')) {
        openSchedulePanel(node.id, api, dom);
      } else if (node.type === 'link' && node.modelUuid) {
        const entry = (ctx.loadedModels || []).find((m) => m.uuid === node.modelUuid);
        if (entry) {
          ctx.activeModel = entry.model;
          if (typeof api.fitModelToView === 'function') {
            api.fitModelToView(entry.model);
          }
        }
      }
    },
    onVisibilityToggle(node, visible) {
      handleVisibilityToggle(node, visible, ctx, api);
    },
    onClose: closeSidebar,
  });

  // 3. Resizer and Tabs
  setupDockResizer(resizer, propsPane);
  setupDockTabs(sidebar, propsPane, api, dom);

  // 4. Register on api
  api.propertiesPalette = propertiesPalette;
  api.projectBrowser = projectBrowser;
  api.resetRevitPropertiesPalette = setIdleProperties;
  api.updatePropertiesPalette = setIdleProperties;
  api.updateProjectBrowser = () => {
    const currentActive = ctx.activeModel?.name || ctx.loadedModels?.[0]?.name || 'Active Model';
    projectBrowser.setActiveModel(currentActive);
    projectBrowser.setTreeData(buildProjectBrowserTree(ctx));
  };
  api.openSchedulePanel = (id) => openSchedulePanel(id, api, dom);

  return { propertiesPalette, projectBrowser };
}
