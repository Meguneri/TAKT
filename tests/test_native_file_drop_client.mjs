import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('platform window overrides preserve HTML file drops and both quality choices',()=>{
  // Tauri replaces the windows array in a platform override. An omitted
  // dragDropEnabled therefore falls back to true, swallowing DOM file drops.
  for(const file of ['tauri.conf.json','tauri.macos.conf.json']) {
    const config=JSON.parse(readFileSync(new URL('../src-tauri/'+file,import.meta.url),'utf8'));
    const main=config.app.windows.find(window=>window.label==='main');
    assert.equal(main.dragDropEnabled,false,file+' must pass Finder/Explorer drops to the existing composer');
  }
  const html=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
  assert.match(html,/data-drop-compress="true"/);
  assert.match(html,/data-drop-compress="false"/);
});
