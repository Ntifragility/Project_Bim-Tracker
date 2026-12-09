import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setupMockDom } from './dom-mock.js';
import { createRibbon, AdapterError } from '../src/index.js';

function makeBaseDef(settings) {
  const def = {
    appId: 'tray',
    tabs: [
      {
        id: 'model',
        label: 'Model',
        keytip: 'M',
        groups: [
          {
            id: 'src',
            label: 'Source',
            items: [
              [
                {
                  id: 'tray.open-ifc',
                  label: 'Open IFC',
                  icon: 'open',
                  size: 'big',
                  keytip: 'MO',
                  run() {},
                },
              ],
            ],
          },
        ],
      },
    ],
    qat: [],
  };
  if (settings !== undefined) {
    def.settings = settings;
  }
  return def;
}

describe('Universal Settings Menu in ribbon-chrome', () => {
  it('omits Settings button when def.settings is not defined', () => {
    const { doc } = setupMockDom();
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const api = createRibbon(host, makeBaseDef(), {});
    assert.equal(host.querySelector('[data-rc-settings-btn]'), null);
    api.destroy();
  });

  it('validates def.settings schema and throws AdapterError on invalid definitions', () => {
    const { doc } = setupMockDom();
    const host = doc.createElement('div');

    assert.throws(
      () => createRibbon(host, makeBaseDef('invalid'), {}),
      (err) => err instanceof AdapterError && err.message.includes('def.settings must be an array'),
    );

    assert.throws(
      () =>
        createRibbon(
          host,
          makeBaseDef([
            {
              id: 'diag',
              label: 'Diagnostics',
              items: [{ id: 'bad-toggle', kind: 'toggle', label: 'Perf HUD' }],
            },
          ]),
          {},
        ),
      (err) => err instanceof AdapterError && err.message.includes('requires checked(ctx) and onToggle'),
    );
  });

  it('toggles Perf HUD setting in-place and closes menu on action execution, Escape, or outside click', () => {
    const { doc, win } = setupMockDom();
    const host = doc.createElement('div');
    const outside = doc.createElement('div');
    doc.body.appendChild(host);
    doc.body.appendChild(outside);

    const calls = [];
    const ctx = { perfVisible: false, showIntegration: false };
    const def = makeBaseDef([
      {
        id: 'diagnostics',
        label: 'Diagnostics',
        items: [
          {
            id: 'settings.perf-hud',
            kind: 'toggle',
            label: 'Perf & Resources HUD',
            description: 'Show live FPS, GPU buffers, and RAM',
            checked: (c) => c.perfVisible,
            onToggle: (next, c) => {
              c.perfVisible = next;
              calls.push(`perf:${next}`);
            },
          },
        ],
      },
      {
        id: 'streaming',
        label: 'Chunked Streaming (.fragbundle)',
        items: [
          {
            id: 'settings.open-bundle',
            kind: 'action',
            label: 'Open Local Bundle (.fragbundle)...',
            run: () => calls.push('open-bundle'),
          },
          {
            id: 'settings.open-url',
            kind: 'action',
            label: 'Open Cloud Bundle URL...',
            run: () => calls.push('open-url'),
          },
        ],
      },
      {
        id: 'integrations',
        label: 'Integrations',
        items: [
          {
            id: 'settings.supabase',
            kind: 'action',
            label: 'Supabase Tag Registry...',
            visible: (c) => c.showIntegration,
            run: () => calls.push('supabase'),
          },
        ],
      },
    ]);

    const api = createRibbon(host, def, ctx);
    const settingsBtn = host.querySelector('[data-rc-settings-btn]');
    const settingsMenu = host.querySelector('.rc-settings-menu');
    assert.ok(settingsBtn, 'Settings button rendered in QAT');
    assert.equal(api.isSettingsOpen(), false);
    assert.equal(settingsBtn.getAttribute('aria-expanded'), 'false');

    // Open menu
    settingsBtn.click();
    assert.equal(api.isSettingsOpen(), true);
    assert.equal(settingsBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(settingsMenu.hidden, false);

    // Contextual section hidden when all its items have visible(ctx) === false
    const intSection = host.querySelector('[data-settings-section="integrations"]');
    assert.equal(intSection.hidden, true);

    // Toggle item flips state and keeps menu open
    const perfToggle = host.querySelector('[data-settings-item="settings.perf-hud"]');
    assert.equal(perfToggle.getAttribute('aria-checked'), 'false');
    perfToggle.click();
    assert.equal(ctx.perfVisible, true);
    assert.equal(perfToggle.getAttribute('aria-checked'), 'true');
    assert.equal(api.isSettingsOpen(), true, 'Menu stays open on toggle');

    // Action item runs handler and closes menu
    const openUrlBtn = host.querySelector('[data-settings-item="settings.open-url"]');
    openUrlBtn.click();
    assert.deepEqual(calls, ['perf:true', 'open-url']);
    assert.equal(api.isSettingsOpen(), false, 'Menu closes after action item runs');

    // Escape closes open menu
    api.openSettings();
    assert.equal(api.isSettingsOpen(), true);
    win.dispatchEvent({
      type: 'keydown',
      key: 'Escape',
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(api.isSettingsOpen(), false);

    // Outside click closes open menu, and enabling contextual integration reveals section
    ctx.showIntegration = true;
    api.openSettings();
    assert.equal(intSection.hidden, false);
    win.dispatchEvent({
      type: 'pointerdown',
      target: outside,
    });
    assert.equal(api.isSettingsOpen(), false);

    api.destroy();
  });
});
