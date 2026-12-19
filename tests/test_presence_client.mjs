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

test('a long chat list reuses day formatters across contacts without mixing languages or years', () => {
  let locale = 'ru-RU', constructions = 0;
  const window = {};
  class CountingFormat extends Intl.DateTimeFormat {
    constructor(...args) { super(...args); constructions++; }
  }
  vm.runInNewContext(source, { window, Date: Clock, Intl: { DateTimeFormat: CountingFormat } });
  const { formatPresence } = window.TaktConversationPresence({
    getLocale: () => locale, tr: (ru, en) => locale === 'ru-RU' ? ru : en, formatTime: () => '08:40',
  });
  for (locale of ['ru-RU', 'en-GB']) {
    for (const year of [2026, 2025]) {
      const date = new Date(year, 8, 1, 8, 40);
      const day = new Intl.DateTimeFormat(locale, {
        day: 'numeric', month: 'short', ...(year === 2025 ? { year: 'numeric' } : {}),
      }).format(date);
      for (let index = 0; index < 100; index++) {
        assert.equal(formatPresence({ id: index + 1, last_seen: date.toISOString() }),
          locale === 'ru-RU' ? `в сети ${day} в 08:40` : `last seen ${day} at 08:40`);
      }
    }
  }
  assert.equal(constructions, 4);
});

test('refreshing a visible chat only writes changed online dots in the list and header', () => {
  const window = { TaktConversationCards: () => ({}) };
  vm.runInNewContext(source + readFileSync(new URL('../static/js/conversation-list.js', import.meta.url), 'utf8'), { window });
  const chat = { id: 7, kind: 'direct', online: false };
  const getState = () => ({ chats: [chat] });
  let writes = 0;
  const dot = () => ({ value: true, get hidden() { return this.value; }, set hidden(value) { this.value = value; writes++; } });
  const first = dot(), second = dot(), classList = { toggle() {} };
  const card = { classList, dataset: { chatId: '7' }, querySelector: key => key === '.avatar .online-dot' ? first : null };
  const { refreshHeaderStatus, formatPresence, activeRemoteTypers } = window.TaktConversationPresence({
    getState, getChatId: () => 7, tr: ru => ru, remoteTypingByChat: new Map(),
    headerAvatar: { classList, querySelector: () => second }, headerStatus: { classList }, chatPanel: { classList },
  });
  const { syncVisibleChatCardStatuses } = window.TaktConversationList({
    list: { querySelectorAll: () => [card] }, getState, formatPresence, activeRemoteTypers,
  });
  for (const online of [false, true, true, false]) {
    chat.online = online;
    syncVisibleChatCardStatuses();
    refreshHeaderStatus();
    assert.equal(first.hidden, !online);
    assert.equal(second.hidden, !online);
  }
  assert.equal(writes, 4);
});

test('short Russian presence fits the header and uses the correct group noun', () => {
  for (const [count,noun] of [[1,'участник'],[2,'участника'],[4,'участника'],[11,'участников'],[14,'участников'],[21,'участник'],[23,'участника']]) {
    assert.equal(context.format({kind:'group',member_count:count,online_count:0}),count+' '+noun);
  }
  assert.equal(context.format({last_seen:new Date(now-5*60000).toISOString()}),'в сети 5 мин назад');
});
