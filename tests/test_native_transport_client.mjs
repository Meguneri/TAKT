import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source=readFileSync(new URL('../native-shell/native-transport.js',import.meta.url),'utf8');
test('Android blocks third-party frames before loading bridges while desktop embeds remain available',()=>{
  for(const userAgent of ['Android','Windows','Macintosh']) {
    const policies=[];
    const context=vm.createContext({navigator:{userAgent},document:{head:{append:p=>policies.push(p)},createElement:()=>({})}});
    const block=source.slice(source.indexOf('  if (/Android'),source.indexOf('  const fail ='));
    vm.runInContext(block,context);
    assert.equal(policies.length,userAgent==='Android'?1:0);
    if(policies.length){assert.equal(policies[0].httpEquiv,'Content-Security-Policy');assert.equal(policies[0].content,"frame-src 'none'");}
  }
});
test('restored native resource URLs renew the launch token without leaking it to other origins',()=>{
  for(const apiOrigin of ['https://takt-api.localhost','http://takt-api.localhost','takt-api://localhost']) {
    const context=vm.createContext({URL,apiOrigin,token:'current-launch',window:{}});
    vm.runInContext(source.slice(source.indexOf('    const apiUrl ='),source.indexOf('    window.fetch =')),context);
    const resolve=context.window.taktNativeApiResourceUrl;
    const restored=new URL(resolve(`${apiOrigin}/api/attachments/7?preview=display&__takt_native_token=previous-launch`));
    assert.equal(restored.searchParams.get('__takt_native_token'),'current-launch');
    assert.equal(restored.searchParams.get('preview'),'display');
    assert.equal(resolve('/api/users/2/avatar?v=3'),`${apiOrigin}/api/users/2/avatar?v=3&__takt_native_token=current-launch`);
    assert.equal(resolve('/api/packs/hots/stickers-v1.svg#arthas'), '/static/packs/hots/stickers-v1.svg#arthas');
    assert.equal(resolve('/api/packs/hots/stickers-heroes-v2-01.svg#fenix'), '/static/packs/hots/stickers-heroes-v2-01.svg#fenix');
    assert.equal(resolve(`${apiOrigin}/api/packs/hots/stickers-v1.svg?__takt_native_token=previous-launch#murky`), '/static/packs/hots/stickers-v1.svg#murky');
    for(const external of ['https://example.org/api/attachments/7',`${apiOrigin}.evil/api/7`,`${apiOrigin}/static/picture.png`,'//example.org/api/7','blob:https://takt.test/id']) {
      assert.equal(resolve(external),external);
    }
  }
});
