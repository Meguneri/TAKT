// Wallpaper preferences belong to this device, independently of account theme.
(() => {
  if (globalThis.TaktWallpaperPreferences) return;
  const names = ['evelynn', 'kaisa', 'ahri', 'akali', 'nebula', 'milky-way', 'stars'];
  const labels = ['Эвелинн', 'Кай’Са', 'Ари', 'Акали', 'Фиолетовая дымка', 'Млечный Путь', 'Звёзды'];
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const save = (key,value) => { try { localStorage.setItem(key,value); } catch {} };
  let rotating = read('takt.wallpaper.rotate') !== 'false';
  let selected = read('takt.wallpaper.selected');
  if (!names.includes(selected)) selected = 'evelynn';
  const last = names.indexOf(read('takt.wallpaper.last'));
  let current = rotating ? names[last >= 0 && last < 4 ? (last + 1) % 4 : 0] : selected;
  const paint = () => { document.documentElement.dataset.mobileWallpaper = current; save('takt.wallpaper.last', current); };
  paint();
  let bound = false;
  const bind = () => {
    if (bound) return;
    const host = document.querySelector('[data-wallpaper-settings]');
    if (!host) return;
    bound = true;
    const toggle = host.querySelector('input'); toggle.checked = rotating;
    const select = host.querySelector('select');
    names.forEach((name,i) => { const option = document.createElement('option'); option.value=name; option.textContent=labels[i]; select.append(option); });
    select.value = current;
    toggle.addEventListener('change', () => {
      rotating=toggle.checked; save('takt.wallpaper.rotate',String(rotating));
      selected=current;save('takt.wallpaper.selected',selected);
    });
    select.addEventListener('change', () => {
      selected=select.value;current=selected;rotating=false;toggle.checked=false;
      save('takt.wallpaper.selected',selected);save('takt.wallpaper.rotate','false');paint();
    });
  };
  const ensure = () => { paint(); if (document.readyState !== 'loading') bind(); };
  globalThis.TaktWallpaperPreferences = { ensure };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();
})();
