import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdirSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
const messenger=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const cardsSource=messenger.slice(messenger.indexOf('  const renderChats ='),messenger.indexOf('  const renderFeeds ='));
const template=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
const header=template.match(/<header class="chat-header">[\s\S]*?<\/header>/)[0];
const names=['🌿 Очень длинное имя собеседника с эмодзи 🌿','ОченьДлинноеИмяБезПробелов'.repeat(6),'👩🏽‍🚀✨'.repeat(24)];
const cases=[{width:320},{width:390},{width:820},{width:900},{width:1280},{width:1920},{width:390,scale:2},{width:1280,scale:2},{width:390,platform:'android'},{width:1280,platform:'windows'},{width:860,platform:'macos'},{width:1470,platform:'macos'},{width:860,scale:2,platform:'macos'}];

test('long names retain metadata, compact cards, header actions and full profile names',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    for(const {width,scale=1,platform=''} of cases) for(const theme of ['light','cosmos','kda-firestar','aestryon']) {
      const page=await browser.newPage({viewport:{width,height:1000},isMobile:width<821,hasTouch:width<821});
      try {
        const listWidth=platform==='macos'?(width<=1180?268:304):Math.min(width,420);
        await page.setContent(`<html data-theme="${theme==='light'?'light':'dark'}" data-theme-variant="${theme}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>
          html{font-size:${16*scale}px}body{margin:0;overflow:auto}.fixture{width:${listWidth}px}.list-panel{width:100%}.header-fixture,.message-fixture{width:${Math.min(width,740)}px}.message-fixture{padding:10px}
        </style><main class="messenger-app"><div class="fixture"><section class="list-panel"><div class="list-header" data-list-view="chats"></div><div class="inbox-list"></div></section></div><div class="header-fixture">${header}</div><div class="message-fixture"><article class="message-row"><span class="message-author-avatar">A</span><div class="message-content"><button class="message-author"><strong></strong></button><div class="message-bubble-line"><div class="message-bubble-stack"><div class="message-bubble"><p>Короткое сообщение</p><div class="message-meta">15:19</div></div></div></div></div></article></div><div class="peer-profile-shell" style="width:280px"><div class="peer-profile-main"><strong></strong></div></div></main></html>`);
        if(platform) await page.evaluate(platform=>{document.documentElement.dataset.appShell='native';document.documentElement.dataset.nativePlatform=platform;},platform);
        await page.evaluate(({names,cardsSource})=>{
          const make=(tag,cls='',text)=>{const e=document.createElement(tag);e.className=cls;if(text!==undefined)e.textContent=text;return e;};
          const state={current_user:{id:99},chats:names.map((title,i)=>({id:i+1,title,kind:'direct',unread_count:12,last_message:'Вы: Фото',updated_at:'2026-12-01T15:19:00'}))};
          const globals={list:document.querySelector('.inbox-list'),serverState:state,activeChatId:1,currentLocale:'ru',make,tr:ru=>ru,iconMarkup:()=>'…',formatTime:()=>'15:19',chatCardMediaPreview:()=>make('span','chat-card-preview','Вы: Фото'),captureListAvatars:()=>new Map(),reuseListAvatar:(cache,id,cls)=>make('div',cls,'A'),syncAttentionIndicator(){},chatShownInChats:()=>true,chatListStatus:()=>({typing:false,text:'был(а) в сети 18 мин назад'}),renderChatCardStatus:(node,status)=>node.textContent=status.text};
          const render=new Function(...Object.keys(globals),cardsSource+'return {renderChats, renderSpaces};')(...Object.values(globals));
          render.renderChats();
          document.querySelector('.chat-person strong').textContent=names[1];
          document.querySelector('.chat-person > span').textContent='был(а) в сети 18 мин назад';
          document.querySelector('.message-author strong').textContent=names[1];
          document.querySelector('.peer-profile-main strong').textContent=names[1];
          window.renderNames=render;
          window.nameState=state;
        },{names,cardsSource});
        const result=await page.evaluate(()=>{
          const rect=n=>n.getBoundingClientRect();
          const outside=(a,b)=>a.left<b.left-1||a.right>b.right+1;
          const overlap=(a,b)=>Math.min(a.right,b.right)>Math.max(a.left,b.left)+1&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)+1;
          const cards=[...document.querySelectorAll('.view-card')].map(card=>{
            const name=card.querySelector('strong'),time=card.querySelector('time'),badge=card.querySelector('.view-card-count'),box=rect(card);
            return {nameOutside:outside(rect(name),box),timeOutside:outside(rect(time),box),overlap:overlap(rect(name),rect(time)),badgeOverlap:overlap(rect(name),rect(badge)),height:box.height,ellipsis:getComputedStyle(name).textOverflow,clipped:name.scrollWidth>name.clientWidth,title:name.title,text:name.textContent};
          });
          const trigger=document.querySelector('.chat-profile-trigger'),person=document.querySelector('.chat-person strong'),actions=document.querySelector('.chat-actions'),head=document.querySelector('.chat-header');
          const author=document.querySelector('.message-author'),profile=document.querySelector('.peer-profile-main strong');
          return {cards,header:{outside:outside(rect(person),rect(trigger)),actionsOutside:outside(rect(actions),rect(head)),overlap:overlap(rect(person),rect(actions)),clipped:person.scrollWidth>person.clientWidth},author:{outside:outside(rect(author),rect(author.parentElement)),clipped:author.scrollWidth>author.clientWidth},profileOutside:outside(rect(profile),rect(profile.parentElement)),pageOverflow:document.documentElement.scrollWidth>innerWidth+1};
        });
        const detail=JSON.stringify({width,scale,theme,platform,result});
        for(const card of result.cards) {
          assert.equal(card.nameOutside||card.timeOutside||card.overlap||card.badgeOverlap,false,detail);
          assert.equal(card.ellipsis,'ellipsis',detail);assert.equal(card.clipped,true,detail);
          assert.equal(card.title,card.text,'Desktop hover must expose the full name');
        }
        assert.ok(Math.max(...result.cards.map(c=>c.height))-Math.min(...result.cards.map(c=>c.height))<1,detail);
        assert.equal(result.header.outside||result.header.actionsOutside||result.header.overlap,false,detail);
        assert.equal(result.header.clipped,true,detail);
        assert.equal(result.author.outside,false,detail);assert.equal(result.author.clipped,true,detail);
        assert.equal(result.profileOutside||result.pageOverflow,false,detail);
        assert.equal(await page.evaluate(()=>{
          window.nameState.chats.forEach(chat=>{chat.unread_count=0;});
          window.renderNames.renderChats();
          return [...document.querySelectorAll('.view-card')].every(card=>
            card.querySelector('strong').getBoundingClientRect().right+3<=card.querySelector('time').getBoundingClientRect().left);
        }),true,'Read chats also reserve space for the time: '+detail);
        if(platform==='macos') assert.equal(await page.locator('.view-card-menu-button').first().isVisible(),false);
        // A server-side rename must refresh both displayed text and the full-name hint.
        assert.equal(await page.evaluate(()=>{window.nameState.chats[0].title='Новое имя';window.renderNames.renderChats();return document.querySelector('.view-card strong').title;}),'Новое имя');
        if(process.env.TAKT_LONG_NAMES_SCREENSHOTS && scale===1 && [390,1280].includes(width) && theme==='cosmos') {
          mkdirSync('output/ui-audit/long-names',{recursive:true});
          await page.screenshot({path:`output/ui-audit/long-names/${width}.png`,fullPage:true});
        }
        assert.equal(await page.evaluate(()=>{
          window.nameState.chats.forEach(chat=>{chat.kind='group';chat.member_count=124;});
          window.renderNames.renderSpaces();
          return [...document.querySelectorAll('.view-card')].every(card=>{
            const title=card.querySelector('strong'),count=card.querySelector('time');
            return title.title===title.textContent && title.getBoundingClientRect().right+3<=count.getBoundingClientRect().left;
          });
        }),true,'Group names must also respect the member-count column: '+detail);
      } finally {await page.close();}
    }
  } finally {await browser.close();}
});
