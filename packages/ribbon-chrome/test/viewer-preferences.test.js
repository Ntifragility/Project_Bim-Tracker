import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setupMockDom } from './dom-mock.js';
import { createPropertiesPalette, createViewerPreferences } from '../src/index.js';

const v = JSON.parse(readFileSync(new URL('../../../spec/vectors/viewer/property-preferences.json', import.meta.url)));
test('Properties retains toggles by category across models, multi-select and reload', () => {
  const { doc } = setupMockDom();
  const data = new Map();
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  let account = null;
  const create = (app = 'tray') => createViewerPreferences({app, storage, getUserId: () => account});
  const mount = () => {
    const el = doc.createElement('div');
    const palette = createPropertiesPalette(el, { categories: [], preferences: create() });
    return (id, count = 1) => {
      palette.setElement({id, count, parameters: { Constraints: [{name:'Level',value:'2'}], Dimensions:[{name:'Width',value:'900'}] }});
      const group = el.querySelector('[data-category="Constraints"]');
      return { button:group.querySelector('button'), body:group.querySelector('.rc-param-group-body'),
        other:el.querySelector('[data-category="Dimensions"]').querySelector('button') };
    };
  };
  const show = mount();
  const first = show('A:1');
  assert.equal(first.button.getAttribute('aria-expanded'), String(v.initial));
  assert.equal(data.size, 0);
  first.button.click();
  const next = show('B:3', 3);
  assert.equal(next.body.style.display, 'none');
  assert.equal(next.other.getAttribute('aria-expanded'), 'true');
  assert.equal(mount()('A:2').button.getAttribute('aria-expanded'), String(v.afterCollapse));
  account = 'user';
  assert.equal(show('A:2').button.getAttribute('aria-expanded'), String(v.differentAccount));
  account = null;
  assert.equal(create('conduit').get('properties.expanded', v.category, true), true);
  show('B:1').button.click();
  assert.equal(mount()('B:1').button.getAttribute('aria-expanded'), String(v.afterExpand));
});

test('blocked storage and damaged values do not break the panel', () => {
  const prefs = createViewerPreferences({ app:'tray', storage:{
    getItem(){ return '{'; }, setItem(){ throw Error('quota'); },
  }});
  assert.equal(prefs.get('panel','test',true),true);
  prefs.set('panel','test',false);
  assert.equal(prefs.get('panel','test',true),false);
});
