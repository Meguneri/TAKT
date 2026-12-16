import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {nativeStaticAssetFilter} from '../scripts/native-asset-profile.mjs';

test('Android packaging excludes every desktop KDA file and preserves mobile portraits and other assets',()=>{
  mkdirSync(resolve('.build-temp'),{recursive:true});
  const root=mkdtempSync(resolve('.build-temp','asset-profile-')),source=resolve(root,'source');
  mkdirSync(resolve(source,'images'),{recursive:true});mkdirSync(resolve(source,'js'));
  const catalog=JSON.parse(readFileSync(new URL('../static/images/kda-desktop-sources.json',import.meta.url),'utf8'));
  const desktop=[...catalog.images.map(image=>'images/'+image.file),'images/kda-desktop-sources.json'];
  const kept=['images/wallpaper-akali.png','images/wallpaper-ahri.png','images/cosmos-mobile.svg','js/messenger.js'];
  for(const name of [...desktop,...kept])writeFileSync(resolve(source,name),name);
  for(const profile of ['android','desktop']){
    const destination=resolve(root,profile);cpSync(source,destination,{recursive:true,filter:nativeStaticAssetFilter(profile,source)});
    for(const name of desktop)assert.equal(existsSync(resolve(destination,name)),profile==='desktop',name);
    for(const name of kept)assert.equal(readFileSync(resolve(destination,name),'utf8'),name);
  }
});
