/**
 * Autodesk Revit-style Lateral Properties Palette
 * Reusable component for displaying and editing element parameters.
 */

export const DEFAULT_CATEGORIES = [
  'Constraints',
  'Dimensions',
  'Electrical / MEP',
  'Identity Data',
  'Phasing'
];

/**
 * Normalizes input element parameters into a Category -> Array of params Map.
 * Preserves `categoryList` as leading priority categories in exact caller order.
 * When `sortOtherCategories` is `'asc'` or `true`, all remaining categories
 * outside `categoryList` are sorted alphabetically (case-insensitive) below them.
 *
 * Supports:
 *   1. parameters: { 'Dimensions': [{ name: 'Width', value: '300 mm' }] }
 *   2. parameters: [{ name: 'Width', value: '300 mm', category: 'Dimensions' }]
 *   3. parameters: { 'Width': '300 mm' }
 */
function normalizeParameters(rawParams, categoryList = DEFAULT_CATEGORIES, sortOtherCategories = false) {
  const pinnedList = Array.isArray(categoryList) ? categoryList : DEFAULT_CATEGORIES;
  const pinnedSet = new Set(pinnedList);
  const result = new Map();
  for (const cat of pinnedList) {
    result.set(cat, []);
  }

  const ensureCategory = (cat) => {
    if (!result.has(cat)) {
      result.set(cat, []);
    }
    return result.get(cat);
  };

  if (!rawParams) {
    return result;
  }

  if (Array.isArray(rawParams)) {
    for (const item of rawParams) {
      const cat = item.category || 'Identity Data';
      ensureCategory(cat).push({
        name: item.name,
        value: item.value ?? '',
        readonly: Boolean(item.readonly),
        options: Array.isArray(item.options) ? item.options : null,
        type: item.type || 'text',
        dimensionMeta: item.dimensionMeta || null,
      });
    }
  } else if (typeof rawParams === 'object') {
    for (const [key, val] of Object.entries(rawParams)) {
      if (Array.isArray(val)) {
        // key is category, val is array of param items
        const target = ensureCategory(key);
        for (const item of val) {
          target.push({
            name: item.name,
            value: item.value ?? '',
            readonly: Boolean(item.readonly),
            options: Array.isArray(item.options) ? item.options : null,
            type: item.type || 'text',
            dimensionMeta: item.dimensionMeta || null,
          });
        }
      } else if (val && typeof val === 'object' && val.name) {
        const cat = val.category || 'Identity Data';
        ensureCategory(cat).push({
          name: val.name,
          value: val.value ?? '',
          readonly: Boolean(val.readonly),
          options: Array.isArray(val.options) ? val.options : null,
          type: val.type || 'text',
          dimensionMeta: val.dimensionMeta || null,
        });
      } else {
        // key is param name, val is value
        const cat = 'Identity Data';
        ensureCategory(cat).push({
          name: key,
          value: val ?? '',
          readonly: false,
          options: null,
          type: 'text'
        });
      }
    }
  }

  if (sortOtherCategories === 'asc' || sortOtherCategories === true) {
    const ordered = new Map();
    for (const cat of pinnedList) {
      if (result.has(cat)) {
        ordered.set(cat, result.get(cat));
      }
    }
    const otherKeys = Array.from(result.keys())
      .filter((cat) => !pinnedSet.has(cat))
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    for (const cat of otherKeys) {
      ordered.set(cat, result.get(cat));
    }
    return ordered;
  }

  return result;
}

/**
 * Creates and mounts a Revit-style Properties Palette in the given container.
 *
 * @param {HTMLElement} container
 * @param {Object} [options]
 * @param {string[]} [options.categories] Ordered priority categories pinned at the top
 * @param {boolean|'asc'} [options.sortOtherCategories=false] Alphabetically sort categories not in `options.categories`
 * @returns {Object} PropertiesPaletteApi
 */
