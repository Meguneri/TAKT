// Wallpaper preferences belong to this device, independently of account theme.
(() => {
  if (globalThis.TaktWallpaperPreferences) return;
  const portraits = [
    ['evelynn', 'Эвелинн'], ['kaisa', 'Кай’Са'], ['ahri', 'Ари'], ['akali', 'Акали'],
    ['evelynn-allout', 'Эвелинн · ALL OUT'], ['akali-metro', 'Акали · Метро'],
    ['ahri-baddest', 'Ари · THE BADDEST'], ['kaisa-portrait', 'Кай’Са · Портрет'],
  ];
  const landscapes = [
    ['evelynn', 'Эвелинн · POP/STARS'], ['evelynn-allout', 'Эвелинн · ALL OUT'],
    ['akali', 'Акали · На закате'], ['akali-metro', 'Акали · Метро'],
    ['ahri-baddest', 'Ари · THE BADDEST'], ['ahri', 'Ари · Неоновый портрет'],
    ['kda-allout', 'K/DA · Вместе с Серафиной'], ['kda-rooftop', 'K/DA · На крыше'],
    ['kaisa', 'Кай’Са · Портрет'], ['firestar', 'K/DA · Квартет'],
  ];
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const save = (key,value) => { try { localStorage.setItem(key,value); } catch {} };
  // The first launch after an installed update restores the last image.
  // Subsequent launches continue the user's rotation without changing its setting.
  const shell = document.documentElement.dataset;
  const version = shell.appShell === 'native' && shell.shellVersion;
  const versionKey = 'takt.wallpaper.shell-version';
  const updated = version && read(versionKey) !== version;
  const createState = (art, prefix) => {
    const choices = art.map(([id]) => id);
    const load = key => read(prefix + key) ?? read('takt.wallpaper.' + key);
    const rotating = load('rotate') !== 'false';
    const stored = load('selected');
    const selected = choices.includes(stored) ? stored : choices[0];
    if (stored !== selected && read(prefix + 'selected') !== null) save(prefix + 'selected', selected);
    const last = choices.indexOf(load('last'));
    const next = updated && last >= 0 ? last : (last + 1) % choices.length;
    const current = rotating ? choices[next] : selected;
    return {art, choices, prefix, rotating, selected, current};
  };
  // Desktop picks never overwrite the existing mobile portrait preference.
  const mobile = createState(portraits, 'takt.wallpaper.');
  const desktop = createState(landscapes, 'takt.wallpaper.desktop.');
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
  if (updated) save(versionKey, version);
  let bound = false, updateSelection;
  const step = direction => {
    const state = active();
    const index = state.choices.indexOf(state.current);
    const count = state.choices.length;
    const next = (index + direction + count) % count;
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
      state.art.forEach(([name,title]) => { const option = document.createElement('option'); option.value=name; option.textContent=title; select.append(option); });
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
