import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setupMockDom } from './dom-mock.js';
import { createPropertiesPalette } from '../src/properties-palette.js';

describe('Properties Palette read-only Width & Length dimension source controls', () => {
  it('renders read-only Width and Length under CCP_TRAY_SYSTEM without text inputs, supports Show all linear measurements, and handles partial-coverage Apply to available / Cancel', () => {
    const { doc } = setupMockDom();
    const container = doc.createElement('div');
    doc.body.appendChild(container);

    const palette = createPropertiesPalette(container, {
      categories: ['CCP_TRAY_SYSTEM'],
      sortOtherCategories: 'asc',
    });

    const selectedCalls = [];
    const locateCalls = [];

    const trayLenRef = {
      mode: 'property',
      psetName: 'Dimensions',
      propertyName: 'Tray Length',
      origin: 'instance',
      isQuantity: false,
      occurrenceIndex: 0,
    };
    const rungWidthRef = {
      mode: 'property',
      psetName: 'Dimensions',
      propertyName: 'Rung Width',
      origin: 'instance',
      isQuantity: false,
      occurrenceIndex: 0,
    };

    palette.setElement({
      id: 'multi',
      name: '158 Elements',
      count: 158,
      parameters: {
        CCP_TRAY_SYSTEM: [
          { name: 'CCP_Tag_Unico', value: '<Varies>', type: 'text', readonly: false },
          {
            name: 'Width',
            value: '300 mm',
            type: 'dimension-source',
            readonly: true,
            dimensionMeta: {
              dimension: 'width',
              perElementResults: [{resolved: {canSetUnit: true, sourceUnit: 'mm', chosenLabel: 'Auto · Dimensions → Width (Instance)'}}],
              totalCount: 158,
              resolvedDisplay: '300 mm',
              activeRefKey: 'auto',
              activeSourceLabel: 'Auto · Dimensions → Width (Instance)',
              autoSummaryLabel: 'Dimensions → Width (Instance)',
              missingCount: 0,
              missingKeys: [],
              unknownUnitCount: 0,
              candidates: [
                {
                  ref: { mode: 'property', psetName: 'Dimensions', propertyName: 'Width', origin: 'instance', isQuantity: false, occurrenceIndex: 0 },
                  refKey: '["Dimensions","Width","instance",0,0]',
                  psetName: 'Dimensions',
                  propertyName: 'Width',
                  origin: 'instance',
                  displayOrigin: 'Instance',
                  isSuggested: true,
                  availableCount: 158,
                  totalCount: 158,
                  availableKeys: ['m1:1'],
                  unavailableKeys: [],
                  liveValueSummary: '300 mm',
                  unknownUnitCount: 0,
                },
                {
                  ref: rungWidthRef,
                  refKey: '["Dimensions","Rung Width","instance",0,0]',
                  psetName: 'Dimensions',
                  propertyName: 'Rung Width',
                  origin: 'instance',
                  displayOrigin: 'Instance',
                  isSuggested: false,
                  availableCount: 158,
                  totalCount: 158,
                  availableKeys: ['m1:1'],
                  unavailableKeys: [],
                  liveValueSummary: '25 mm',
                  unknownUnitCount: 0,
                },
              ],
              onSelectSource: (ref, opts) => selectedCalls.push({ dim: 'width', ref, opts }),
              onLocateElements: (keys, reason) => locateCalls.push({ dim: 'width', keys, reason }),
            },
          },
          {
            name: 'Length',
            value: 'Varies',
            type: 'dimension-source',
            readonly: true,
            dimensionMeta: {
              dimension: 'length',
              perElementResults: ['mm','m'].map(sourceUnit => ({resolved: {canSetUnit: true, sourceUnit}})),
              totalCount: 158,
              resolvedDisplay: 'Varies',
              activeRefKey: 'auto',
              activeSourceLabel: 'Auto · Varies',
              autoSummaryLabel: 'Varies per element',
              missingCount: 0,
              missingKeys: [],
              unknownUnitCount: 0,
              candidates: [
                {
                  ref: trayLenRef,
                  refKey: '["Dimensions","Tray Length","instance",0,0]',
                  psetName: 'Dimensions',
                  propertyName: 'Tray Length',
                  origin: 'instance',
                  displayOrigin: 'Instance',
                  isSuggested: true,
                  availableCount: 38,
                  totalCount: 158,
                  availableKeys: ['m1:1'],
                  unavailableKeys: ['m1:2', 'm1:3'],
                  liveValueSummary: '0.076 m',
                  unknownUnitCount: 0,
                },
              ],
              onSelectSource: (ref, opts) => selectedCalls.push({ dim: 'length', ref, opts }),
              onLocateElements: (keys, reason) => locateCalls.push({ dim: 'length', keys, reason }),
            },
          },
        ],
      },
    });

    // Ensure Width & Length rows are read-only (no text input!)
    const widthRow = container.querySelector('[data-param-name="Width"]');
    const lengthRow = container.querySelector('[data-param-name="Length"]');
    assert.ok(widthRow && lengthRow);
    for (const row of [widthRow, lengthRow]) {
      const units = row.querySelectorAll('option').filter(o => !o.disabled && o.value);
      assert.deepEqual(units.map(o => o.value), ['mm', 'cm', 'm']);
    }
    assert.equal(widthRow.querySelector('select').value, 'mm');
    assert.equal(lengthRow.querySelector('select').value, 'mixed');
    assert.equal(widthRow.querySelector('input[type="text"]'), null, 'Width must not accept manually typed text');
    assert.equal(lengthRow.querySelector('input[type="text"]'), null, 'Length must not accept manually typed text');

    // Open Width picker -> Rung Width hidden until "Show all linear measurements" is toggled
    const widthTrigger = widthRow.querySelector('[data-dim-source-trigger="width"]');
    widthTrigger.click();
    const widthPicker = widthRow.querySelector('[data-dim-picker="width"]');
    assert.equal(widthPicker.style.display, 'block');
    const findOption = (picker, key) =>
      picker.querySelectorAll('.rc-dim-option').find((b) => b.getAttribute('data-source-key') === key) || null;
    assert.equal(findOption(widthPicker, '["Dimensions","Rung Width","instance",0,0]'), null);

    assert.equal(widthTrigger.querySelector('.rc-dim-source-text').textContent, 'Auto · Dimensions → Width (Instance)');
    assert.equal(widthPicker.querySelector('.rc-dim-option').textContent, 'Auto');
    widthPicker.querySelector('.rc-dim-more').click();
    assert.ok(
      findOption(widthPicker, '["Dimensions","Rung Width","instance",0,0]'),
      'Rung Width appears only when Show all linear measurements is enabled',
    );

    // Open Length picker -> shows "38 of 158", clicking opens partial-coverage confirmation
    const lengthTrigger = lengthRow.querySelector('[data-dim-source-trigger="length"]');
    lengthTrigger.click();
    const lengthPicker = lengthRow.querySelector('[data-dim-picker="length"]');
    const trayLenBtn = findOption(lengthPicker, '["Dimensions","Tray Length","instance",0,0]');
    assert.ok(trayLenBtn);
    assert.match(trayLenBtn.textContent, /38 of 158/);
    trayLenBtn.click();

    // Partial coverage confirmation should appear instead of immediately applying
    assert.equal(selectedCalls.length, 0);
    const confirmBox = lengthPicker.querySelector('.rc-dim-confirm');
    assert.ok(confirmBox);
    assert.match(confirmBox.textContent, /38 of 158/);

    // Locate skipped button works
    const buttons = confirmBox.querySelectorAll('button');
    const locateSkippedBtn = buttons.find((b) => /Locate skipped/i.test(b.textContent));
    assert.ok(locateSkippedBtn);
    locateSkippedBtn.click();
    assert.equal(locateCalls.length, 1);
    assert.deepEqual(locateCalls[0].keys, ['m1:2', 'm1:3']);

    // Apply to available invokes callback with partial: true
    const applyBtn = buttons.find((b) => /Apply to available/i.test(b.textContent));
    assert.ok(applyBtn);
    applyBtn.click();
    assert.equal(selectedCalls.length, 1);
    assert.equal(selectedCalls[0].dim, 'length');
    assert.equal(selectedCalls[0].opts.partial, true);
    assert.deepEqual(selectedCalls[0].opts.availableKeys, ['m1:1']);
    assert.deepEqual(selectedCalls[0].opts.skippedKeys, ['m1:2', 'm1:3']);
  });
});
