// Wallpaper preferences belong to this device, independently of account theme.
(() => {
  if (globalThis.TaktWallpaperPreferences) return;
  const names = ['evelynn', 'kaisa', 'ahri', 'akali', 'nebula', 'milky-way', 'stars', 'aurora'];
  const labels = ['Эвелинн', 'Кай’Са', 'Ари', 'Акали', 'Фиолетовая дымка', 'Млечный Путь', 'Звёзды', 'Северное сияние'];
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const save = (key,value) => { try { localStorage.setItem(key,value); } catch {} };
  const desktopNames = ['evelynn', 'evelynn-allout', 'akali', 'akali-metro', 'ahri-baddest', 'ahri', 'kda-allout', 'kda-rooftop', 'kaisa', ...names.slice(4)];
  const desktopLabels = ['Эвелинн · POP/STARS', 'Эвелинн · ALL OUT', 'Акали · На закате', 'Акали · Метро', 'Ари · THE BADDEST', 'Ари · Неоновый портрет', 'K/DA · Вместе с Серафиной', 'K/DA · На крыше', 'Кай’Са · Портрет', ...labels.slice(4)];
  const createState = (choices, titles, prefix, rotationCount) => {
    const load = key => read(prefix + key) ?? read('takt.wallpaper.' + key);
    const rotating = load('rotate') !== 'false';
    const selected = choices.includes(load('selected')) ? load('selected') : 'evelynn';
    const last = choices.indexOf(load('last'));
    return {choices, titles, prefix, rotating, selected, rotationCount, current: rotating ? choices[last >= 0 && last < rotationCount ? (last + 1) % rotationCount : 0] : selected};
  };
  // Desktop picks never overwrite the existing mobile portrait preference.
  // Existing saved identities migrate lazily into the corresponding landscape.
  const mobile = createState(names, labels, 'takt.wallpaper.', 4);
  const desktop = createState(desktopNames, desktopLabels, 'takt.wallpaper.desktop.', 9);
  if (read(desktop.prefix + 'selected') === null) save(desktop.prefix + 'selected', desktop.selected);
  if (read(desktop.prefix + 'rotate') === null) save(desktop.prefix + 'rotate', String(desktop.rotating));
  const media = globalThis.matchMedia?.('(min-width: 821px)');
  const active = () => document.documentElement.dataset.nativePlatform !== 'android' && media?.matches ? desktop : mobile;
  const paint = () => {
    if(document.documentElement.dataset.mobileWallpaper !== mobile.current) document.documentElement.dataset.mobileWallpaper = mobile.current;
    if(document.documentElement.dataset.desktopWallpaper !== desktop.current) document.documentElement.dataset.desktopWallpaper = desktop.current;
    if(read(mobile.prefix + 'last') !== mobile.current) save(mobile.prefix + 'last', mobile.current);
    if(read(desktop.prefix + 'last') !== desktop.current) save(desktop.prefix + 'last', desktop.current);
  };
  paint();
  let bound = false, updateSelection;
  const step = direction => {
    const state = active();
    const index = state.choices.indexOf(state.current);
    const count = state.rotationCount;
    const next = index >= count ? (direction < 0 ? count - 1 : 0) : (index + direction + count) % count;
    state.current = state.choices[next];
    if (!state.rotating) {
      state.selected = state.current;
      save(state.prefix + 'selected', state.current);
    }
    paint();
    updateSelection?.();
  };
  const bind = () => {
    if (bound) return;
    const host = document.querySelector('[data-wallpaper-settings]');
    if (!host) return;
    bound = true;
    const toggle = host.querySelector('input');
    const select = host.querySelector('select');
    updateSelection = () => { select.value = active().current; };
    const showChoices = () => {
      const state = active(); select.replaceChildren(); toggle.checked = state.rotating;
      state.choices.forEach((name,i) => { const option = document.createElement('option'); option.value=name; option.textContent=state.titles[i]; select.append(option); });
      select.value = state.current;
    };
    showChoices(); media?.addEventListener('change', showChoices);
    toggle.addEventListener('change', () => {
      const state = active(); state.rotating=toggle.checked; save(state.prefix + 'rotate',String(state.rotating));
      state.selected=state.current;save(state.prefix + 'selected',state.selected);
    });
    select.addEventListener('change', () => {
      const state = active();
      if (!state.choices.includes(select.value)) return;
      state.selected=select.value;state.current=state.selected;state.rotating=false;toggle.checked=false;
      save(state.prefix + 'selected',state.selected);save(state.prefix + 'rotate','false');paint();
    });
  };
  const ensure = () => { paint(); if (document.readyState !== 'loading') bind(); };
  globalThis.TaktWallpaperPreferences = { ensure, step };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();
})();
