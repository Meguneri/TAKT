(() => {
'use strict';

window.TaktAppearancePreferences = () => {
  const themeSequence = ['dark', 'graphite', 'cosmos', 'kda-firestar', 'aurora', 'aestryon', 'light'];
  const themeMetaColors = { dark: '#0d1525', graphite: '#090a0c', cosmos: '#10051f', 'kda-firestar': '#20121b', aurora: '#09142b', aestryon: '#161a27', light: '#f4f6fb' };
  const themeIcons = { dark: 'moon', graphite: 'moon', cosmos: 'stars', 'kda-firestar': 'stars', aurora: 'aurora', aestryon: 'aestryon', light: 'sun' };
  const normalizeTheme = (value) => themeSequence.includes(value) ? value : 'dark';
  const mobileWallpapers = ['evelynn', 'kaisa', 'ahri', 'akali', 'evelynn-allout', 'akali-metro', 'ahri-baddest', 'kaisa-portrait'];
  const applyThemeAttributes = (theme) => {
    if (theme === 'kda-firestar') globalThis.TaktWallpaperPreferences?.ensure?.();
    if (theme === 'kda-firestar' && !mobileWallpapers.includes(document.documentElement.dataset.mobileWallpaper)) {
      // Native startup/recovery must not depend on the early boot script
      // having painted device preferences before the account theme arrives.
      let selected = 'evelynn';
      try { selected = localStorage.getItem('takt.wallpaper.selected') || selected; } catch {}
      document.documentElement.dataset.mobileWallpaper = mobileWallpapers.includes(selected) ? selected : 'evelynn';
    }
    document.documentElement.dataset.theme = ['cosmos', 'graphite', 'kda-firestar', 'aurora', 'aestryon'].includes(theme) ? 'dark' : theme;
    if (['cosmos', 'graphite', 'kda-firestar', 'aurora', 'aestryon'].includes(theme)) document.documentElement.dataset.themeVariant = theme;
    else delete document.documentElement.dataset.themeVariant;
    globalThis.TaktCustomAppearance?.apply?.();
  };
  const initialTheme = (() => {
    try { return normalizeTheme(window.TaktBootAppearance?.theme || localStorage.getItem('takt.theme') || 'dark'); }
    catch { return 'dark'; }
  })();
  applyThemeAttributes(initialTheme);
  const initialThemeMeta = document.querySelector('meta[name="theme-color"]');
  if (initialThemeMeta) initialThemeMeta.content = document.documentElement.style.getPropertyValue('--native-chrome-bg') || themeMetaColors[initialTheme];

  const messageColorSequence = ['auto', 'blue', 'violet', 'teal', 'green', 'coral', 'graphite', 'rose', 'amber', 'cyan', 'indigo', 'mint', 'raspberry', 'plum'];
  const normalizeMessageColor = (value) => messageColorSequence.includes(value) ? value : 'auto';
  const initialMessageColor = (() => {
    try { return normalizeMessageColor(window.TaktBootAppearance?.message_color || localStorage.getItem('takt.message-color') || 'auto'); }
    catch { return 'auto'; }
  })();
  const applyMessageColorAttribute = (color) => {
    const normalized = normalizeMessageColor(color);
    if (normalized === 'auto') delete document.documentElement.dataset.messageColor;
    else document.documentElement.dataset.messageColor = normalized;
    return normalized;
  };
  applyMessageColorAttribute(initialMessageColor);

  return { themeSequence, messageColorSequence, themeMetaColors, themeIcons, normalizeTheme,
    normalizeMessageColor, applyThemeAttributes, applyMessageColorAttribute, initialTheme, initialMessageColor };
};

window.TaktAppearanceControls = ({
  tr, themeControl, themePicker, themeToggle, themeToggleIcon, themeLabels, themeChoices, mobileThemeChoices, messageColorChoices,
  themeIcons, themeMetaColors, normalizeTheme, normalizeMessageColor, applyThemeAttributes, applyMessageColorAttribute,
  mobileLayoutPreference, motionPreference, loadCosmosPanorama, loadCosmosCatalog, syncCosmosAnimation, resetCosmosParallax,
  currentAppearance, scheduleAppearanceSave, aestryonTheme,
}) => {
  let themeTimer = 0;
  let themeTransitionToken = 0;
  let activeThemeTransition = null;
  const choices = [...themeChoices, ...mobileThemeChoices];

  const syncChoice = (choice, active) => {
    choice.classList.toggle('is-active', active);
    const checked = String(active);
    if (choice.getAttribute('aria-checked') !== checked) choice.setAttribute('aria-checked', checked);
  };

  const currentTheme = () => currentTheme.requested || (['cosmos', 'graphite', 'kda-firestar', 'aurora', 'aestryon'].includes(document.documentElement.dataset.themeVariant)
    ? document.documentElement.dataset.themeVariant
    : normalizeTheme(document.documentElement.dataset.theme));

  const themeLabel = (theme) => ({
    dark: tr('Тёмная', 'Dark'),
    graphite: tr('Графит', 'Graphite'),
    cosmos: tr('Космос', 'Cosmos'),
    'kda-firestar': 'KDA FIRESTAR',
    aurora: tr('Северное сияние', 'Northern Lights'),
    aestryon: tr('Aestryon · экспериментальная', 'Aestryon · experimental'),
    light: tr('Светлая', 'Light'),
  })[normalizeTheme(theme)];

  const setThemePickerOpen = (open, { restoreFocus = false } = {}) => {
    if (!themeControl || !themePicker) return;
    if (!open && restoreFocus) themeToggle?.focus({ preventScroll: true });
    else if (!open && themeControl.contains(document.activeElement)) document.activeElement.blur();
    themeControl.classList.toggle('is-open', open);
    themeToggle?.setAttribute('aria-expanded', String(open));
  };

  const syncThemeControls = () => {
    const theme = currentTheme();
    const label = globalThis.TaktCustomAppearance?.name?.() || themeLabel(theme);
    const description = tr(
      `Тема: ${label}. Нажмите, чтобы выбрать оформление`,
      `Theme: ${label}. Click to choose an appearance`,
    );
    if (themeToggle) {
      if (themeToggle.dataset.currentTheme !== theme) themeToggle.dataset.currentTheme = theme;
      if (themeToggle.getAttribute('aria-label') !== description) themeToggle.setAttribute('aria-label', description);
      if (themeToggle.title !== description) themeToggle.title = description;
    }
    const icon = `#icon-${themeIcons[theme]}`;
    if (themeToggleIcon && themeToggleIcon.getAttribute('href') !== icon) themeToggleIcon.setAttribute('href', icon);
    for (const node of themeLabels) if (node.textContent !== label) node.textContent = label;
    for (const choice of choices) syncChoice(choice, (choice.dataset.themeChoice || choice.dataset.mobileThemeChoice) === theme);
  };

  const setTheme = (requestedTheme, { animate = true, persist = true, sync = true } = {}) => {
    const root = document.documentElement;
    const nextTheme = normalizeTheme(requestedTheme);
    const previousTheme = currentTheme();
    // The visual transition applies on the next frame. A color chosen before
    // that callback must still save the newly requested theme.
    currentTheme.requested = nextTheme;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    const transitionToken = ++themeTransitionToken;
    const applyTheme = () => {
      if (transitionToken !== themeTransitionToken) return;
      applyThemeAttributes(nextTheme);
      aestryonTheme?.setActive(root.dataset.themeVariant === 'aestryon');
      if (nextTheme === 'cosmos') {
        if (!mobileLayoutPreference.matches) void loadCosmosPanorama();
        void loadCosmosCatalog(); syncCosmosAnimation();
      } else resetCosmosParallax();
      if (themeMeta) themeMeta.content = root.style.getPropertyValue('--native-chrome-bg') || themeMetaColors[nextTheme];
      syncThemeControls();
    };
    const finishThemeTransition = () => {
      if (transitionToken !== themeTransitionToken) return;
      root.classList.remove('theme-transitioning', 'theme-gradient-transition');
      window.clearTimeout(themeTimer);
      if (nextTheme === 'cosmos') syncCosmosAnimation();
    };

    window.clearTimeout(themeTimer);
    try { activeThemeTransition?.skipTransition?.(); } catch {}
    activeThemeTransition = null;
    root.classList.remove('theme-gradient-transition');
    if (!animate || previousTheme === nextTheme) {
      root.classList.remove('theme-transitioning');
      applyTheme();
    } else {
      root.classList.add('theme-transitioning');
      if (typeof document.startViewTransition === 'function' && !motionPreference.matches) {
        root.classList.add('theme-gradient-transition');
        const transition = document.startViewTransition(applyTheme);
        activeThemeTransition = transition;
        // Superseding an animation rejects ready even when finished resolves.
        // Observe that expected cancellation without removing the reveal.
        transition.ready.catch(() => {});
        transition.finished.catch(() => {}).finally(() => {
          if (activeThemeTransition === transition) activeThemeTransition = null;
          finishThemeTransition();
        });
        themeTimer = window.setTimeout(finishThemeTransition, 620);
      } else {
        applyTheme();
        themeTimer = window.setTimeout(finishThemeTransition, motionPreference.matches ? 20 : 300);
      }
    }
    if (persist) {
      try { localStorage.setItem('takt.theme', nextTheme); } catch {}
    }
    if (sync && previousTheme !== nextTheme) scheduleAppearanceSave({ desired: { ...currentAppearance(), theme: nextTheme }, fields: ['theme'] });
  };

  const syncMessageColorControls = () => {
    const color = normalizeMessageColor(document.documentElement.dataset.messageColor || 'auto');
    for (const choice of messageColorChoices) syncChoice(choice, choice.dataset.messageColorChoice === color);
  };

  const setMessageColor = (requestedColor, { persist = true, sync = true } = {}) => {
    const previousColor = normalizeMessageColor(document.documentElement.dataset.messageColor || 'auto');
    const color = applyMessageColorAttribute(requestedColor);
    syncMessageColorControls();
    if (persist) {
      try { localStorage.setItem('takt.message-color', color); } catch {}
    }
    if (sync && previousColor !== color) scheduleAppearanceSave({ fields: ['message_color'] });
  };

  const bindThemePicker = () => {
    themeControl?.addEventListener('mouseenter', () => setThemePickerOpen(true));
    themeControl?.addEventListener('mouseleave', () => {
      if (!themeControl.contains(document.activeElement)) setThemePickerOpen(false);
    });
    themeControl?.addEventListener('focusin', () => setThemePickerOpen(true));
    themeControl?.addEventListener('focusout', (event) => {
      if (!themeControl.contains(event.relatedTarget)) setThemePickerOpen(false);
    });
    const cosmosThemeChoice = themeChoices.find((choice) => choice.dataset.themeChoice === 'cosmos');
    cosmosThemeChoice?.addEventListener('pointerenter', () => { void loadCosmosPanorama(); }, { once: true });
    cosmosThemeChoice?.addEventListener('focus', () => { void loadCosmosPanorama(); }, { once: true });
  };

  return { currentTheme, setThemePickerOpen, syncThemeControls, setTheme, setMessageColor, bindThemePicker };
};
})();
