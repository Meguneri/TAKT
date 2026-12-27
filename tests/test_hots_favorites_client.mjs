import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../static/js/media-picker.js', import.meta.url), 'utf8');
const catalog = JSON.parse(readFileSync(new URL('../static/packs/hots/catalog.json', import.meta.url), 'utf8'));
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const hero = {provider: 'takt', provider_id: 'hots-arthas', kind: 'sticker', url: '/api/packs/hots/stickers-v1.svg#arthas',
  preview_url: '/api/packs/hots/stickers-v1.svg#arthas', title: 'Артас', width: 512, height: 512};

function harness(overrides = {}) {
  const stored = new Map(), requests = [], errors = [];
  const context = vm.createContext({
    hotsCatalog: catalog, hotsSticker: entry => ({...hero, provider_id: `hots-${entry.id}`}),
    favoriteMedia: new Map(), favoriteMutations: new Set(), favoritesAccountVersion: 0,
    mediaTab: 'favorite', mediaPicker: {hidden: false},
    syncFavoriteButtons() {}, syncFavoriteMessageMenu() {}, renderFavoriteResults() {}, showToast: error => errors.push(error),
    loadFavoriteMedia: async () => {},
    requestJson: async (path, options) => {
      requests.push([path, options.method]);
      const provider = path.includes('/takt/') ? 'takt' : 'giphy';
      if (options.method === 'DELETE') {stored.delete(provider); return {ok: true};}
      const item = provider === 'takt' ? hero : {...JSON.parse(options.body), provider, provider_id: 'hots-arthas'};
      stored.set(provider, item); return {favorite: item};
    }, ...overrides,
  });
  vm.runInContext(section('  const mediaFavoriteKey =', '  const favoriteItemFromControl =')
    + section('  const toggleMediaFavorite = async', '  const loadGiphyResults = async')
    + ';globalThis.api = {mediaFavoriteKey, favoriteItem, heroFavoriteItem, toggleMediaFavorite};', context);
  return {context, api: context.api, requests, errors};
}

test('HoTS and GIPHY with the same ID can be favorited and removed independently', async () => {
  const {context, api, requests} = harness();
  const local = api.favoriteItem(hero);
  const giphy = api.favoriteItem({...hero, provider: 'giphy', url: 'https://media.giphy.com/same.gif'});
  await api.toggleMediaFavorite(local); await api.toggleMediaFavorite(giphy);
  assert.deepEqual([...context.favoriteMedia.keys()].sort(), ['hots-arthas', 'takt:hots-arthas']);
  assert.deepEqual(requests, [['/api/media/favorites/takt/hots-arthas', 'PUT'], ['/api/media/favorites/giphy/hots-arthas', 'PUT']]);
  await api.toggleMediaFavorite(local);
  assert.deepEqual([...context.favoriteMedia.keys()], ['hots-arthas']);
  assert.equal(context.favoriteMutations.size, 0);
  assert.equal(api.heroFavoriteItem('takt:hots-arthas').provider, 'takt');
  assert.equal(api.heroFavoriteItem('takt:hots-unknown'), null);
});

test('a failed favorite operation restores the previous state', async () => {
  const {context, api, errors} = harness({requestJson: async () => {throw new Error('offline');}});
  await api.toggleMediaFavorite(api.favoriteItem(hero));
  assert.equal(context.favoriteMedia.size, 0);
  assert.equal(context.favoriteMutations.size, 0);
  const previous = api.favoriteItem(hero);
  context.favoriteMedia.set('takt:hots-arthas', previous);
  await api.toggleMediaFavorite(previous);
  assert.equal(context.favoriteMedia.get('takt:hots-arthas'), previous);
  assert.deepEqual(errors, ['offline', 'offline']);
});

test('reloading favorites explicitly opts into HoTS and preserves both providers', async () => {
  const paths = [];
  const {context} = harness({favoritesLoaded: false, favoriteLoadPromise: null,
    favoritesUserId: 1, favoriteRequestToken: 0, app: {querySelectorAll: () => []},
    requestJson: async path => {paths.push(path); return {favorites: [hero, {...hero, provider: 'giphy'}]};}});
  vm.runInContext(section('  const loadFavoriteMedia =', '  const renderFavoriteResults =')
    + ';globalThis.loadFavorites = loadFavoriteMedia;', context);
  await context.loadFavorites();
  assert.deepEqual(paths, ['/api/media/favorites?include=takt&emoji=1']);
  assert.deepEqual([...context.favoriteMedia.keys()].sort(), ['hots-arthas', 'takt:hots-arthas']);
  assert.equal(context.favoritesLoaded, true);
});

