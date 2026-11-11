import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdirSync,openSync,closeSync,readFileSync} from 'node:fs';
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
  const child=spawn('cargo',['run','--manifest-path','src-tauri/Cargo.toml','--locked','--release','--example','macos_picker_regression'],{env:{...process.env,TAKT_WK_FIXTURE_URL:base,TAKT_WK_FIXTURE_STATUS:resolve(output,'wk-status.txt'),TAKT_UPDATER_PUBLIC_KEY:readFileSync('scripts/takt-updater.pub','utf8').trim(),CARGO_TARGET_DIR:resolve(process.env.HOME,'Library/Caches/Takt/build-cache/macos-cargo-target-aarch64')},stdio:'inherit'});
  const result=await new Promise((done,reject)=>{child.on('error',reject);child.on('exit',done);});if(result!==0)process.exitCode=1;
}finally{server.stdin.end();await new Promise(done=>{if(server.exitCode!==null)return done();server.once('exit',done);});console.log(output);}
