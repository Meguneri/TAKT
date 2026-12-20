(() => {
'use strict';

window.TaktAppChrome = ({ app, profilePopover, installAppButton, launcherIconSettings, launcherIconChoices,
  mobileLayoutPreference, syncNativeUpdateUI, tr, showToast }) => {
  let deferredInstallPrompt = null;

  const standaloneDisplay = window.matchMedia('(display-mode: standalone)');
  const isInstalledApp = () => standaloneDisplay.matches || window.navigator.standalone === true;
  const syncInstallAppButton = () => {
    if (installAppButton) installAppButton.hidden = isInstalledApp() || !deferredInstallPrompt;
  };
  const installApp = async () => {
    if (!deferredInstallPrompt) return;
    const prompt = deferredInstallPrompt;
    deferredInstallPrompt = null;
    profilePopover.hidden = true;
    syncInstallAppButton();
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === 'accepted') showToast(tr('Приложение установлено', 'App installed'));
    } catch {
      showToast(tr('Не удалось открыть установку приложения', 'Could not open the app installer'));
    }
  };

  const syncLauncherIconSettings = () => {
    const bridge = window.TaktLauncherIcons;
    const supported = Boolean(bridge && typeof bridge.getCurrent === 'function' && typeof bridge.setCurrent === 'function');
    if (launcherIconSettings) launcherIconSettings.hidden = !supported;
    if (!supported) return;
    let current;
    try { current = String(bridge.getCurrent() || 'default'); } catch { return; }
    for (const choice of launcherIconChoices) {
      const active = choice.dataset.launcherIconChoice === current;
      choice.classList.toggle('is-active', active);
      choice.setAttribute('aria-checked', String(active));
    }
  };

  const setLauncherIcon = (icon) => {
    const bridge = window.TaktLauncherIcons;
    if (!bridge || !launcherIconChoices.some((choice) => choice.dataset.launcherIconChoice === icon)) return;
    launcherIconChoices.forEach((choice) => { choice.disabled = true; });
    try {
      if (!bridge.setCurrent(icon)) throw new Error('launcher icon rejected');
      syncLauncherIconSettings();
      showToast(tr('Иконка изменена', 'App icon changed'));
    } catch {
      showToast(tr('Не удалось изменить иконку', 'Could not change the app icon'));
    } finally {
      launcherIconChoices.forEach((choice) => { choice.disabled = false; });
    }
  };

  const appliedInsets = new Map();
  const syncNativeSafeArea = () => {
    const bridge = window.TaktNativeInsets;
    if (!bridge || typeof bridge.isReady !== 'function' || !bridge.isReady()) return;
    const root = document.documentElement;
    const values = {
      top: Number(bridge.getTop()), right: Number(bridge.getRight()),
      bottom: Number(bridge.getBottom()), left: Number(bridge.getLeft()),
    };
    if (Object.values(values).some((value) => !Number.isFinite(value) || value < 0)) return;
    for (const [edge, value] of Object.entries(values)) {
      if (appliedInsets.get(edge) === value) continue;
      root.style.setProperty(`--takt-native-safe-${edge}`, `${value}px`);
      appliedInsets.set(edge, value);
    }
  };

  const indicator = app.querySelector('[data-update-banner]');
  const mobileUpdateSlot = app.querySelector('[data-mobile-update-slot]');
  const desktopUpdateSlot = app.querySelector('.rail-bottom');
  const placeUpdateIndicator = () => {
    const destination = mobileLayoutPreference.matches ? mobileUpdateSlot : desktopUpdateSlot;
    if (indicator && destination && indicator.parentElement !== destination) {
      destination.prepend(indicator);
      syncNativeUpdateUI?.();
    }
  };

  const bindAppChrome = () => {
    placeUpdateIndicator();
    mobileLayoutPreference.addEventListener('change', placeUpdateIndicator);
    window.addEventListener('resize', syncNativeSafeArea, { passive: true });
    window.addEventListener('takt-native-insets', syncNativeSafeArea);
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
      syncInstallAppButton();
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      syncInstallAppButton();
    });
    standaloneDisplay.addEventListener?.('change', syncInstallAppButton);
    syncNativeSafeArea();
    syncLauncherIconSettings();
    syncInstallAppButton();
  };

  return { bindAppChrome, installApp, setLauncherIcon };
};
})();