test('the picker invalidates pending favorite requests on account switch', async () => {
  const context = vm.createContext({ AbortController, window: { TaktHotsCatalog: catalog } });
  vm.runInContext(readFileSync(new URL('../static/js/media-catalog.js', import.meta.url), 'utf8'), context);
  vm.runInContext(source, context);
  const requests = [];
  const picker = context.window.TaktMediaPicker({
    app: { querySelectorAll: () => [] },
    getMenuMessage: () => null,
    requestJson: () => new Promise(resolve => { requests.push(resolve); }),
    waitForClientOperation: operation=>operation,
  });
  picker.setMediaFavoritesAccount(1);
  const previous = picker.loadFavoriteMedia();
  assert.equal(picker.loadFavoriteMedia(), previous);
  picker.setMediaFavoritesAccount(null);
  picker.setMediaFavoritesAccount(2);
  const current = picker.loadFavoriteMedia();
  requests[1]({ favorites: [{ ...hero, provider: 'giphy' }] });
  await current;
  requests[0]({ favorites: [hero] });
  await previous;
  assert.equal(picker.getFavoriteMedia('takt:hots-arthas'), undefined);
  assert.equal(picker.getFavoriteMedia('hots-arthas')?.provider, 'giphy');
});

test('a stalled gallery request aborts, clears pending favorites and allows retry',async()=>{
  const context=vm.createContext({AbortController,window:{TaktHotsCatalog:catalog}});
  let query,waiting=true;
  const calls=[];
  context.window.TaktMediaCatalog=({requestJson})=>{query=requestJson;return {};};
  vm.runInContext(source,context);
  const picker=context.window.TaktMediaPicker({
    app:{querySelectorAll:()=>[]},getMenuMessage:()=>null,
    requestJson:(path,{signal}={})=>{calls.push({path,signal});return waiting?new Promise(()=>{}):Promise.resolve({favorites:[]});},
    waitForClientOperation:(operation,ms,cancel)=>{
      assert.equal(ms,12000);
      if(!waiting)return operation;
      cancel();return Promise.reject(new Error('timeout'));
    },
  });
  picker.setMediaFavoritesAccount(1);
  assert.ok(query);
  const first=picker.loadFavoriteMedia();
  assert.ok(calls[0].signal,'favorites have an independent deadline');
  await assert.rejects(first,/timeout/);assert.ok(calls[0].signal.aborted);
  waiting=false;await picker.loadFavoriteMedia();assert.equal(calls.length,2);
  const controller=new AbortController();
  const search=query('/api/media/giphy?kind=sticker',{signal:controller.signal});
  controller.abort();await search;
  assert.ok(calls[2].signal.aborted,'superseded query cancelled');
  await assert.rejects(query('/api/media/config',{signal:controller.signal}),{name:'AbortError'});
  assert.equal(calls.length,3);
});

test('an already open message menu refreshes when favorites finish loading after messages', async () => {
  let finish;
  let renders = 0;
  const label = {textContent: ''};
  const {context} = harness({favoritesLoaded: false, favoriteLoadPromise: null,
    favoritesUserId: 1, favoriteRequestToken: 0, app: {querySelectorAll: () => []},
    menuMessage: {media: hero}, messageMenu: {querySelector: () => label}, tr: value => value,
    renderFavoriteResults: () => { renders++; },
    requestJson: () => new Promise(resolve => { finish = resolve; })});
  vm.runInContext('const getMenuMessage = () => menuMessage;\n' + section('  const syncFavoriteMessageMenu =', '  const syncFavoriteButtons =')
    + section('  const loadFavoriteMedia =', '  const renderFavoriteResults =')
    + ';globalThis.loadFavorites = loadFavoriteMedia; globalThis.refreshLabel = syncFavoriteMessageMenu;', context);
  context.refreshLabel();
  const loading = context.loadFavorites();
  assert.equal(label.textContent, 'В коллекцию стикеров');
  finish({favorites: [hero]});
  await loading;
  assert.equal(label.textContent, 'Убрать из коллекции');
  assert.equal(renders, 1, 'An already open picker also receives the loaded favorites');
  const refreshing = context.loadFavorites(true);
  finish({favorites: []});
  await refreshing;
  assert.equal(label.textContent, 'В коллекцию стикеров');
  context.menuMessage = {media: {kind: 'gif', provider: 'giphy', provider_id: 'gif-1'}};
  context.refreshLabel();
  assert.equal(label.textContent, 'В коллекцию GIF');
});

