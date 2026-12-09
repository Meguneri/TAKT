import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdirSync,openSync,closeSync,existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {resolveAuditPython} from './audit-python.mjs';
const root=process.cwd(),output=resolve(root,'output/ui-audit',`wk-picker-${Date.now()}`);mkdirSync(output,{recursive:true});
const port=await new Promise(done=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>done(p));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_FCM_SERVICE_ACCOUNT_JSON:'',TAKT_FCM_SERVICE_ACCOUNT_FILE:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
env.TAKT_WK_PICKER_AUDIT='1';
const fd=openSync(resolve(output,'server.log'),'w');const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{env,stdio:['pipe',fd,fd]});closeSync(fd);
try{
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/version')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  const login=await fetch(base+'/api/auth/demo',{method:'POST'}),auth=await login.json();
  const cookie=login.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const headers={'Cookie':cookie,'Content-Type':'application/json','X-CSRF-Token':auth.csrf_token};
  const state=await(await fetch(base+'/api/state',{headers})).json();
  const appearance=await fetch(base+'/api/preferences/appearance',{method:'PATCH',headers,body:JSON.stringify({theme:'kda-firestar',message_color:'auto',expected_updated_at:state.appearance?.updated_at??null})});
  if(!appearance.ok)throw Error('Could not prepare WK theme');
  for(let n=0;n<70;n++){
    const sent=await fetch(base+'/api/chats/1/messages',{method:'POST',headers,body:JSON.stringify({body:'Проверка длинного диалога '+n+' — '.repeat(40)})});
    if(!sent.ok)throw Error('Could not prepare WK history');
  }
  const statusPath=resolve(output,'wk-status.txt');
  const arch=process.arch==='arm64'?'aarch64':'x86_64';
  const target=process.env.CARGO_TARGET_DIR||resolve(process.env.HOME,'Library/Caches/Takt-build',`macos-cargo-target-${arch}`);
  const child=spawn('cargo',['run','--manifest-path','src-tauri/Cargo.toml','--locked','--release','--example','macos_picker_regression'],{env:{...process.env,TAKT_WK_FIXTURE_URL:base+'/__audit/wk-start',TAKT_WK_FIXTURE_STATUS:statusPath,TAKT_UPDATER_PUBLIC_KEY:readFileSync('scripts/takt-updater.pub','utf8').trim(),CARGO_TARGET_DIR:target},stdio:'inherit'});
  const result=await new Promise((done,reject)=>{child.on('error',reject);child.on('exit',done);});
  const status=existsSync(statusPath)?readFileSync(statusPath,'utf8').trim():'page did not report';
  if(result!==0||status!=='pass')throw Error(`WK picker did not confirm success (last stage: ${status})`);
}finally{server.stdin.end();await new Promise(done=>{if(server.exitCode!==null)return done();server.once('exit',done);});console.log(output);}
