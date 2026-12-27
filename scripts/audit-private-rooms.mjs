// Two real Rust vaults, two UI layouts, and the production relay Worker on
// isolated SQLite. No web login, network contacts, fixture transcript or keys.
import {strict as assert} from 'node:assert';
import {relayFixture} from './private-relay-fixture.mjs';
import {randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {handleRelayRequest,sha256Base64Url,verifyRegistrationProof} from '../private-relay/index.mjs';

const temp = mkdtempSync(join(tmpdir(),'takt-e2ee-'));
const manifest = 'crypto/takt-private/Cargo.toml';
const example = JSON.parse('[' + execFileSync('cargo',['build','--manifest-path',manifest,'--locked','--offline',
  '--example','review-stdio','--message-format','json'],{encoding:'utf8',maxBuffer:8_000_000}).trim().split('\n').join(',')+']')
  .find(record => record.target?.name==='review-stdio' && record.executable)?.executable;
assert.ok(example);
const {database,env}=relayFixture();
const random = () => randomBytes(32).toString('base64url');
const text = 'Давай к старому маяку?';
const name = 'Закрытый тест';
const stats={uploads:0,max:0,errors:[]};
let disconnect=false;
async function relay(message){
  if(disconnect)return null;
  const {relay,mailbox,token,envelope,after,frame}=message;
  const path='/v1/mailboxes';
  const call=async(method,suffix,body)=>{
    const request=new Request('https://relay.invalid'+path+suffix,{method,headers:{'Content-Type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
      body:body&&JSON.stringify(body)});
    const response=await handleRelayRequest(request,env);
    assert.ok(response.ok,method+' returned '+response.status);
    return response.status===204?true:response.json();
  };
  if(relay==='register'){
    const id=random(),read=random(),write=random();
    const p={mailbox_id:id,read_capability_hash:await sha256Base64Url(read),write_capability_hash:await sha256Base64Url(write),
      proof_timestamp:Math.floor(Date.now()/1000),proof_nonce:'0'};
    for(let i=1;!await verifyRegistrationProof(p,env);i++)p.proof_nonce=String(i);
    await call('POST','',p);
    return {id,read,write};
  }
  const endpoint='/'+mailbox+'/envelopes';
  if(relay==='upload'){
    const data=Buffer.from(frame.ciphertext,'base64url');
    assert.ok([1024,4096,16384,65536,262144,1048576].includes(data.length));
    assert.equal(data.length,frame.size);
    for(const needle of [text,name,'Мария','private-sample.txt','только на моём устройстве']) assert.equal(data.includes(Buffer.from(needle)),false);
    stats.uploads++;stats.max=Math.max(stats.max,data.length);
    const response=await call('POST',endpoint,{envelope_id:frame.id,ciphertext:frame.ciphertext,padded_size:frame.size});
    assert.equal(response.envelope_id,frame.id);
    return true;
  }
  if(relay==='erase')return call('DELETE',endpoint+'/'+envelope);
  assert.equal(relay,'page');
  const page=await call('GET',endpoint+'?after='+after);
  return page.envelopes.map(e=>[e.sequence,{id:e.envelope_id,ciphertext:e.ciphertext,size:e.padded_size}]);
}
const children=[];
function engine(label){
  const child=spawn(example,[],{env:{...process.env,TAKT_PRIVATE_FIXTURE:join(temp,label,'private-test')},stdio:['pipe','pipe','inherit']});
  children.push(child);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=v=>child.stdin.write(JSON.stringify(v)+'\n');
  const next=async payload=>{
    send(payload);
    for(;;){
      const line=await lines.next();
      assert.equal(line.done,false);
      const data=JSON.parse(line.value);
      if(!data.relay) return data;
      try{send(await relay(data));}
      catch(e){stats.errors.push(e.message);send(null);}
    }
  };
  let prev=Promise.resolve();
  return payload=>(prev=prev.then(()=>next(payload)));
}
const browser=await chromium.launch({executablePath:process.env.TAKT_BROWSER||undefined,headless:true});
const shot=async (page,label)=>{
  const dialog=page.locator('.private-review');
  const overflow=await dialog.evaluate(d=>[d,...d.querySelectorAll('.pr-pane,.pr-content,.pr-row,.pr-thread,.pr-device')].filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className));
  assert.deepEqual(overflow,[],label);
  if(process.env.TAKT_PRIVATE_SHOTS){
    const dir=resolve(process.env.TAKT_PRIVATE_SHOTS);mkdirSync(dir,{recursive:true});
    await dialog.screenshot({path:join(dir,label+'.jpg'),quality:80,animations:'disabled'});
  }
};
async function setup(width,height,label){
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:width>820?.8:1});
  page.setDefaultTimeout(16000);
  page.on('pageerror',error=>stats.errors.push(error.message));
  await page.route('**/*',route=>route.request().url()==='https://client.invalid/'
    ? route.fulfill({status:200,contentType:'text/html',body:'<html></html>'}):route.abort());
  await page.goto('https://client.invalid/');
  await page.exposeFunction('fixturePrivate',engine(label));
  await page.setContent('<html data-app-shell="native" data-theme="'+(width>820?'dark':'light')+'"><body><div id="messenger-app"><dialog class="privacy-dialog" open><section class="privacy-shell"><button type="button">Назад</button></section></dialog></div></body></html>');
  await page.addStyleTag({path:'static/css/messenger.css'});
  await page.addStyleTag({path:'native-shell/private-review.css'});
  await page.evaluate(()=>{
    window.__TAURI__={core:{invoke:async(cmd,{request})=>{
      if(cmd!=='private_review_command')throw Error('Unexpected command');
      const response=await window.fixturePrivate(request);
      if (response.error) throw response.error;
      return response.result;
    }}};
  });
  await page.addScriptTag({path:'native-shell/private-review.js'});
  await page.evaluate(()=>{
    window.fixtureGeneration=1;
    window.TaktPrivateReview.mount({
      app:document.querySelector('#messenger-app'),privacyDialog:document.querySelector('.privacy-dialog'),
      openAppDialog:dialog=>dialog.showModal(),getUserId:()=>22,getSessionGeneration:()=>window.fixtureGeneration,
      selection:()=>[{name:'Миша',time:100,text:'Старое сообщение'}],
    });
    document.querySelector('[data-private-entry]').click();
  });
  const dialog=page.locator('.private-review');
  const click=(name,exact=true)=>dialog.getByRole('button',{name,exact}).first().click();
  const fill=(name,value)=>dialog.getByLabel(name,{exact:true}).fill(value);
  const visible=text=>dialog.getByText(text,{exact:true}).first().waitFor();
  const credentials=async()=>[await dialog.locator('.pr-field textarea[readonly]').inputValue(),await dialog.locator('.pr-code').last().textContent()];
  const signIn=async first=>{
    if(first)await click('Первый запуск');
    const pass='synthetic test phrase '+label;
    await fill('Отдельная парольная фраза',pass);
    if(first)await fill('Повторите фразу',pass);
    await click(first?'Создать хранилище':'Открыть');
    await visible('Новый чат');
  };
  await signIn(true);
  return {page,dialog,click,fill,visible,credentials,signIn};
}
try{
  const a=await setup(1366,768,'a');
  const b=await setup(360,780,'b');
  await b.click('Подключиться');
  await b.click('Создать запрос');
  const [packet,code]=await b.credentials();
  await a.click('Новый чат');
  await a.fill('Название чата',name);
  await a.fill('Имя этого устройства','Мария');
  await a.click('Создать');
  await a.click('Устройства');
  await a.click('Добавить устройство');
  await a.fill('Имя устройства','Миша');
  await a.fill('Запрос устройства',packet);
  await a.fill('Код, полученный отдельно','1111');
  await a.click('Подтвердить');
  await a.dialog.locator('.pr-error').waitFor();
  await a.fill('Код, полученный отдельно',code);
  await a.click('Подтвердить');
  const [reply,check]=await a.credentials();
  await b.click('Получен ответ');
  await b.fill('Ответ создателя',reply);
  await b.fill('Код, полученный отдельно',check);
  await b.click('Проверить и подключиться');
  await b.visible('Устройства');
  await a.click('К чату');
  const pump=async()=>{
    for(const peer of [b,a,a,b]) {
      await peer.click('Обновить');
      await peer.page.waitForTimeout(125);
    }
  };
  await pump();
  await b.visible('Отправить');
  const controlUploads = stats.uploads;
  await a.click('Устройства');
  await a.click('Повторить доставку состава');
  await a.click('Отмена');
  assert.equal(stats.uploads,controlUploads);
  await a.click('Повторить доставку состава');
  await a.click('Повторить');
  await a.visible('Отправить');
  await pump();
  assert.equal(stats.uploads,controlUploads+1);
  await b.visible('Отправить');
  await a.fill('Сообщение',text);
  disconnect=true;
  await a.click('Отправить');
  await a.visible(text);
  assert.equal(await b.dialog.getByText(text).count(),0);
  await a.click('Закрыть и заблокировать');
  await a.page.locator('[data-private-entry]').click();
  await a.signIn(false);
  // Reconnecting from the unlocked list must deliver the outgoing item
  // and refresh the other list in place. No explicit refresh or open.
  disconnect=false;
  await b.click('Назад');
  const savedFocus = b.dialog.getByRole('button',{name:'Новый чат',exact:true});
  await savedFocus.focus();
  await b.dialog.getByText('Сообщений · 1',{exact:true}).waitFor({timeout:22000});
  assert.equal(await savedFocus.evaluate(node=>document.activeElement===node),true);
  assert.equal(await b.dialog.getByText(text).count(),0);
  await b.click(name,false);
  await a.click(name,false);
  await pump();
  await b.visible(text);
  assert.equal(await b.dialog.locator('.pr-text').count(),1);
  await b.click('Действия с сообщением');
  await b.click('Ответить');
  await b.fill('Сообщение','Да, в семь!');
  await b.click('Отправить');
  await b.visible('Да, в семь!');
  await pump();
  await a.visible('Да, в семь!');
  await b.click('Действия с сообщением');
  await b.dialog.locator('.pr-actions').waitFor();
  const reaction=b.dialog.locator('.pr-actions .pr-row:first-child button').first();
  assert.equal(await reaction.textContent(),'❤️');
  await reaction.click();
  await pump();
  await a.dialog.locator('.pr-reactions').waitFor();
  await shot(a.page,'desktop');
  await shot(b.page,'mobile');
  await b.page.setViewportSize({width:320,height:660});
  await shot(b.page,'narrow');
  await a.dialog.locator('input[type=file]').setInputFiles({name:'private-sample.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
  await a.click('Отправить');
  await pump();
  await b.visible('↓ private-sample.txt');
  await b.click('Устройства');
  await shot(b.page,'devices');
  await b.click('Назад');
  await b.visible('Отправить');
  await b.fill('Сообщение','только на моём устройстве');
  await b.click('Закрыть и заблокировать');
  await b.page.locator('[data-private-entry]').click();
  await b.signIn(false);
  await b.click(name,false);
  await b.dialog.getByLabel('Сообщение',{exact:true}).waitFor();
  assert.equal(await b.dialog.getByLabel('Сообщение',{exact:true}).inputValue(),'только на моём устройстве');
  await b.click('Назад');
  await b.click('Перенести сообщения');
  await b.fill('Название архива','Мои записи');
  await b.dialog.getByText('Миша · Старое сообщение').click();
  await b.dialog.getByText('Сохранить выбранные сообщения',{exact:false}).click();
  await b.click('Сохранить на устройстве');
  await b.visible('Старое сообщение');
  await b.page.evaluate(()=>{window.fixtureGeneration++;});
  await b.click('Назад');
  await b.dialog.waitFor({state:'hidden'});
  assert.equal((await b.dialog.textContent()).trim(),'');
  assert.equal(await b.page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('Старое сообщение')),false);
  assert.deepEqual(stats.errors,[]);
  console.log('Passed native MLS UI and local relay, including unopened rooms, offline restart, pairing, reply, reaction, file, archive and account change.',stats.uploads,'opaque uploads.');
} catch(error) {
  for (const page of browser.contexts().flatMap(c=>c.pages())){
    console.error('Private audit step',await page.locator('.pr-actions').count(),await page.locator('.private-review').getAttribute('data-screen').catch(()=>''),await page.locator('.pr-feedback').textContent().catch(()=>''));
  }
  console.error('Runtime errors',stats.errors.slice(0,3));
  throw error;
} finally{
  for(const child of children)child.stdin.end();
  await browser.close();
  database.close();
}
