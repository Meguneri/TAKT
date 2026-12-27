import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const source = read('static/js/pinterest-space.js');
const functions = source.slice(source.indexOf('  const pinterestPinUrl ='), source.indexOf('  const openPinterestShare ='));
const policy = vm.runInNewContext(`${functions}; ({pinterestPinUrl, pinterestDraftText, destinationKey})`, {URL});

test('Pinterest handoff only accepts canonical pin links, stripping tracking', () => {
  assert.equal(policy.pinterestPinUrl('https://ru.pinterest.com/pin/123?utm=abc'), 'https://www.pinterest.com/pin/123/');
  assert.equal(policy.pinterestPinUrl('https://www.pinterest.com/pin/123/?secret=hidden#tracking'), 'https://www.pinterest.com/pin/123/');
  for (const url of ['https://www.pinterest.com/login/', 'https://pinterest.com.evil.test/pin/123/', 'tauri://localhost/', 'javascript:alert(1)',
    'https://user:pass@www.pinterest.com/pin/123/', 'https://www.pinterest.com/pin/abc/', 'http://www.pinterest.com/pin/123/',
    'https://www.pinterest.com:8080/pin/123/', 'https://www.pinterest.com/pin/123//', 'https://other.pinterest.com/pin/123/',
    'https://www.pinterest.com/pin//pin/123/']) assert.equal(policy.pinterestPinUrl(url), '');
});
test('Pinterest appends to the existing draft without trimming its text', () => {
  for (const body of ['', 'existing', ' existing  ', 'existing\n']) {
    const result = policy.pinterestDraftText(body, 'https://www.pinterest.com/pin/123/');
    assert.ok(result.startsWith(body));
    assert.equal(result, `${body}${body && !body.endsWith('\n') ? '\n' : ''}https://www.pinterest.com/pin/123/`);
  }
  const handoff = source.slice(source.indexOf('  const addPinterestToDraft ='), source.indexOf('  const toolbarActions ='));
  assert.ok(!/\/api\/messages|sendMessage\(|playSound\('sent'\)/.test(handoff), 'Handoff must never send a message');
  assert.match(handoff, /scheduleDraftSave\(\)/);
  assert.match(handoff, /messageTextLength\(body\) > messageTextLimit/);
  assert.match(handoff, /ownsPinterestSession\(share\)/);
  assert.ok(!/clearReply\(|composerAttachments\s*=/.test(handoff));
});
test('External Pinterest child has no native capabilities or messenger transport', () => {
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  for (const overrides of [{}, JSON.parse(read('src-tauri/tauri.macos.conf.json')), JSON.parse(read('src-tauri/tauri.android.conf.json'))]) {
    const windows = overrides.app?.windows || config.app.windows;
    assert.deepEqual(windows.map(win => win.label), ['main']);
  }
  for (const file of readdirSync(new URL('../src-tauri/capabilities/', import.meta.url)).filter(v => v.endsWith('.json'))) {
    const cap = JSON.parse(read(`src-tauri/capabilities/${file}`));
    if (cap.platforms && !cap.platforms.includes('macOS')) continue;
    // Tauri 2 matches a window OR a webview. A window grant also covers
    // pinterest-site inside main, even if a webview label is specified.
    assert.deepEqual(cap.windows || [], [], file);
    assert.deepEqual(cap.webviews, ['main'], file);
  }
  const native = read('src-tauri/src/pinterest.rs');
  assert.match(native, /data_store_identifier\(owner\.store_id\(\)\)/);
  assert.match(native, /if \*active != Some\(owner\)/);
  assert.match(native, /SITE_SERIAL\.load\(Ordering::SeqCst\) != serial/);
  assert.doesNotMatch(native, /emit_to\("main", "pinterest-share"/);
  assert.match(native, /if let Some\(site\) = app.get_webview\(SITE\)/, 'Reopening must reuse the embedded site');
  assert.match(native, /app.get_window\("main"\).*add_child/);
  assert.match(native, /origin.y \+ rect.y \* sy/, 'Use the actual main WKWebView origin, not a guessed titlebar inset');
  assert.ok(!native.includes('initialization_script'), 'Never inject a Takt bridge into the remote site');
  assert.match(read('src-tauri/src/lib.rs'), /context.webview_label\(\) != "main"/);
  assert.ok(!native.includes('WebviewUrl::App("pinterest.html"'), 'Pinterest is not a separate overlay window');
  assert.match(source, /pinterestEntry.hidden = !packagedMac/);
});

test('Embedded space stays inside Takt with an unobscured compact toolbar', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    for (const width of [860, 1280, 1920]) for (const theme of ['light', 'dark', 'cosmos']) {
      const page = await browser.newPage({viewport: {width, height: 820}});
      await page.emulateMedia({reducedMotion: 'reduce'});
      const html = read('templates/messenger.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
      // Measure settled layout only. The separate release motion audit covers
      // real entrance/theme transitions; CPU contention must not sample mid-fade.
      await page.setContent(html.replace('</head>', `<style>${read('static/css/messenger.css')} * {transition:none!important;animation:none!important}</style></head>`));
      await page.evaluate(theme => {
        document.documentElement.dataset.appShell = 'native';
        document.documentElement.dataset.nativePlatform = 'macos';
        document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
        document.documentElement.dataset.themeVariant = theme === 'cosmos' ? 'cosmos' : '';
        document.querySelector('.messenger-app').classList.remove('is-booting');
      }, theme);
      await page.waitForTimeout(30);
      const chatBefore = await page.locator('.chat-panel').boundingBox();
      await page.evaluate(() => {
        document.querySelector('[data-action="pinterest-open"]').hidden = false;
        document.querySelector('[data-pinterest-space]').hidden = false;
        document.querySelector('.app-shell').classList.add('is-pinterest-open');
      });
      const geometry = await page.evaluate(() => {
        const rect = selector => {const r = document.querySelector(selector).getBoundingClientRect(); return {x:r.x, y:r.y, right:r.right, bottom:r.bottom, width:r.width, height:r.height};};
        return {rail:rect('.nav-rail'), space:rect('.pinterest-space'), toolbar:rect('.pinterest-toolbar'), site:rect('.pinterest-surface'), shell:rect('.app-shell'),
          buttons:[...document.querySelectorAll('.pinterest-toolbar button')].every(el => {const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),
          overflow:document.querySelector('.pinterest-toolbar').scrollWidth > document.querySelector('.pinterest-toolbar').clientWidth};
      });
      assert.ok(Math.abs(geometry.space.x - geometry.rail.right) < 2);
      assert.ok(geometry.site.y >= geometry.toolbar.bottom - 1);
      assert.ok(geometry.site.bottom <= geometry.shell.bottom + 1);
      assert.ok(geometry.buttons && !geometry.overflow);
      assert.equal(await page.locator('.pinterest-toolbar').getAttribute('data-tauri-drag-region'), 'deep');
      assert.equal(await page.locator('.pinterest-toolbar [data-tauri-drag-region]').count(), 0, 'Buttons must not become explicit drag targets');
      await page.evaluate(() => {document.querySelector('.app-shell').classList.remove('is-pinterest-open'); document.querySelector('[data-pinterest-space]').hidden = true;});
      await page.waitForTimeout(30);
      assert.deepEqual(await page.locator('.chat-panel').boundingBox(), chatBefore, 'Returning preserves chat geometry');
      await page.close();
    }
  } finally {await browser.close();}
});

test('Leaving Pinterest after a temporary modal hide still closes native auth windows', async () => {
  const sync = source.slice(source.indexOf('  const syncPinterestSurface ='), source.indexOf('  const openPinterestSpace ='));
  const calls = [];
  let modal = false;
  let releaseShow;
  const context = {embedded:true, pinInput:{}, packagedMac:true, pinterestReady:true, pinterestActive:true, pinterestOwner:{userId:7,generation:3},
    syncNavigationSemantics() {}, ownsPinterestSession: () => true, shell: {classList:{remove(){}}},
    serverState:{current_user:{id:7}}, currentView:'chats', pinterestSurfaceKey:'', pinterestSurfaceQueue:Promise.resolve(),
    pinterestRect:()=>({x:88,y:58,width:800,height:700}), document:{querySelector:()=>modal ? {} : null},
    profilePopover:{hidden:true}, pinterestStatus:{textContent:''}, pinterestSpace:{hidden:false},
    pinterestEntry:{classList:{remove(){}}}, app:{querySelector:()=>({classList:{remove(){}}}), querySelectorAll:()=>[]},
    window:{__TAURI__:{core:{invoke:async (_command, args)=>{
      assert.deepEqual([args.userId,args.generation], [7,3]);
      calls.push(args.action);
      if (args.action === 'show' && !releaseShow) await new Promise(resolve=>{releaseShow=resolve;});
    }}}}};
  vm.createContext(context);
  const functions = vm.runInContext(`${sync}; ({syncPinterestSurface, closePinterestSpace})`, context);
  functions.syncPinterestSurface(); await Promise.resolve(); await Promise.resolve();
  functions.closePinterestSpace();
  releaseShow(); await context.pinterestSurfaceQueue;
  assert.deepEqual(calls, ['show','leave'], 'Late native show must be followed by leave');
  assert.equal(context.pinterestSpace.hidden, true);
  context.pinterestActive=true; context.embedded=true; modal=true;
  functions.syncPinterestSurface(); await context.pinterestSurfaceQueue;
  assert.equal(calls.at(-1),'hide');
  functions.closePinterestSpace(); await context.pinterestSurfaceQueue;
  assert.equal(calls.at(-1),'leave', 'Null rect is not enough to deduplicate hide and leave');
  calls.length=0; modal=false; context.pinterestActive=true; context.embedded=true;
  functions.syncPinterestSurface(); await context.pinterestSurfaceQueue;
  functions.closePinterestSpace(); context.pinterestActive=true; context.embedded=true; functions.syncPinterestSurface();
  await context.pinterestSurfaceQueue;
  assert.deepEqual(calls,['show','leave','show'], 'Quick reopening must not discard closing the previous auth windows');
  assert.match(read('src-tauri/src/pinterest_windows.rs'), /Visibility::Suspended => window.hide\(\)/);
  assert.match(read('src-tauri/src/pinterest_windows.rs'), /Visibility::Left => \{[^}]*window\.destroy\(\)/);
  assert.match(read('src-tauri/src/pinterest.rs'), /pinterest_windows::current\(\) == Visibility::Left/);
});
test('Pinterest photos use the official site without a proxy or lossy rewrite', () => {
  const native = read('src-tauri/src/pinterest.rs');
  assert.match(native, /WebviewUrl::External/);
  assert.ok(!/image_proxy|thumbnail|jpeg_quality|blur\(|img\.src|srcset/.test(native));
});

test('a pending native pin cannot cross a switch or re-login, and reentry preserves the chosen draft', async t => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => route.abort());
  await page.setContent(read('templates/messenger.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, ''));
  await page.addScriptTag({content:source});
  await page.evaluate(() => {
    const app = document.querySelector('#messenger-app'), messageInput = app.querySelector('[data-message-input]');
    const action = name => app.querySelector('[data-action="pinterest-' + name + '"]');
    const make = (tag, className, text = '') => Object.assign(document.createElement(tag), {className, textContent:text});
    const chat = {id:3, kind:'direct', peer_user_id:44, title:'Test recipient'};
    const state = {current_user:{id:7}, chats:[chat]};
    window.calls = []; window.drafts = []; window.avatars = [];
    window.__TAURI__ = {event:{listen:async () => {}}, core:{invoke:async (command, options) => {
      const {userId,generation,action} = options;
      calls.push([userId,generation,action || command]);
      if (action === 'share') return new Promise(resolve => { window.reply = resolve; });
    }}};
    let generation = 0;
    const space = TaktPinterestSpace({
      app, messageInput, packagedMac:true, pinterestEntry:action('open'), profilePopover:app.querySelector('[data-profile-popover]'),
      getState:() => state, getSessionGeneration:() => generation, getChatId:() => chat.id, navigateToChat:async () => ({chat}),
      syncNavigationSemantics(){}, make, makeAvatar(...args) { avatars.push(args[3]); return make('span','avatar'); },
      openAppDialog:d => d.showModal(), messageTextLength:value => value.length, messageTextLimit:12000, tr:text => text,
      scheduleDraftSave:() => drafts.push([state.current_user.id, generation, messageInput.value]), showToast(){},
    });
    space.bindPinterestSpace();
    window.press = name => space.handlePinterestAction('pinterest-' + name, action(name));
    window.login = userId => {
      space.resetPinterestSession();
      state.current_user.id = userId; generation++;
      messageInput.value = ' Existing draft  ';
      press('open'); press('embed');
    };
    window.add = () => space.addPinterestToDraft(3);
    window.complete = () => { reply('https://ru.pinterest.com/pin/123/?private=drop#tracking'); window.reply = null; };
  });
  const login = async (id, generation) => {
    await page.evaluate(id => login(id), id);
    await page.waitForFunction(n => calls.some(([,g,action]) => g === n && action === 'show'), generation);
  };
  const dialog = page.locator('[data-pinterest-share-dialog]');
  await login(7, 1);
  for (const generation of [2, 3]) {
    await page.evaluate(() => press('share'));
    await login(8, generation);
    await page.evaluate(() => complete());
    assert.equal(await dialog.isVisible(), false);
  }
  await page.evaluate(() => { press('share'); complete(); });
  await dialog.waitFor({state:'visible'});
  await login(7, 4);
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await page.locator('[data-pinterest-chat-id]').count(), 0);
  await page.evaluate(() => { press('share'); complete(); });
  await dialog.waitFor({state:'visible'});
  await page.evaluate(() => add());
  assert.deepEqual(await page.evaluate(() => drafts), [[7, 4, ' Existing draft  \nhttps://www.pinterest.com/pin/123/']]);
  assert.deepEqual(await page.evaluate(() => avatars), [44, 44]);
  assert.deepEqual(await page.evaluate(() => calls.filter(([, , action]) => action === 'reset')),
    [[7, 1, 'reset'], [8, 2, 'reset'], [8, 3, 'reset']]);
  assert.equal(await dialog.isVisible(), false);
});

test('macOS auth popups isolate script handlers without replacing WebKit session or opener', () => {
  const native = read('src-tauri/src/pinterest.rs');
  const preparation = read('src-tauri/src/macos_popup.rs');
  assert.match(native, /macos_popup::prepare\(&features\)/);
  assert.match(native, /\.window_features\(features\)/);
  assert.match(native, /on_new_window\(move \|url, features\| popup_response\(&nested_handle/);
  assert.match(native, /if navigation_allowed\(&url\)/, 'Empty OAuth popup targets are allowed before navigating');
  assert.match(preparation, /target_configuration\s*\.setUserContentController\(&WKUserContentController::new\(mtm\)\)/);
  assert.ok(!/removeScriptMessageHandler|setWebsiteDataStore|setProcessPool|WKWebViewConfiguration::new/.test(preparation), 'Do not break the opener handlers, cookie session or supplied configuration');
  assert.match(read('src-tauri/examples/pinterest_popup_regression.rs'), /window\.opener\.postMessage/);
});

test('Actual draft handoff preserves text and only schedules draft persistence', async () => {
  const handoff = source.slice(source.indexOf('  const addPinterestToDraft ='), source.indexOf('  const toolbarActions ='));
  for (const mode of ['success', 'changed-account', 'too-long', 'blocked', 'new-block', 'deleted', 'restricted',
    'failed', 'superseded', 'rejoined', 'different-floor', 'old-button', 'removed', 'different-peer', 'different-chat']) {
    const input = {value: mode === 'too-long' ? 'x'.repeat(12000) : 'Already typed  ', focus() {}, dispatchEvent() {}};
    const calls = [];
    const group = ['restricted', 'rejoined', 'different-floor', 'old-button', 'removed'].includes(mode);
    const chat = group ? {id: 3, kind: 'group', events_after: 9, history_after: 8}
      : {id: 3, kind: 'direct', peer_user_id: 4, blocked_me: mode === 'blocked'};
    const state = {current_user: {id: 7}, chats: [chat]};
    const destinations = new Map([[3, policy.destinationKey(chat)]]);
    if (mode === 'old-button') chat.events_after++;
    const context = {URL, Event, messageInput: input, getState: () => state, getChatId: () => 3, ownsPinterestSession: (share) => share.userId === state.current_user.id,
      pendingShare: { url: 'https://www.pinterest.com/pin/123/', userId: 7, destinations }, destinationKey: policy.destinationKey,
      closePinterestShare() {calls.push('close');}, pinterestDraftText: policy.pinterestDraftText,
      pinterestShareList: {querySelectorAll() {return []; }}, pinterestShareDialog: {close() {calls.push('close'); }},
      async navigateToChat() {
        calls.push('navigate');
        const result = {chat: {...chat}};
        if (mode === 'changed-account') state.current_user.id = 8;
        if (mode === 'failed') return null;
        if (mode === 'superseded') return;
        if (mode === 'new-block') chat.blocked_me = true;
        if (mode === 'deleted') result.chat.peer_deleted = true;
        if (mode === 'restricted') result.chat.current_role = 'restricted';
        if (mode === 'rejoined') result.chat.events_after++;
        if (mode === 'different-floor') chat.history_after++;
        if (mode === 'removed') state.chats = [];
        if (mode === 'different-peer') chat.peer_user_id++;
        if (mode === 'different-chat') result.chat.id++;
        return result;
      },
      messageTextLength: value => Array.from(value).length, messageTextLimit: 12000,
      scheduleDraftSave() {calls.push('draft');}, showToast() {}, tr: value => value};
    const original = input.value;
    vm.createContext(context);
    const add = vm.runInContext(`${handoff}; addPinterestToDraft`, context);
    await add(3);
    if (mode === 'success') {
      assert.equal(input.value, `${original}\nhttps://www.pinterest.com/pin/123/`);
      assert.deepEqual(calls, ['navigate', 'draft', 'close']);
    } else {
      assert.equal(input.value, original, mode);
      assert.ok(!calls.includes('draft'), mode);
      if (mode === 'old-button' || mode === 'blocked') assert.deepEqual(calls, [], mode);
    }
  }
});

test('Pinterest launcher opens no webview until requested and can exit during native startup', async () => {
  const calls = [];
  let release;
  const node = () => ({classList:{add(){},remove(){}},focus(){},hidden:true,
    getBoundingClientRect:()=>({x:0,y:58,width:860,height:700})});
  const nodes = new Map();
  const app = {querySelector(selector) {
    if (!nodes.has(selector)) nodes.set(selector,node());
    return nodes.get(selector);
  }};
  const window = {__TAURI__:{core:{invoke:async (command,args) => {
    calls.push([command,args.action || args.url]);
    if (command === 'pinterest_open') await new Promise(resolve => { release = resolve; });
  }}}};
  vm.runInNewContext(source,{window,innerWidth:1000,innerHeight:800,document:{querySelector:()=>null}});
  const space = window.TaktPinterestSpace({app, packagedMac:true, profilePopover:node(), pinterestEntry:node(),
    getState:()=>({current_user:{id:3}}), getSessionGeneration:()=>1, syncNavigationSemantics(){}, tr:ru=>ru});
  const click = action => space.handlePinterestAction('pinterest-'+action,node());
  click('open');
  assert.equal(space.isPinterestActive(),true);
  assert.deepEqual(calls,[]);
  click('browser');
  assert.deepEqual(calls,[['open_external_url','https://www.pinterest.com/']]);
  click('embed');
  await new Promise(resolve => setImmediate(resolve));
  click('close');
  assert.equal(space.isPinterestActive(),false);
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.at(-1),['pinterest_control','leave']);
  assert.equal(calls.some(([,action]) => action === 'show'),false);
});

test('Mac launcher accepts pasted pins and Escape without native event support', async () => {
  const handlers = {};
  const element = {
    addEventListener(type, fn) { handlers[type] = fn; },
    classList: { add() {}, remove() {} }, focus() {}, replaceChildren() {},
  };
  const window = {};
  vm.runInNewContext(source, { window, document: { ...element, querySelector: () => null }, URL });
  let opened = false;
  const space = window.TaktPinterestSpace({
    app: { querySelector: () => element }, packagedMac: true, pinterestEntry: element,
    profilePopover: { hidden: true }, getState: () => ({current_user:{id:7}, chats:[]}),
    getSessionGeneration: () => 1, syncNavigationSemantics() {}, make: () => ({}),
    openAppDialog() { opened = true; }, tr: text => text, showToast: assert.fail,
  });
  space.bindPinterestSpace();
  space.handlePinterestAction('pinterest-open');
  handlers.keydown({ key:'Escape', preventDefault() {} });
  assert.equal(space.isPinterestActive(), false);
  space.handlePinterestAction('pinterest-open');
  element.value = 'https://www.pinterest.com/pin/123/';
  handlers.submit({preventDefault() {}});
  await Promise.resolve();
  assert.ok(opened);
});
