/**
 * Canonical shared `Model` Ribbon tab builder (`Source`, `Views`, `Visibility`).
 *
 * Single source of truth for visual layout, labels, icons, and button sizes across
 * Cable Tray Viewer (`tray`) and Conduit Takeoff (`conduit`), while preserving each
 * app's existing command IDs, group IDs, keytips, and runtime handlers 1:1.
 */
export function createSharedModelTab({
  prefix,
  ids = {},
  groupIds = {},
  keytips = {},
  tooltips = {},
  handlers = {},
  active = {},
} = {}) {
  if (!prefix) {
    throw new Error('createSharedModelTab requires a non-empty `prefix` (e.g. "tray" or "conduit").');
  }

  return {
    id: 'model',
    label: 'Model',
    keytip: 'M',
    groups: [
      {
        id: groupIds.source || `${prefix}-source`,
        label: 'Source',
        columns: [
          [
            {
              id: ids.openIfc || `${prefix}.open-ifc`,
              label: 'Open Native\nIFC',
              icon: 'open',
              size: 'big',
              keytip: keytips.openIfc || 'MO',
              tooltip: tooltips.openIfc || 'Open native IFC file directly in browser',
              run: handlers.openIfc,
            },
          ],
          [
            {
              id: ids.loadSample || `${prefix}.load-sample`,
              label: 'Load Sample',
              icon: 'sample',
              size: 'small',
              keytip: keytips.loadSample || 'MS',
              tooltip: tooltips.loadSample || 'Load sample model BasicHouse.ifc',
              run: handlers.loadSample,
            },
            {
              id: ids.openFrag || `${prefix}.open-frag`,
              label: 'Open Cache (.frag)',
              icon: 'open',
              size: 'small',
              keytip: keytips.openFrag || 'MC',
              tooltip: tooltips.openFrag || 'Open optimized .frag cache for instant loading',
              run: handlers.openFrag,
            },
            {
              id: ids.saveFrag || `${prefix}.save-frag`,
              label: 'Save Cache (.frag)',
              icon: 'export',
              size: 'small',
              keytip: keytips.saveFrag || 'MF',
              tooltip: tooltips.saveFrag || 'Save loaded model as optimized .frag cache (~90% smaller)',
              run: handlers.saveFrag,
            },
          ],
        ],
      },
      {
        id: groupIds.views || `${prefix}-views`,
        label: 'Views',
        items: [
          [
            {
              id: ids.viewFit || `${prefix}.view-fit`,
              label: 'Fit View',
              icon: 'reset-view',
              size: 'small',
              keytip: keytips.viewFit || 'MVF',
              tooltip: 'Fit to View',
              run: handlers.viewFit,
            },
            {
              id: ids.viewTop || `${prefix}.view-top`,
              label: 'Top View',
              icon: 'camera-top',
              size: 'small',
              keytip: keytips.viewTop || 'MVT',
              tooltip: 'Top View',
              run: handlers.viewTop,
            },
            ...(handlers.planView ? [{
              id: ids.planView || `${prefix}.plan-view`,
              label: 'Plan View',
              icon: 'camera-top',
              size: 'small',
              keytip: keytips.planView || 'MVP2',
              tooltip: tooltips.planView || 'Open Plan View (horizontal elevation slice)',
              ...(typeof active.planView === 'function' ? { active: active.planView } : {}),
              run: handlers.planView,
            }] : []),
          ],
          [
            {
              id: ids.viewFront || `${prefix}.view-front`,
              label: 'Front View',
              icon: 'camera-front',
              size: 'small',
              keytip: keytips.viewFront || 'MVR',
              tooltip: 'Front View',
              run: handlers.viewFront,
            },
            {
              id: ids.viewRight || `${prefix}.view-right`,
              label: 'Right View',
              icon: 'camera-right',
              size: 'small',
              keytip: keytips.viewRight || 'MVG',
              tooltip: 'Right View',
              run: handlers.viewRight,
            },
          ],
          [
            {
              id: ids.saveViewpoint || `${prefix}.save-viewpoint`,
              label: 'Save View',
              icon: 'save-viewpoint',
              size: 'small',
              keytip: keytips.saveViewpoint || 'MVS',
              tooltip: 'Save current camera viewpoint (1-click)',
              run: handlers.saveViewpoint,
            },
            {
              id: ids.viewpoints || `${prefix}.viewpoints`,
              label: 'Saved Viewpoints',
              icon: 'views',
              size: 'small',
              keytip: keytips.viewpoints || 'MVP',
              tooltip: 'Open Saved Viewpoints panel (Ctrl+Shift+V)',
              run: handlers.viewpoints,
            },
          ],
        ],
      },
      {
        id: groupIds.selectSearch || `${prefix}-select-search`,
        label: 'Select & Search',
        columns: [
          [
            {
              id: ids.selectionTree || `${prefix}.selection-tree`,
              label: 'Selection\nTree',
              icon: 'tree',
              size: 'big',
              keytip: keytips.selectionTree || 'MNT',
              tooltip:
                tooltips.selectionTree ||
                'Toggle Navisworks Selection Tree (Standard / Compact / Properties / Sets) (Ctrl+F12)',
              ...(typeof active.selectionTree === 'function' ? { active: active.selectionTree } : {}),
              run: handlers.selectionTree || (() => {}),
            },
          ],
          [
            ...(handlers.findTags ? [{
              id: ids.findTags || `${prefix}.model-find-tags`,
              label: 'Find Tags',
              icon: 'tag',
              size: 'small',
              keytip: keytips.findTags || 'MNQ',
              tooltip: 'Search engineering tags, systems, PLANO and SUB_TIPO (Ctrl+F)',
              active: active.findTags,
              run: handlers.findTags,
            }] : []),
            {
              id: ids.findItems || `${prefix}.find-items`,
              label: 'Find Items',
              icon: 'search',
              size: 'small',
              keytip: keytips.findItems || 'MNF',
              tooltip:
                tooltips.findItems ||
                'Find Items by Family, Dimension (e.g. Width = 200 mm) & Properties (Ctrl+Shift+F)',
              ...(typeof active.findItems === 'function' ? { active: active.findItems } : {}),
              run: handlers.findItems || (() => {}),
            },
            {
              id: ids.selectSame || `${prefix}.select-same`,
              label: 'Select Same ▾',
              icon: 'same',
              size: 'small',
              keytip: keytips.selectSame || 'MNS',
              tooltip:
                tooltips.selectSame ||
                'Select all elements matching current selection Family, Width, Size, Type, or Class',
              run: handlers.selectSame || (() => {}),
            },
          ],
          ...(handlers.sets ? [[{
            id: ids.sets || `${prefix}.sets`,
            label: 'Sets',
            icon: 'metadata',
            size: 'big',
            keytip: keytips.sets || 'MNG',
            tooltip: 'Open saved selections and searches in the Selection Tree',
            active: active.sets,
            run: handlers.sets,
          }]] : []),
        ],
      },
      {
        id: groupIds.visibility || `${prefix}-visibility`,
        label: 'Visibility',
        items: [
          [
            {
              id: ids.viewAxes || `${prefix}.view-axes`,
              label: 'XYZ Axes',
              icon: 'views',
              size: 'small',
              keytip: keytips.viewAxes || 'MVA',
              tooltip: 'Toggle 3D XYZ coordinate axes',
              run: handlers.viewAxes,
            },
            {
              id: ids.viewGrid || `${prefix}.view-grid`,
              label: 'Grid',
              icon: 'views',
              size: 'small',
              keytip: keytips.viewGrid || 'MVX',
              tooltip: 'Toggle grid visibility',
              run: handlers.viewGrid,
            },
            {
              id: ids.viewWireframe || `${prefix}.view-wireframe`,
              label: 'Wireframe',
              icon: 'views',
              size: 'small',
              keytip: keytips.viewWireframe || 'MVW',
              tooltip: 'Toggle wireframe mode',
              run: handlers.viewWireframe,
            },
          ],
          [
            {
              id: ids.viewDarkMode || `${prefix}.view-darkmode`,
              label: 'Dark Mode',
              icon: 'theme',
              size: 'small',
              keytip: keytips.viewDarkMode || 'MVD',
              tooltip: 'Toggle canvas background theme',
              run: handlers.viewDarkMode,
            },
            {
              id: ids.viewFloatingLabels || `${prefix}.view-floating-labels`,
              label: 'Floating Tags',
              icon: 'tag',
              size: 'small',
              keytip: keytips.viewFloatingLabels || 'MVL',
              tooltip: 'Toggle 3D floating tag labels',
              run: handlers.viewFloatingLabels,
            },
          ],
          [
            {
              id: ids.toolSection || `${prefix}.tool-section`,
              label: 'Section',
              icon: 'section',
              size: 'small',
              keytip: keytips.toolSection || 'MVS',
              tooltip: 'Toggle Section Plane / Box (Ctrl+X)',
              run: handlers.toolSection,
            },
            {
              id: ids.toolRuler || `${prefix}.tool-ruler`,
              label: 'Ruler',
              icon: 'ruler',
              size: 'small',
              keytip: keytips.toolRuler || 'MVRU',
              tooltip: 'Toggle 5-Mode Ruler (Ctrl+M)',
              run: handlers.toolRuler,
            },
          ],
        ],
      },
    ],
  };
}
