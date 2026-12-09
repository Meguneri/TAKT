import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/conversation-presence.js',import.meta.url),'utf8');
const now=new Date(2026,8,5,12,0);
class Clock extends Date { constructor(...args){super(...(args.length?args:[now.getTime()]));}static now(){return now.getTime();} }
const context=vm.createContext({Date:Clock,Intl,getLocale:()=> 'ru-RU',tr:ru=>ru,formatTime:v=>new Date(v).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})});
vm.runInContext(source.slice(source.indexOf('  const formatPresence ='),source.indexOf('  const syncHeaderPresence ='))+'globalThis.format=formatPresence;',context);
test('presence distinguishes today, yesterday, older days and previous years',()=>{
 const status=(y,m,d,h)=>context.format({last_seen:new Date(y,m,d,h,40).toISOString()});
 assert.match(status(2026,8,5,8),/08:40$/);
 assert.match(status(2026,8,4,22),/вчера в 22:40$/);
 assert.match(status(2026,8,1,22),/1 сент.*22:40/);
 assert.match(status(2025,8,1,22),/2025/);
 assert.equal(context.format({online:true}),'в сети');
 assert.equal(context.format({last_seen:'invalid'}),'не в сети');
});