export function createPropertiesPalette(container, options = {}) {
  if (!container) {
    throw new Error('container element is required');
  }

  const doc = container.ownerDocument || globalThis.document;
  if (!doc) {
    throw new Error('Document context not found');
  }

  container.setAttribute('data-rc-host', '');

  let currentElement = options.initialData || null;
  let pendingChanges = {};
  const categoriesList = options.categories ?? DEFAULT_CATEGORIES;
  const sortOtherCategories = options.sortOtherCategories ?? false;

  // Root element
  const root = doc.createElement('div');
  root.className = 'rc-properties-palette';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Properties');

  // 1. Title bar: "Properties" with close/dock icon
  const titlebar = doc.createElement('div');
  titlebar.className = 'rc-prop-titlebar';

  const titleText = doc.createElement('div');
  titleText.className = 'rc-prop-title';
  titleText.textContent = options.title || 'Properties';
  titlebar.appendChild(titleText);

  const titleTools = doc.createElement('div');
  titleTools.className = 'rc-prop-tools';

  const dockBtn = doc.createElement('button');
  dockBtn.type = 'button';
  dockBtn.className = 'rc-prop-dock-btn';
  dockBtn.title = 'Dock / Undock';
  dockBtn.setAttribute('aria-label', 'Dock / Undock');
  dockBtn.innerHTML = `<svg class="rc-icon rc-icon-12" viewBox="0 0 16 16" fill="none" stroke="currentColor"><rect x="2" y="2" width="12" height="12" rx="1"/><line x1="2" y1="5" x2="14" y2="5"/></svg>`;
  titleTools.appendChild(dockBtn);

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'rc-prop-close-btn';
  closeBtn.title = 'Close';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.innerHTML = `<svg class="rc-icon rc-icon-12" viewBox="0 0 16 16" stroke="currentColor"><line x1="4" y1="4" x2="12" y2="12"/><line x1="12" y1="4" x2="4" y2="12"/></svg>`;
  closeBtn.addEventListener('click', () => {
    if (typeof options.onClose === 'function') {
      options.onClose();
    }
  });
  titleTools.appendChild(closeBtn);

  titlebar.appendChild(titleTools);
  root.appendChild(titlebar);

  // 2. Type Selector & Filter Row
  const headerSection = doc.createElement('div');
  headerSection.className = 'rc-prop-header';

  // Type Selector container (Family icon + Type select)
  const typeSelectorContainer = doc.createElement('div');
  typeSelectorContainer.className = 'rc-type-selector';

  const typeIcon = doc.createElement('span');
  typeIcon.className = 'rc-type-icon';
  typeIcon.setAttribute('aria-hidden', 'true');
  typeIcon.innerHTML = `<svg class="rc-icon rc-icon-16" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>`;
  typeSelectorContainer.appendChild(typeIcon);

  const typeSelect = doc.createElement('select');
  typeSelect.className = 'rc-type-select';
  typeSelect.setAttribute('aria-label', 'Type Selector');
  typeSelect.addEventListener('change', () => {
    const selectedVal = typeSelect.value;
    if (currentElement) {
      currentElement.type = selectedVal;
    }
    if (typeof options.onTypeChange === 'function') {
      options.onTypeChange(selectedVal, currentElement);
    }
  });
  typeSelectorContainer.appendChild(typeSelect);
  headerSection.appendChild(typeSelectorContainer);

  // Filter dropdown ("Element (1)" / "No selection") and "Edit Type" button
  const filterRow = doc.createElement('div');
  filterRow.className = 'rc-prop-filter-row';

  const filterSelect = doc.createElement('select');
  filterSelect.className = 'rc-prop-filter';
  filterSelect.setAttribute('aria-label', 'Filter Elements');
  filterRow.appendChild(filterSelect);

  const editTypeBtn = doc.createElement('button');
  editTypeBtn.type = 'button';
  editTypeBtn.className = 'rc-edit-type-btn';
  editTypeBtn.textContent = 'Edit Type';
  editTypeBtn.disabled = true;
  editTypeBtn.addEventListener('click', () => {
    if (!editTypeBtn.disabled && typeof options.onEditType === 'function') {
      options.onEditType(currentElement);
    }
  });
  filterRow.appendChild(editTypeBtn);

  headerSection.appendChild(filterRow);
  root.appendChild(headerSection);

  // 3. Two-column Parameter Grid
  const gridContainer = doc.createElement('div');
  gridContainer.className = 'rc-param-grid';
  gridContainer.setAttribute('role', 'grid');
  gridContainer.setAttribute('aria-label', 'Parameter Grid');
  root.appendChild(gridContainer);

  // 4. Bottom bar with "[ Apply ]" and "[ Cancel ]" buttons
  const bottomBar = doc.createElement('div');
  bottomBar.className = 'rc-prop-bottom-bar';

  const cancelBtn = doc.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'rc-btn-cancel';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.disabled = true;
  bottomBar.appendChild(cancelBtn);

  const applyBtn = doc.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'rc-btn-apply';
  applyBtn.textContent = 'Apply';
  applyBtn.disabled = true;
  bottomBar.appendChild(applyBtn);

  root.appendChild(bottomBar);

  container.appendChild(root);

  // Helper to sync Apply/Cancel enabled state
  function updateButtonsState() {
    const hasChanges = Object.keys(pendingChanges).length > 0;
    applyBtn.disabled = !hasChanges;
    cancelBtn.disabled = !hasChanges;
  }

  // Handle parameter value change from inputs
  function onInputChange(name, newVal, originalVal) {
    if (String(newVal) !== String(originalVal)) {
      pendingChanges[name] = newVal;
    } else {
      delete pendingChanges[name];
    }
    updateButtonsState();
    if (typeof options.onParameterChange === 'function') {
      options.onParameterChange(name, newVal, currentElement);
    }
  }

  applyBtn.addEventListener('click', () => {
    if (applyBtn.disabled) return;
    const committedChanges = { ...pendingChanges };

    // Apply pending changes to currentElement
    if (currentElement && currentElement.parameters) {
      if (Array.isArray(currentElement.parameters)) {
        for (const item of currentElement.parameters) {
          if (committedChanges[item.name] !== undefined) {
            item.value = committedChanges[item.name];
          }
        }
      } else if (typeof currentElement.parameters === 'object') {
        for (const [key, val] of Object.entries(currentElement.parameters)) {
          if (Array.isArray(val)) {
            for (const item of val) {
              if (committedChanges[item.name] !== undefined) {
                item.value = committedChanges[item.name];
              }
            }
          } else if (committedChanges[key] !== undefined) {
            currentElement.parameters[key] = committedChanges[key];
          }
        }
      }
    }

    pendingChanges = {};
    updateButtonsState();

    if (typeof options.onApply === 'function') {
      options.onApply(committedChanges, currentElement);
    }
  });

  cancelBtn.addEventListener('click', () => {
    if (cancelBtn.disabled) return;
    pendingChanges = {};
    updateButtonsState();

    // Re-render parameter grid to revert input values
    renderGrid();

    if (typeof options.onCancel === 'function') {
      options.onCancel(currentElement);
    }
  });

  // Render parameter grid based on currentElement
  function renderGrid() {
    // Clear grid
    gridContainer.replaceChildren();

    const paramMap = normalizeParameters(
      currentElement ? currentElement.parameters : null,
      categoriesList,
      sortOtherCategories
    );

    for (const [catName, params] of paramMap.entries()) {
      const groupEl = doc.createElement('div');
      groupEl.className = 'rc-param-group';
      groupEl.setAttribute('data-category', catName);

      // Category Header button
      const headerBtn = doc.createElement('button');
      headerBtn.type = 'button';
      headerBtn.className = 'rc-param-group-header';

      const expander = doc.createElement('span');
      expander.className = 'rc-group-expander';
      headerBtn.appendChild(expander);

      const titleSpan = doc.createElement('span');
      titleSpan.className = 'rc-group-title';
      titleSpan.textContent = ` ${catName}`;
      headerBtn.appendChild(titleSpan);

      const bodyEl = doc.createElement('div');
      bodyEl.className = 'rc-param-group-body';

      function setExpanded(expanded) {
        if (expanded) groupEl.classList.remove('rc-collapsed');
        else groupEl.classList.add('rc-collapsed');
        headerBtn.setAttribute('aria-expanded', String(expanded));
        expander.textContent = expanded ? '▼' : '▶';
        bodyEl.style.display = expanded ? '' : 'none';
      }
      setExpanded(options.preferences?.get('properties.expanded', catName, true) ?? true);
      headerBtn.addEventListener('click', () => {
        const expanded = groupEl.classList.contains('rc-collapsed');
        setExpanded(expanded);
        options.preferences?.set('properties.expanded', catName, expanded);
      });

      groupEl.appendChild(headerBtn);

      // Parameter rows
      if (params.length === 0) {
        // Optional placeholder or empty row
      } else {
        for (const param of params) {
          const rowEl = doc.createElement('div');
          rowEl.className = 'rc-param-row';
          rowEl.setAttribute('data-param-name', param.name);

          // Name column
          const labelCol = doc.createElement('div');
          labelCol.className = 'rc-param-label';
          labelCol.title = param.name;
          labelCol.textContent = param.name;
          rowEl.appendChild(labelCol);

          // Value column
          const valueCol = doc.createElement('div');
          valueCol.className = 'rc-param-value';

          const initialVal = pendingChanges[param.name] !== undefined ? pendingChanges[param.name] : param.value;

          if (param.type === 'dimension-source' && param.dimensionMeta) {
            const meta = param.dimensionMeta;
            rowEl.classList.add('rc-param-row-dimension');

            const cellWrap = doc.createElement('div');
            cellWrap.className = 'rc-dim-cell';
            const results = (meta.perElementResults || []).map(item => item.resolved);
            const sources = new Set(results.map(r => r.chosenRef
              ? r.chosenRef.psetName + ' · ' + r.chosenRef.propertyName : r.chosenLabel || 'Auto'));
            const display = sources.size > 1
              ? 'Varies' : [...sources][0] || meta.activeSourceLabel || 'Auto';
            const editable = results.filter(r => r.canSetUnit);
            const manual = results.filter(r => r.fallbackUnit);
            const units = new Set(results.map(r => r.sourceUnit || 'missing'));
            const current = units.size > 1 ? 'mixed' : [...units][0] || 'missing';
            const select = doc.createElement('select');
            select.className = 'rc-dim-unit';
            select.disabled = !editable.length && !manual.length;
            const description = param.name + ' source unit';
            select.title = description + ' · ' + editable.length + ' of ' + results.length +
              ' editable · ' + manual.length + ' manual. Auto restores detected units.';
            select.setAttribute('aria-label', description);
            const placeholders = { mixed: 'Varies', missing: '—', unknown: 'Unit?' };
            const supported = ['mm', 'cm', 'm'];
            const choices = [...supported];
            if (!choices.includes(current)) {
              choices.unshift(current);
              // Preserve imported source units without offering them as overrides.
              if (!placeholders[current]) placeholders[current] = 'Other';
            }
            for (const unit of ['', ...choices]) {
              const option = doc.createElement('option');
              option.value = unit;
              option.textContent = unit ? placeholders[unit] || unit : 'Auto';
              option.disabled = unit ? !supported.includes(unit) : !manual.length;
              select.appendChild(option);
            }
            select.value = current;
            select.addEventListener('change', () => meta.onSelectUnit?.(select.value));
            labelCol.appendChild(select);
            // Source selector trigger button (read-only; never accepts typed dimensions)
            const sourceBtn = doc.createElement('button');
            sourceBtn.type = 'button';
            sourceBtn.className = 'rc-dim-source-btn';
            sourceBtn.setAttribute('aria-expanded', 'false');
            sourceBtn.setAttribute('data-dim-source-trigger', meta.dimension || param.name.toLowerCase());
            const srcLabel = meta.activeSourceLabel || 'Auto';
            const saved = Number.isFinite(meta.registryValue)
              ? 'DB ' + meta.registryValue + (meta.dimension === 'width' ? ' mm' : ' m') : '';
            sourceBtn.title = [srcLabel, meta.resolvedDisplay || (results.length === 1 && results[0].rawDisplay),
              meta.unknownUnitCount && 'Unknown unit', meta.missingCount && 'Missing source', saved].filter(Boolean).join(' · ');
            sourceBtn.setAttribute('aria-label', param.name + ' — ' + display + ', ' + sourceBtn.title);

            const srcText = doc.createElement('span');
            srcText.className = 'rc-dim-source-text';
            srcText.textContent = display;
            const srcCaret = doc.createElement('span');
            srcCaret.className = 'rc-dim-source-caret';
            srcCaret.textContent = '▾';
            sourceBtn.appendChild(srcText);
            sourceBtn.appendChild(srcCaret);
            cellWrap.appendChild(sourceBtn);
            // Native popover escapes the scrollable palette without moving adjacent rows.
            const pickerEl = doc.createElement('div');
            pickerEl.className = 'rc-dim-picker';
            pickerEl.style.display = 'none';
            pickerEl.setAttribute('data-dim-picker', meta.dimension || param.name.toLowerCase());

            let showAllLinear = false;
            let pendingPartial = null;

            const renderPicker = () => {
              pickerEl.replaceChildren();

              // Partial coverage confirmation banner
              if (pendingPartial) {
                const confirmBox = doc.createElement('div');
                confirmBox.className = 'rc-dim-confirm';

                const skippedCount = pendingPartial.unavailableKeys.length;
                const msg = doc.createElement('div');
                msg.className = 'rc-dim-confirm-msg';
                msg.textContent = `${pendingPartial.propertyName} is available on ${pendingPartial.availableCount} of ${pendingPartial.totalCount} elements. ${skippedCount} element${skippedCount === 1 ? '' : 's'} will keep previous mapping.`;
                confirmBox.appendChild(msg);

                const btnRow = doc.createElement('div');
                btnRow.className = 'rc-dim-confirm-actions';

                const applyAvailBtn = doc.createElement('button');
                applyAvailBtn.type = 'button';
                applyAvailBtn.className = 'rc-dim-btn-primary';
                applyAvailBtn.textContent = `Apply to available (${pendingPartial.availableCount})`;
                applyAvailBtn.addEventListener('click', (e) => {
                  e.stopPropagation();
                  const chosen = pendingPartial;
                  pendingPartial = null;
                  closePicker();
                  meta.onSelectSource?.(chosen.ref, {
                    availableKeys: chosen.availableKeys,
                    skippedKeys: chosen.unavailableKeys,
                    partial: true,
                  });
                });
                btnRow.appendChild(applyAvailBtn);

                if (skippedCount > 0 && typeof meta.onLocateElements === 'function') {
                  const locateBtn = doc.createElement('button');
                  locateBtn.type = 'button';
                  locateBtn.className = 'rc-dim-btn-secondary';
                  locateBtn.textContent = `Locate skipped (${skippedCount})`;
                  locateBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    meta.onLocateElements(pendingPartial.unavailableKeys, 'skipped');
                  });
                  btnRow.appendChild(locateBtn);
                }

                const cancelPartialBtn = doc.createElement('button');
                cancelPartialBtn.type = 'button';
                cancelPartialBtn.className = 'rc-dim-btn-secondary';
                cancelPartialBtn.textContent = 'Cancel';
                cancelPartialBtn.addEventListener('click', (e) => {
                  e.stopPropagation();
                  pendingPartial = null;
                  renderPicker();
                });
                btnRow.appendChild(cancelPartialBtn);

                confirmBox.appendChild(btnRow);
                pickerEl.appendChild(confirmBox);
                return;
              }

              // 1. Auto (default) option
              const autoBtn = doc.createElement('button');
              autoBtn.type = 'button';
              autoBtn.className = 'rc-dim-option' + (meta.activeRefKey === 'auto' ? ' rc-dim-option-active' : '');
              autoBtn.setAttribute('data-source-key', 'auto');
              autoBtn.textContent = 'Auto';
              autoBtn.title = meta.autoSummaryLabel || 'Auto';
              autoBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                closePicker();
                meta.onSelectSource?.({ mode: 'auto' }, { partial: false });
              });
              pickerEl.appendChild(autoBtn);

              const allCands = Array.isArray(meta.candidates) ? meta.candidates : [];
              const suggested = allCands.filter((c) => c.isSuggested);
              const others = allCands.filter((c) => !c.isSuggested);

              const appendCandidateButton = (cand) => {
                const btn = doc.createElement('button');
                btn.type = 'button';
                btn.className = 'rc-dim-option' + (meta.activeRefKey === cand.refKey ? ' rc-dim-option-active' : '');
                btn.setAttribute('data-source-key', cand.refKey);
                const duplicate = allCands.some(other => other !== cand && other.propertyName === cand.propertyName && other.psetName === cand.psetName);
                const origin = cand.displayOrigin + (cand.hasDuplicateInSlot ? ' #' + (cand.occurrenceIndex + 1) : '');
                const coverage = meta.totalCount > 1 ? ' · ' + cand.availableCount + ' of ' + cand.totalCount : '';
                btn.textContent = cand.psetName + ' · ' + cand.propertyName + (duplicate ? ' · ' + origin : '') + coverage;
                btn.title = [btn.textContent, origin, cand.liveValueSummary, cand.unknownUnitCount && 'Unknown unit'].filter(Boolean).join(' · ');
                btn.addEventListener('click', (e) => {
                  e.stopPropagation();
                  if (meta.totalCount > 1 && cand.availableCount < cand.totalCount) {
                    pendingPartial = cand;
                    renderPicker();
                    return;
                  }
                  closePicker();
                  meta.onSelectSource?.(cand.ref, {
                    availableKeys: cand.availableKeys,
                    skippedKeys: [],
                    partial: false,
                  });
                });
                pickerEl.appendChild(btn);
              };

              for (const cand of suggested) appendCandidateButton(cand);
              if (others.length) {
                if (showAllLinear) {
                  for (const cand of others) appendCandidateButton(cand);
                } else {
                  const more = doc.createElement('button');
                  more.type = 'button';
                  more.className = 'rc-dim-more';
                  more.textContent = 'More measurements…';
                  more.addEventListener('click', () => {
                    showAllLinear = true;
                    renderPicker();
                  });
                  pickerEl.appendChild(more);
                }
              }
              // Quick locate actions for missing or recently skipped elements
              if ((meta.missingKeys?.length > 0 || meta.lastSkippedKeys?.length > 0) && typeof meta.onLocateElements === 'function') {
                const actionsRow = doc.createElement('div');
                actionsRow.className = 'rc-dim-actions';
                if (meta.missingKeys?.length > 0) {
                  const locateMissingBtn = doc.createElement('button');
                  locateMissingBtn.type = 'button';
                  locateMissingBtn.className = 'rc-dim-link-btn';
                  locateMissingBtn.textContent = `Locate missing (${meta.missingKeys.length})`;
                  locateMissingBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    meta.onLocateElements(meta.missingKeys, 'missing');
                  });
                  actionsRow.appendChild(locateMissingBtn);
                }
                if (meta.lastSkippedKeys?.length > 0) {
                  const locateSkippedBtn = doc.createElement('button');
                  locateSkippedBtn.type = 'button';
                  locateSkippedBtn.className = 'rc-dim-link-btn';
                  locateSkippedBtn.textContent = `Locate skipped (${meta.lastSkippedKeys.length})`;
                  locateSkippedBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    meta.onLocateElements(meta.lastSkippedKeys, 'skipped');
                  });
                  actionsRow.appendChild(locateSkippedBtn);
                }
                pickerEl.appendChild(actionsRow);
              }

            };

            pickerEl.setAttribute('popover', 'auto');
            if ('popoverTargetElement' in sourceBtn) sourceBtn.popoverTargetElement = pickerEl;
            function closePicker() {
              pickerEl.hidePopover?.();
              pickerEl.style.display = 'none';
              sourceBtn.setAttribute('aria-expanded', 'false');
            }
            function positionPicker() {
              if (!sourceBtn.getBoundingClientRect) return;
              const box = sourceBtn.getBoundingClientRect();
              const view = doc.defaultView;
              const below = view.innerHeight - box.bottom;
              const above = below < 180 && box.top > below;
              Object.assign(pickerEl.style, {
                minWidth: box.width + 'px',
                right: Math.max(2, view.innerWidth - box.right) + 'px',
                maxWidth: Math.max(box.width, box.right - 2) + 'px',
                maxHeight: Math.min(270, (above ? box.top : below) - 4) + 'px',
                top: above ? 'auto' : box.bottom + 'px',
                bottom: above ? (view.innerHeight - box.top) + 'px' : 'auto',
              });
            }
            pickerEl.addEventListener('beforetoggle', e => {
              if (e.newState === 'closed') {
                sourceBtn.setAttribute('aria-expanded', 'false');
                pickerEl.style.display = 'none';
              }
            });
            pickerEl.addEventListener('keydown', e => {
              if (e.key === 'Escape') { closePicker(); sourceBtn.focus(); }
              if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
              e.preventDefault();
              const opts = Array.from(pickerEl.querySelectorAll('button'));
              opts[(opts.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]?.focus();
            });
            sourceBtn.addEventListener('click', e => {
              e.preventDefault?.();
              e.stopPropagation();
              if (pickerEl.style.display !== 'none') return closePicker();
              pendingPartial = null;
              showAllLinear = meta.candidates?.some(c => !c.isSuggested && c.refKey === meta.activeRefKey);
              renderPicker();
              positionPicker();
              pickerEl.style.display = 'block';
              pickerEl.showPopover?.({ source: sourceBtn });
              sourceBtn.setAttribute('aria-expanded', 'true');
              pickerEl.querySelector?.('.rc-dim-option-active')?.focus?.();
            });

            valueCol.appendChild(cellWrap);
            rowEl.appendChild(valueCol);
            rowEl.appendChild(pickerEl);
            bodyEl.appendChild(rowEl);
            continue;
          }

          if (param.readonly) {
            const readonlySpan = doc.createElement('span');
            readonlySpan.className = 'rc-param-readonly';
            readonlySpan.title = String(initialVal);
            readonlySpan.textContent = String(initialVal);
            valueCol.appendChild(readonlySpan);
          } else if (param.options && Array.isArray(param.options)) {
            const selectEl = doc.createElement('select');
            selectEl.className = 'rc-param-select';
            selectEl.setAttribute('aria-label', param.name);
            selectEl.setAttribute('data-param-name', param.name);

            for (const opt of param.options) {
              const optVal = typeof opt === 'object' ? opt.value : opt;
              const optText = typeof opt === 'object' ? opt.label : opt;
              const optEl = doc.createElement('option');
              optEl.value = optVal;
              optEl.textContent = optText;
              if (String(optVal) === String(initialVal)) {
                optEl.setAttribute('selected', '');
              }
              selectEl.appendChild(optEl);
            }
            selectEl.value = initialVal;

            selectEl.addEventListener('change', () => {
              onInputChange(param.name, selectEl.value, param.value);
            });
            valueCol.appendChild(selectEl);
          } else {
            const inputEl = doc.createElement('input');
            inputEl.type = param.type === 'number' ? 'number' : 'text';
            inputEl.className = 'rc-param-input';
            inputEl.setAttribute('aria-label', param.name);
            inputEl.setAttribute('data-param-name', param.name);
            inputEl.value = initialVal;

            inputEl.addEventListener('input', () => {
              onInputChange(param.name, inputEl.value, param.value);
            });
            inputEl.addEventListener('change', () => {
              onInputChange(param.name, inputEl.value, param.value);
            });
            inputEl.addEventListener('keydown', (e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onInputChange(param.name, inputEl.value, param.value);
                if (!applyBtn.disabled) applyBtn.click();
              }
            });

            valueCol.appendChild(inputEl);
          }

          rowEl.appendChild(valueCol);
          bodyEl.appendChild(rowEl);
        }
      }

      groupEl.appendChild(bodyEl);
      gridContainer.appendChild(groupEl);
    }
  }

  // Update Type selector and Filter dropdown based on currentElement
  function syncHeader() {
    typeSelect.replaceChildren();
    filterSelect.replaceChildren();

    if (!currentElement) {
      editTypeBtn.disabled = true;

      const emptyTypeOpt = doc.createElement('option');
      emptyTypeOpt.value = '';
      emptyTypeOpt.textContent = 'None';
      typeSelect.appendChild(emptyTypeOpt);
      typeSelect.disabled = true;

      const noSelOpt = doc.createElement('option');
      noSelOpt.value = '';
      noSelOpt.textContent = 'No selection';
      filterSelect.appendChild(noSelOpt);
      filterSelect.disabled = true;
      return;
    }

    editTypeBtn.disabled = false;
    typeSelect.disabled = false;
    filterSelect.disabled = false;

    // Populate types
    const types = currentElement.types || (currentElement.type ? [currentElement.type] : []);
    if (types.length === 0 && currentElement.name) {
      types.push(currentElement.name);
    }

    for (const t of types) {
      const typeVal = typeof t === 'object' ? t.id || t.name : t;
      const typeLabel = typeof t === 'object' ? t.name || t.id : t;
      const opt = doc.createElement('option');
      opt.value = typeVal;
      opt.textContent = typeLabel;
      if (currentElement.type && String(typeVal) === String(typeof currentElement.type === 'object' ? currentElement.type.id || currentElement.type.name : currentElement.type)) {
        opt.setAttribute('selected', '');
      }
      typeSelect.appendChild(opt);
    }
    if (currentElement.type) {
      typeSelect.value = typeof currentElement.type === 'object' ? currentElement.type.id || currentElement.type.name : currentElement.type;
    }

    // Populate filter dropdown
    const count = currentElement.count || 1;
    const filterText = currentElement.filterLabel || `${currentElement.family || currentElement.name || 'Element'} (${count})`;
    const filterOpt = doc.createElement('option');
    filterOpt.value = currentElement.id || 'current';
    filterOpt.textContent = filterText;
    filterSelect.appendChild(filterOpt);
  }

  // Initial render
  if (currentElement) {
    syncHeader();
    renderGrid();
  } else {
    syncHeader();
    renderGrid();
  }

  // Public API
  const api = {
    /**
     * Sets element data and rebuilds the palette.
     * @param {Object|null} data
     */
    setElement(data) {
      currentElement = data || null;
      pendingChanges = {};
      updateButtonsState();
      syncHeader();
      renderGrid();
    },

    /**
     * Programmatically updates a parameter value.
     * @param {string} name
     * @param {*} val
     */
    updateParameter(name, val) {
      if (!currentElement) return;

      // Update currentElement parameter
      let found = false;
      if (Array.isArray(currentElement.parameters)) {
        for (const item of currentElement.parameters) {
          if (item.name === name) {
            item.value = val;
            found = true;
            break;
          }
        }
      } else if (typeof currentElement.parameters === 'object') {
        for (const [key, pVal] of Object.entries(currentElement.parameters)) {
          if (Array.isArray(pVal)) {
            for (const item of pVal) {
              if (item.name === name) {
                item.value = val;
                found = true;
                break;
              }
            }
          } else if (key === name) {
            currentElement.parameters[key] = val;
            found = true;
            break;
          }
        }
      }

      delete pendingChanges[name];
      updateButtonsState();

      // Update DOM field directly
      const inputEl = gridContainer.querySelector(`[data-param-name="${name}"] input, [data-param-name="${name}"] select, [data-param-name="${name}"] .rc-param-readonly`);
      if (inputEl) {
        if (inputEl.tagName === 'INPUT' || inputEl.tagName === 'SELECT') {
          inputEl.value = val;
        } else {
          inputEl.textContent = String(val);
          inputEl.title = String(val);
        }
      }
    },

    /**
     * Clears selection and resets to empty state.
     */
    clear() {
      api.setElement(null);
    },

    /**
     * Returns current element data.
     */
    getElement() {
      return currentElement;
    },

    /**
     * Returns current pending modifications.
     */
    getPendingChanges() {
      return { ...pendingChanges };
    },

    /**
     * Commits any unapplied pending changes immediately (e.g. before IFC export).
     */
    flushPendingChanges() {
      if (Object.keys(pendingChanges).length === 0) return false;
      if (!applyBtn.disabled) {
        applyBtn.click();
        return true;
      }
      return false;
    },

    /**
     * Root element of the palette.
     */
    root,

    /**
     * Cleans up DOM.
     */
    destroy() {
      root.remove();
    }
  };

  return api;
}
