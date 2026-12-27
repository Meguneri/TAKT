// Device-only personal appearance. Never import CSS, remote URLs or HTML.
(() => {
  if (globalThis.TaktCustomAppearance) return;
  const root = document.documentElement, key = 'takt.custom-appearance.v1';
  const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  const validTheme = value => value && typeof value.id === 'string' && typeof value.name === 'string'
    && value.name.length <= 40 && hex(value.background) && hex(value.accent);
  let prefs = {themes: [], theme: '', wallpaper: '', dim: 45};
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved && typeof saved === 'object') prefs = {
      themes: Array.isArray(saved.themes) ? saved.themes.filter(validTheme).slice(0,12) : [],
      theme: typeof saved.theme === 'string' ? saved.theme : '',
      wallpaper: typeof saved.wallpaper === 'string' ? saved.wallpaper : '',
      dim: Number.isFinite(saved.dim) ? Math.max(0,Math.min(80,saved.dim)) : 45,
    };
  } catch {}
  const save = () => localStorage.setItem(key,JSON.stringify(prefs));
  const selected = () => prefs.themes.find(item => item.id === prefs.theme);
  const luminance = color => {
    const rgb = [1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
    return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
  };
  const readable = color => luminance(color) > .179 ? '#101018' : '#fffaff';
  const ratio = (a, b) => {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
  };
  const blend = (a, b, t) => '#' + [1,3,5].map(i => {
    const start = parseInt(a.slice(i,i+2),16), end = parseInt(b.slice(i,i+2),16);
    return Math.round(start + (end-start)*t).toString(16).padStart(2,'0');
  }).join('');

  // A custom palette can even be white on white. Resolve its four paints
  // once when it is applied, without reading layout or walking the chat.
  const dialogueColors = (theme, ink) => {
    const base = ink === '#101018' ? '#ffffff' : '#090b10';
    const card = color => {
      let result = color;
      for (let i=1; i<=20 && ratio(ink,result)<8.8; ++i) result = blend(color,base,i/20);
      return result;
    };
    const quote = (bubble, target) => {
      const toward = ratio(bubble,base) >= target ? base : ink;
      let result = bubble;
      for (let i=1; i<=100 && ratio(bubble,result)<target; ++i) result = blend(bubble,toward,i/100);
      return result;
    };
    const incoming = card(theme.background);
    const outgoing = card(blend(theme.background, theme.accent, .36));
    return [incoming, outgoing, quote(incoming,1.55), quote(outgoing,1.78)];
  };
  const properties = ['--wallpaper-surface','--wallpaper-accent','--wallpaper-ink','--text','--muted','--faint','--message-author','--message-author-mine','--native-chrome-bg','--personal-on-accent','--personal-composer-base',
    '--personal-incoming','--personal-outgoing','--personal-incoming-quote','--personal-outgoing-quote'];
  const apply = () => {
    const theme = selected();
    if (!theme) {
      for (const name of properties) if (root.style.getPropertyValue(name)) root.style.removeProperty(name);
      if (root.dataset.customTheme) delete root.dataset.customTheme;
      delete root.dataset.customLight;
      return;
    }
    root.dataset.theme = 'dark'; root.dataset.themeVariant = 'kda-firestar'; root.dataset.customTheme = theme.id;
    const foreground = readable(theme.background);
    // Custom themes share the dark artwork shell even for near-white palettes.
    const light = luminance(theme.background) >= .6;
    if (light) root.dataset.customLight = 'true';
    else delete root.dataset.customLight;
    const contrast = ratio(theme.accent,theme.background);
    const ink = contrast >= 4.5 ? theme.accent : foreground;
    const nativeMix = globalThis.CSS?.supports?.('color', 'color-mix(in srgb, black, white)');
    const labelColor = percent => {
      if (nativeMix) return `color-mix(in srgb, ${foreground} ${percent}%, ${theme.background})`;
      const channels = [1,3,5].map(i => {
        const text = parseInt(foreground.slice(i,i+2),16), bg = parseInt(theme.background.slice(i,i+2),16);
        return Math.round((text * percent + bg * (100 - percent)) / 100);
      });
      return `rgb(${channels.join(',')})`;
    };
    const values = [theme.background,theme.accent,ink,foreground,labelColor(light ? 78 : 72),labelColor(light ? 68 : 58),ink,ink,theme.background,readable(theme.accent),foreground === '#101018' ? '#fff' : '#090b10',
      ...dialogueColors(theme,foreground)];
    properties.forEach((name,i)=>{ if(root.style.getPropertyValue(name)!==values[i]) root.style.setProperty(name,values[i]); });
  };
  const refresh = () => { apply(); document.dispatchEvent(new Event('takt:custom-appearance')); };
  globalThis.TaktCustomAppearance = {
    apply, name: () => selected()?.name || '',
    clearTheme: () => { prefs.theme=''; try {save();} catch {} apply(); document.dispatchEvent(new Event('takt:custom-appearance')); },
  };
  apply();
  let dbPromise, imageURL = '', imageRequest = 0;
  const db = () => dbPromise || (dbPromise = new Promise((resolve,reject) => {
    const request=indexedDB.open('takt-personal-wallpapers',2);
    request.onupgradeneeded=()=>{
      const store=request.result.objectStoreNames.contains('images') ? request.transaction.objectStore('images') : request.result.createObjectStore('images',{keyPath:'id'});
      if(!store.indexNames.contains('name')) store.createIndex('name','name');
    };
    request.onsuccess=()=>{request.result.onversionchange=()=>{request.result.close();dbPromise=null;};resolve(request.result);}; request.onerror=()=>reject(request.error);
  }).catch(error=>{dbPromise=null;throw error;}));
  const transaction = async (mode,operation) => {
    const database=await db();
    return new Promise((resolve,reject)=>{
      const tx=database.transaction('images',mode), request=operation(tx.objectStore('images'));
      tx.oncomplete=()=>resolve(request.result); tx.onerror=tx.onabort=()=>reject(tx.error || Error('storage'));
    });
  };
  const dim = () => root.style.setProperty('--personal-wallpaper-dim',String(prefs.dim/100));
  // The chooser reads only names/IDs, never every multi-megabyte image blob.
  const imageNames = async () => {
    const database=await db();
    return new Promise((resolve,reject)=>{
      const tx=database.transaction('images'), records=[];
      const request=tx.objectStore('images').index('name').openKeyCursor();
      request.onsuccess=()=>{const cursor=request.result;if(cursor){records.push({id:cursor.primaryKey,name:cursor.key});cursor.continue();}};
      tx.oncomplete=()=>resolve(records);tx.onerror=tx.onabort=()=>reject(tx.error);
    });
  };
  const paintWallpaper = async () => {
    const generation=++imageRequest;
    const record=prefs.wallpaper ? await transaction('readonly',store=>store.get(prefs.wallpaper)) : null;
    if (generation!==imageRequest) return;
    let next='';
    if (record?.blob instanceof Blob) {
      next=URL.createObjectURL(record.blob);
      try { const image=new Image(); image.src=next; await image.decode(); }
      catch(error) { URL.revokeObjectURL(next); throw error; }
    }
    if(generation!==imageRequest) {if(next)URL.revokeObjectURL(next);return;}
    const previous=imageURL;imageURL=next;
    if(next) {root.style.setProperty('--personal-wallpaper',`url("${next}")`);root.dataset.personalWallpaper='true';}
    else {delete root.dataset.personalWallpaper;root.style.removeProperty('--personal-wallpaper');}
    dim(); if(previous) URL.revokeObjectURL(previous);
  };
  // Restore asynchronously without delaying chat startup or theme hydration.
  const restored=paintWallpaper().catch(()=>{});
  const bind = async () => {
    const host=document.querySelector('[data-custom-appearance]'); if(!host) return;
    const find=name=>host.querySelector(`[data-personal-${name}]`);
    const status=find('status'), themeSelect=find('themes'), wallpaperSelect=find('wallpapers');
    const say=text=>{status.textContent=text;};
    const run=fn=>async()=>{try {await fn();} catch {say('Не удалось сохранить оформление. Проверьте свободное место и доступ к хранилищу.');}};
    const option=(value,label)=>{const node=document.createElement('option');node.value=value;node.textContent=label;return node;};
    const listThemes=()=>{
      themeSelect.replaceChildren(option('','Стандартная тема'));
      for(const theme of prefs.themes) themeSelect.append(option(theme.id,theme.name));
      themeSelect.value=selected()?.id||'';find('delete-theme').disabled=!selected();
    };
    const listWallpapers=async()=>{
      const records=await imageNames();
      wallpaperSelect.replaceChildren(option('','Фон выбранной темы'));
      for(const record of records) wallpaperSelect.append(option(record.id,record.name));
      wallpaperSelect.value=prefs.wallpaper;find('delete-wallpaper').disabled=!prefs.wallpaper;
    };
    const editor=find('editor'), preview=find('preview'), name=find('name'), background=find('background'), accent=find('accent');
    const previewTheme=()=>{preview.style.background=background.value;preview.style.color=readable(background.value);preview.style.setProperty('--preview-accent',accent.value);};
    for(const input of [background,accent]) input.addEventListener('input',previewTheme);
    find('new-theme').addEventListener('click',()=>{
      name.value='Моя тема';background.value='#21101e';accent.value='#c75c8c';previewTheme();editor.hidden=false;name.focus();
    });
    find('cancel-theme').addEventListener('click',()=>{editor.hidden=true;});
    find('save-theme').addEventListener('click',run(async()=>{
      if(!name.value.trim()) {say('Введите название темы.');name.focus();return;}
      if(prefs.themes.length>=12) {say('Можно сохранить до 12 тем. Удалите ненужную тему.');return;}
      const theme={id:crypto.randomUUID(),name:name.value.trim().slice(0,40),background:background.value,accent:accent.value};
      if(!validTheme(theme)) return;
      const previous=prefs;prefs={...prefs,themes:[...prefs.themes,theme],theme:theme.id};
      try {save();} catch(error) {prefs=previous;throw error;}
      editor.hidden=true;refresh();listThemes();say('Тема сохранена на этом устройстве.');
    }));
    themeSelect.addEventListener('change',run(async()=>{prefs.theme=themeSelect.value;save();refresh();listThemes();}));
    find('delete-theme').addEventListener('click',run(async()=>{prefs.themes=prefs.themes.filter(item=>item.id!==prefs.theme);prefs.theme='';save();refresh();listThemes();}));
    find('upload-button').addEventListener('click',()=>find('upload').click());
    find('upload').addEventListener('change',run(async()=>{
      const file=find('upload').files[0];find('upload').value='';if(!file)return;
      if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>20*1024*1024) {say('Выберите JPG, PNG или WebP размером до 20 МБ.');return;}
      const records=await transaction('readonly',store=>store.getAllKeys());
      if(records.length>=8) {say('Можно сохранить до 8 фонов. Удалите ненужный фон.');return;}
      const url=URL.createObjectURL(file), image=new Image();
      try {image.src=url;await image.decode();if(image.naturalWidth*image.naturalHeight>40000000) {say('Изображение слишком большое: максимум 40 мегапикселей.');return;}}
      catch {say('Не удалось открыть это изображение. Выберите другой файл.');return;}
      finally {URL.revokeObjectURL(url);}
      const record={id:crypto.randomUUID(),name:file.name.slice(0,120),blob:file};
      await transaction('readwrite',store=>store.put(record));
      prefs.wallpaper=record.id;save();await paintWallpaper();await listWallpapers();say('Фон добавлен без сжатия.');
    }));
    wallpaperSelect.addEventListener('change',run(async()=>{prefs.wallpaper=wallpaperSelect.value;save();await paintWallpaper();await listWallpapers();}));
    find('delete-wallpaper').addEventListener('click',run(async()=>{
      const id=prefs.wallpaper;prefs.wallpaper='';save();await paintWallpaper();await transaction('readwrite',store=>store.delete(id));await listWallpapers();
    }));
    find('dim').value=String(prefs.dim);find('dim-value').textContent=`${prefs.dim}%`;
    find('dim').addEventListener('input',()=>{prefs.dim=Number(find('dim').value);dim();find('dim-value').textContent=`${prefs.dim}%`;});
    find('dim').addEventListener('change',run(async()=>save()));
    // Selecting a bundled image explicitly resumes the existing wallpaper flow.
    document.querySelector('[data-wallpaper-settings] select')?.addEventListener('change',run(async()=>{prefs.wallpaper='';save();await paintWallpaper();await listWallpapers();}));
    document.addEventListener('takt:custom-appearance',listThemes);
    listThemes();await restored;try {await listWallpapers();} catch {say('Хранилище изображений недоступно. Темы по-прежнему можно создавать.');}
  };
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',()=>void bind(),{once:true});else void bind();
})();