test('late favorite success or failure cannot modify a different account', async () => {
  for (const failure of [false, true]) {
    let finish, started;
    const ready = new Promise(resolve => {started = resolve;});
    const {context, api, errors} = harness({requestJson: () => new Promise((resolve, reject) => {
      finish = () => failure ? reject(new Error('late error')) : resolve({favorite: hero}); started();
    })});
    const operation = api.toggleMediaFavorite(api.favoriteItem(hero));
    await ready;
    ++context.favoritesAccountVersion;
    context.favoriteMedia = new Map([['other', {id: 'other'}]]);
    context.favoriteMutations.clear(); context.favoriteMutations.add('takt:hots-arthas');
    finish(); await operation;
    assert.deepEqual([...context.favoriteMedia.keys()], ['other']);
    assert.equal(context.favoriteMutations.has('takt:hots-arthas'), true);
    assert.deepEqual(errors, []);
  }
});

test('sending a HoTS favorite retains its trusted provider and the existing outbox path', () => {
  const calls = [];
  const {context, api} = harness({sendHeroSticker: id => calls.push(['takt', id]), sendGiphyMedia: item => calls.push(['giphy', item.id])});
  vm.runInContext(section('  const sendCatalogMedia =', '  const hasHotsEmoji =') + ';globalThis.sendCatalogMedia = sendCatalogMedia;', context);
  context.sendCatalogMedia(api.favoriteItem(hero));
  context.sendCatalogMedia(api.favoriteItem({...hero, provider: 'giphy'}));
  context.sendCatalogMedia({...api.favoriteItem(hero), id: 'hots-unknown'});
  assert.deepEqual(calls, [['takt', 'arthas'], ['giphy', 'hots-arthas']]);
});

test('ordinary and HoTS emoji favorites use their own endpoint and never enter the media send path',async()=>{
  const calls=[];
  const {context,api}=harness({requestJson:async(path,options)=>{
    const {emoji}=JSON.parse(options.body); calls.push([path,options.method,emoji]);
    return {favorite:{provider:'emoji',provider_id:emoji,kind:'emoji',title:emoji}};
  }});
  for(const value of ['❤️',':hots_fenix_happy:']) {
    const item=api.favoriteItem({provider:'emoji',provider_id:value,kind:'emoji',title:value});
    await api.toggleMediaFavorite(item);
    assert.equal(context.favoriteMedia.get(`emoji:${encodeURIComponent(value)}`).kind,'emoji');
    await api.toggleMediaFavorite(item);
  }
  assert.equal(context.favoriteMedia.size,0);
  assert.deepEqual(calls,[['/api/emoji/favorites','PUT','❤️'],['/api/emoji/favorites','DELETE','❤️'],
    ['/api/emoji/favorites','PUT',':hots_fenix_happy:'],['/api/emoji/favorites','DELETE',':hots_fenix_happy:']]);
});

test('a late emoji favorite result cannot leak into the next account',async()=>{
  for(const fail of [false,true]) {
    let finish,ready;
    const started=new Promise(resolve=>{ready=resolve;});
    const {context,api,errors}=harness({requestJson:()=>new Promise((resolve,reject)=>{
      finish=()=>fail?reject(Error('late')):resolve({favorite:{provider:'emoji',provider_id:'❤️',kind:'emoji'}});ready();
    })});
    const operation=api.toggleMediaFavorite(api.favoriteItem({provider:'emoji',provider_id:'❤️',kind:'emoji'}));
    await started; ++context.favoritesAccountVersion; context.favoriteMedia=new Map([['next',{}]]);context.favoriteMutations.clear();
    finish(); await operation;
    assert.deepEqual([...context.favoriteMedia.keys()],['next']);assert.deepEqual(errors,[]);
  }
});
