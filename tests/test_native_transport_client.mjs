import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source=readFileSync(new URL('../native-shell/native-transport.js',import.meta.url),'utf8');
test('restored native resource URLs renew the launch token without leaking it to other origins',()=>{
  for(const apiOrigin of ['https://takt-api.localhost','http://takt-api.localhost','takt-api://localhost']) {
    const context=vm.createContext({URL,apiOrigin,token:'current-launch',window:{}});
    vm.runInContext(source.slice(source.indexOf('    const apiUrl ='),source.indexOf('    window.fetch =')),context);
    const resolve=context.window.taktNativeApiResourceUrl;
    const restored=new URL(resolve(`${apiOrigin}/api/attachments/7?preview=display&__takt_native_token=previous-launch`));
    assert.equal(restored.searchParams.get('__takt_native_token'),'current-launch');
    assert.equal(restored.searchParams.get('preview'),'display');
    assert.equal(resolve('/api/users/2/avatar?v=3'),`${apiOrigin}/api/users/2/avatar?v=3&__takt_native_token=current-launch`);
    for(const external of ['https://example.org/api/attachments/7',`${apiOrigin}.evil/api/7`,`${apiOrigin}/static/picture.png`,'//example.org/api/7','blob:https://takt.test/id']) {
      assert.equal(resolve(external),external);
    }
  }
});
