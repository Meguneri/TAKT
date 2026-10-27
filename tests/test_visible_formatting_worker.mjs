import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {visibleMessageText,replyQuoteMatches} from '../dist/server/index.js';
const cases=JSON.parse(readFileSync(new URL('./fixtures/formatted-visible-text.json',import.meta.url),'utf8'));
const context=vm.createContext({window:{},URL});
vm.runInContext(readFileSync(new URL('../static/js/text-formatting.js',import.meta.url),'utf8'),context);
test('browser and Worker validate visible excerpts across formatting with the same fixtures',()=>{
  for(const [wire,visible]of cases){
    assert.equal(context.window.TaktTextFormatting.plain(context.window.TaktTextFormatting.parse(wire)),visible);
    assert.equal(visibleMessageText(wire),visible);
    const quote=visible.replace(/(?:https?:\/\/|mailto:)[^\s<>]+|:hots_[a-z]+_[a-z]+:|[\\[\]*_~|`>]/g,value=>value.length===1?'\\'+value:value);
    assert.equal(replyQuoteMatches(wire,quote),true);
    assert.equal(replyQuoteMatches(wire,'поддельный фрагмент'),false);
  }
  assert.equal(replyQuoteMatches('настоящее сообщение','```\n\n```'),false);
});
