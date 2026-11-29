import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/message-rows.js',import.meta.url),'utf8');
const start=source.indexOf('  const isSingleEmoji =');
const context=vm.createContext({hasHotsEmoji:()=>false});
vm.runInContext(source.slice(start,source.indexOf('  const isCompactMessage =',start))+'globalThis.single=isSingleEmoji;',context);
test('single emoji recognizes joined families, flags, modifiers and keycaps',()=>{
 for(const text of ['💕',' ❤️ ','👨‍👩‍👧‍👦','👍🏽','🇷🇺','1️⃣'])assert.equal(context.single(text),true,text);
 for(const text of ['', 'hello 💕','💕💕','1','text','🙂 hello'])assert.equal(context.single(text),false,text);
});
