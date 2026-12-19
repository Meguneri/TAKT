// These choices are local to the viewer. They never update the contact or
// participate in account theme synchronisation.
(() => {
  const settings = document.querySelector('[data-profile-call-appearance]');
  const dialog = document.querySelector('[data-peer-profile-dialog]');
  const cover = dialog?.querySelector('.peer-profile-cover');
  const avatar = document.querySelector('[data-call-avatar]');
  if (!settings || !cover || !avatar) return;

  const choice = settings.querySelector('[data-profile-cover-choice]');
  const waves = settings.querySelector('[data-call-waves]');
  const coverKey = 'takt.appearance.profileCover';
  const wavesKey = 'takt.appearance.callWaves';
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const save = (key, value) => { try { localStorage.setItem(key, value); } catch {} };

  // The same profile drawer is reused for all contacts. Render once, on first
  // open, and leave the theme gradient visible if canvas is unavailable.
  let painting = false;
  async function updateCover() {
    cover.dataset.cover = choice.value;
    if (choice.value !== 'aurora' || !dialog.open || painting || cover.querySelector('canvas')) return;
    if (!globalThis.TaktAurora) {
      void globalThis.TaktLoadAurora?.().then(scene => { if (scene) updateCover(); });
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 864;
    canvas.height = 300;
    try {
      painting = true;
      if (await globalThis.TaktAurora.paintStill(canvas)) cover.append(canvas);
    } catch (error) {
      console.warn('Aurora profile cover unavailable', error);
    } finally { painting = false; }
  }
  function updateWaves() {
    avatar.classList.toggle('with-light-waves', waves.checked);
  }
  const stored = read(coverKey);
  choice.value = ['aurora', 'theme'].includes(stored) ? stored : 'cosmos';
  waves.checked = read(wavesKey) === 'true';
  updateCover();
  updateWaves();
  new MutationObserver(updateCover).observe(dialog, {attributeFilter:['open']});
  choice.addEventListener('change', () => {
    save(coverKey, choice.value);
    updateCover();
  });
  waves.addEventListener('change', () => {
    save(wavesKey, String(waves.checked));
    updateWaves();
  });
})();
