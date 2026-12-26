(() => {
'use strict';

const mountSettingsNav = (dialog, settings, user, tr, enterPage = (_, open) => open()) => {
  if (!settings) return;
  dialog.querySelector('.settings-nav')?.remove();
  const rail = document.createElement('nav');
  rail.className = 'settings-nav';
  const main = dialog === settings;
  const shell = settings.querySelector('.settings-shell');
  if (main) {
    shell.querySelectorAll('.mobile-settings-search, [data-settings-page], [data-settings-back]').forEach(item => item.remove());
    const labels = [...shell.querySelectorAll(':scope > .settings-section-label')];
    const header = shell.querySelector('header');
    const back = document.createElement('button');
    back.type = 'button'; back.dataset.settingsBack = ''; back.setAttribute('aria-label',tr('Назад','Back'));
    back.innerHTML = '<svg class="ui-icon" aria-hidden="true"><use href="#icon-chevron-left"/></svg>';
    header.querySelector('.settings-header-leading').append(back);
    const title = header.querySelector('h2');
    const showPage = (name, label) => {
      shell.dataset.page = name;
      title.textContent = label;
      shell.scrollTop = 0;
    };
    const home = () => showPage('home',tr('Настройки','Settings'));
    back.onclick = home;
    dialog.oncancel = event => {
      if (back.offsetWidth) { event.preventDefault(); home(); }
    };
    home();
    for (const [index, name, icon, label] of [
      [2,'appearance','stars',tr('Оформление','Appearance')],
      [3,'data','file',tr('Данные и память','Data and storage')],
    ]) {
      const section = labels[index];
      if (!section) continue;
      const link = document.createElement('button');
      link.type = 'button'; link.dataset.settingsPage = name;
      link.innerHTML = '<span><svg class="ui-icon" aria-hidden="true"><use href="#icon-'+icon+'"/></svg></span>';
      link.append(label);
      link.onclick = () => enterPage(link, () => {
        showPage(name,label);
        back.focus({preventScroll:true});
      });
      section.before(link);
      for (let item = section; item && item !== labels[index+1]; item = item.nextElementSibling) {
        if (!item.matches('[data-action="language"],[data-action="report-bug"]')) item.dataset.subpage = name;
      }
    }
    const profileRow = shell.querySelector('[data-action="profile-settings"]');
    profileRow?.querySelector('.mobile-profile')?.remove();
    if (user?.username && profileRow) {
      profileRow.dataset.account = '';
      const copy = document.createElement('span');
      copy.className = 'mobile-profile';
      const name = document.createElement('strong'), handle = document.createElement('small');
      name.textContent = user.display_name || user.username; handle.textContent = '@' + user.username;
      copy.append(name,handle); profileRow.append(copy);
    } else if (profileRow) delete profileRow.dataset.account;
    const groups = [
      ['profile-settings','account-security','sessions','privacy'],
      ['appearance','notifications','sounds','notification-sounds','trash'],
      ['data','language','report-bug','native-update','install-app'],
      ['switch-account','logout']
    ];
    groups.forEach((group, i) => {
      const rows = group.map(action => shell.querySelector(':scope > [data-action="'+action+'"],:scope > [data-settings-page="'+action+'"]')).filter(Boolean);
      const visible = rows.filter(node => !node.hidden);
      rows.forEach((node,j) => {
        node.classList.toggle('group-first', node === visible[0]);
        node.classList.toggle('group-last', node === visible.at(-1));
        node.dataset.mobileGroup = String(i);
        node.style.setProperty('--settings-position', String(i*20+j+2));
      });
    });
    labels.forEach((label,i) => label.style.setProperty('--settings-position', String((i === 4 ? 3 : i)*20+1)));
    const mobile = document.createElement('input');
    mobile.type = 'search';
    mobile.className = 'mobile-settings-search';
    mobile.placeholder = tr('Поиск по настройкам', 'Search settings');
    mobile.setAttribute('aria-label', mobile.placeholder);
    shell.querySelector('header').after(mobile);
    const filter = () => {
      const query = mobile.value.trim().toLowerCase();
      shell.classList.toggle('search-active', !!query);
      let label = null;
      for (const item of shell.children) {
        if (item === mobile || item.matches('header')) continue;
        if (item.matches('.settings-section-label')) {
          label = item;
          label.classList.toggle('settings-filtered', !!query);
          continue;
        }
        const keywords = item.dataset.action === 'account-security' ? 'google 2fa пароль код вход восстановление password безопасность' : '';
        const text = [label?.textContent,item.textContent,item.getAttribute('aria-label'),keywords].join(' ').toLowerCase();
        const matches = text.includes(query);
        item.classList.toggle('settings-filtered', !matches);
        if (matches && !item.hidden) label?.classList.remove('settings-filtered');
      }
    };
    mobile.addEventListener('input', filter);
    filter();
  }
  const add = (tag, label, action, icon) => {
    const node = document.createElement(tag);
    if (icon) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      const use = document.createElementNS(ns,'use'); use.setAttribute('href','#icon-' + icon);
      svg.setAttribute('class','ui-icon'); svg.append(use); node.append(svg);
    }
    node.append(label);
    if (action) {
      node.type = 'button';
      node.addEventListener('click', action);
    }
    rail.append(node);
    return node;
  };
  add('h2', tr('Настройки','Settings'));
  const search = document.createElement('input');
  search.type = 'search'; search.placeholder = tr('Поиск по настройкам','Search settings');
  search.setAttribute('aria-label', search.placeholder); rail.append(search);
  const targets = [];
  function go(target, click) {
    if (dialog.querySelector('[aria-busy="true"]')) return;
    if (!main) {
      dialog.close();
      if (!settings.open) settings.showModal();
      const mobile = shell.querySelector('.mobile-settings-search');
      if (mobile) { mobile.value = ''; mobile.dispatchEvent(new Event('input')); }
    }
    if (click) target.click();
    else {
      target.scrollIntoView({block:'start'});
      target.tabIndex = -1; target.focus({preventScroll:true});
    }
  }
  const shortcut = (selector, label, icon, click = true, aliases = '') => {
    const target = shell.querySelector(selector);
    if (!target || target.hidden) return;
    const item = add('button', label, () => go(target, click), icon);
    targets.push([item, (label + ' ' + aliases).toLocaleLowerCase()]);
    return item;
  };
  const profile = shortcut('[data-action="profile-settings"]', user?.display_name || tr('Мой профиль','My profile'), 'user',true,'профиль profile');
  if (profile && user?.username) {
    const handle = document.createElement('small'); handle.textContent = '@' + user.username;
    profile.append(handle); profile.className = 'nav-profile';
  }
  add('small',tr('Аккаунт','Account'));
  if (main) shortcut('[data-action="account-security"]',tr('Вход и защита','Sign-in and security'),'shield',true,'Google пароль ключ код password безопасность');
  else {
    const current = add('button',tr('Вход и защита','Sign-in and security'), () => dialog.dispatchEvent(new Event('securityhome')), 'shield');
    current.className = 'is-current'; current.dataset.securityTab = 'security';
    targets.push([current,'google 2fa пароль ключ безопасность код вход и защита sign-in security password']);
  }
  shortcut('[data-action="sessions"]',tr('Устройства','Devices'),'grid',true,'сеансы sessions');
  shortcut('[data-action="privacy"]',tr('Приватность','Privacy'),'user');
  add('small',tr('Приложение','Application'));
  shortcut('.appearance-scope',tr('Оформление','Appearance'),'stars',false,'темы обои цвет фон theme wallpaper');
  shortcut('[data-action="notifications"]',tr('Уведомления','Notifications'),'bell');
  shortcut('[data-action="notification-sounds"]',tr('Звуки уведомлений','Notification sounds'),'volume');
  shortcut('[data-action="trash"]',tr('Корзина','Trash'),'trash');
  add('small',tr('Система','System'));
  shortcut('[data-action="clear-cache"]',tr('Данные и память','Data and storage'),'file',false,'очистить кэш cache export экспорт');
  const feedbackLabel = tr('Сообщить об ошибке','Report a bug');
  if (main) shortcut('[data-action="report-bug"]',feedbackLabel,'mail',true,'поддержка баг жалоба report');
  else if (shell.querySelector('[data-action="report-bug"]:not([hidden])')) {
    const feedback = add('button',feedbackLabel,() => dialog.dispatchEvent(new Event('feedbackpage')),'mail');
    feedback.dataset.securityTab = 'feedback';
    targets.push([feedback,feedbackLabel.toLocaleLowerCase() + ' поддержка баг жалоба report']);
  }
  shortcut('[data-action="language"]',tr('Язык','Language'),'chat',false);
  shortcut('[data-action="switch-account"]',tr('Сменить аккаунт','Switch account'),'user');
  if (!main) shortcut('.settings-dialog-header',tr('Все настройки','All settings'),'grid',false);
  const empty = add('p',tr('Ничего не найдено','No results')); empty.hidden = true;
  search.addEventListener('input', () => {
    const query = search.value.trim().toLocaleLowerCase();
    rail.querySelectorAll(':scope > small').forEach(item => { item.hidden = !!query; });
    targets.forEach(([node, text]) => { node.hidden = !text.includes(query); });
    empty.hidden = targets.some(([node]) => !node.hidden);
  });
  dialog.prepend(rail);
};
window.TaktSettingsNav = mountSettingsNav;

// Only warm the page the user is actually pressing. Never share a snapshot
// across accounts, chats, or separate visits to Settings.
window.TaktSettingsPages = ({
  dialog, getSessionGeneration, getActiveChatId, topAppDialog, showToast, tr, pages,
}) => {
  let pending;
  const cancel = () => {
    if (!pending) return;
    const {button, controller, timer} = pending;
    pending = null;
    clearTimeout(timer);
    controller.abort();
    button.removeAttribute('aria-busy');
  };
  const current = item => item === pending && dialog.open && topAppDialog() === dialog &&
    getSessionGeneration() === item.generation && getActiveChatId() === item.chatId;
  const readFor = button => pages.get(button?.dataset?.action || button?.dataset?.settingsPage);
  const start = (button, read) => {
    if (pending?.button === button && current(pending)) return pending;
    cancel();
    const controller = new AbortController();
    const item = pending = {button, controller, generation:getSessionGeneration(), chatId:getActiveChatId()};
    // A drag, long press or cancelled click must not leave data in memory.
    item.timer = setTimeout(cancel, 1500);
    item.result = read(controller.signal).then(value => ({value}), error => ({error}));
    return item;
  };
  dialog.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    const button = event.target.closest('button');
    const page = readFor(button);
    if (page && !button.disabled && !navigator.connection?.saveData) start(button, page);
    else cancel();
  }, {passive:true});
  dialog.addEventListener('pointercancel', cancel);
  dialog.addEventListener('close', cancel);
  dialog.addEventListener('input', cancel);
  dialog.addEventListener('click', event => {
    if (pending && !pending.button.contains(event.target)) cancel();
  }, true);
  return async (target, open) => {
    const read = readFor(target);
    if (!read || !dialog.contains(target) || topAppDialog() !== dialog) return open();
    const item = start(target, read);
    if (item.committed) return;
    item.committed = true;
    clearTimeout(item.timer);
    target.setAttribute('aria-busy', 'true');
    item.timer = setTimeout(() => {
      if (current(item)) showToast(tr('Сервер не ответил. Нажмите ещё раз.', 'Server timeout. Tap again.'));
      cancel();
    }, 15000);
    const {value, error} = await item.result;
    if (item !== pending) return;
    const valid = current(item);
    cancel();
    if (!valid) return;
    if (error) showToast(error.message);
    else open(value);
  };
};

window.TaktSettingsCommands = ({
  session, enterPage = (_, open) => open(),
  app, tr, profilePopover, settingsDialog, privacyDialog, themeChoices, realtime, iconMarkup, showToast,
  setTheme, setMessageColor, setLauncherIcon, setThemePickerOpen, closeFloatingMenus, togglePopover, refreshCacheSettingsHint, clearCache,
  openAppDialog, installApp, openProfileSettings, closeProfileSettings, chooseProfileAvatar, viewProfileAvatar,
  closeAvatarCrop, applyAvatarCrop, removeProfileAvatar, toggleLocale, openSessions, openAccountSecurity, exportData,
  openNotificationSettings, refreshOpenNotificationStatus, loadNotificationPreferences, toggleSounds, checkConnection,
  nativeUpdateState, getConnectionState, releaseClientDatabases, waitForClientOperation, persistDraft, syncNativeUpdateUI,
  showComposerSaveError, openNativeUpdate, closeNativeUpdate, applyNativeUpdate, notificationsDialog, toggleDeviceNotifications,
  testDeviceNotification, switchAccount, cancelAccountSwitch, logout, renewSession, demoLogin, closeSessions, getSessionGeneration,
}) => ({
    'set-theme': (target) => {
      globalThis.TaktCustomAppearance?.clearTheme?.();
      setTheme(target.dataset.themeChoice || target.dataset.mobileThemeChoice);
    },
    'set-message-color': (target) => { setMessageColor(target.dataset.messageColorChoice); },
    'set-launcher-icon': (target) => { setLauncherIcon(target.dataset.launcherIconChoice); },
    'theme': () => {
      profilePopover.hidden = true;
      setThemePickerOpen(true);
      themeChoices.find((choice) => choice.classList.contains('is-active'))?.focus({ preventScroll: true });
    },
    'profile': (target, event) => {
      closeFloatingMenus(); togglePopover(profilePopover);
      if (!profilePopover.hidden && event?.detail === 0) profilePopover.querySelector('button')?.focus({ preventScroll: true });
    },
    'close-profile-popover': () => { profilePopover.hidden = true; },
    'clear-cache': (target) => { void clearCache(target); },
    'settings': () => {
      openAccountSecurity?.warmScript?.();
      if (!window.matchMedia?.('(max-width:820px)').matches) void refreshCacheSettingsHint();
      mountSettingsNav(settingsDialog, settingsDialog, session?.serverState?.current_user, tr, enterPage);
      settingsDialog.querySelector('.settings-shell').scrollTop = 0;
      closeFloatingMenus(); openAppDialog(settingsDialog);
    },
    'close-settings': () => { settingsDialog.close(); },
    'install-app': () => { void installApp(); },
    'profile-settings': () => { openProfileSettings(); },
    'open-own-profile': () => { openProfileSettings(); },
    'close-profile-settings': () => { closeProfileSettings(); },
    'choose-profile-avatar': () => { chooseProfileAvatar(); },
    'view-profile-avatar': () => { viewProfileAvatar(); },
    'close-avatar-crop': () => { closeAvatarCrop(); },
    'apply-avatar-crop': () => { void applyAvatarCrop(); },
    'remove-profile-avatar': () => { void removeProfileAvatar(); },
    'language': () => { toggleLocale(); },
    'sessions': target => enterPage(target, openSessions),
    'report-bug': () => { void openAccountSecurity('feedback'); },
    'account-security': target => enterPage(target, snapshot => openAccountSecurity(null, snapshot)),
    'privacy': () => { openAppDialog(privacyDialog); },
    'close-privacy': () => { privacyDialog.close(); },
    'privacy-sessions': () => { privacyDialog.close(); void openSessions(); },
    'export': () => { void exportData(); },
    'notifications': target => { closeFloatingMenus(); void enterPage(target, openNotificationSettings); },
    'retry-notification-device': () => { void refreshOpenNotificationStatus(); },
    'retry-notification-settings': () => { void loadNotificationPreferences(); },
    'notification-sounds': () => { globalThis.TaktNotificationSounds?.open({app, openDialog: openAppDialog, tr, icon: iconMarkup, notify: showToast}); },
    'sounds': toggleSounds,
    'retry-connection': () => { void checkConnection({interactive: true}); },
    'copy-diagnostics': () => {
      const info = JSON.stringify({ web: app.dataset.release, shell: nativeUpdateState()?.installed_version || (document.documentElement.dataset.appShell === 'native' ? 'unknown' : 'browser'), platform: navigator.userAgentData?.platform || navigator.platform, connection: getConnectionState(), nativeConnection: window.taktNativeConnectionInfo || null, viewport: `${window.innerWidth}×${window.innerHeight}` }, null, 2);
      void Promise.resolve().then(() => navigator.clipboard.writeText(info)).then(() => showToast(tr('Техническая информация скопирована', 'Technical information copied'))).catch(() => showToast(tr('Не удалось скопировать информацию', 'Could not copy information')));
    },
    'retry-startup': () => {
      releaseClientDatabases(true);
      window.location.reload();
    },
    'reload-app': () => {
      if (app.classList.contains('is-updating')) return;
      const generation = getSessionGeneration();
      app.classList.add('is-updating');
      const updateButtons = [...app.querySelectorAll('[data-action="reload-app"]')];
      updateButtons.forEach(button => { button.disabled = true; button.setAttribute('aria-label', tr('Сохраняем и обновляем…', 'Saving and updating…')); });
      showToast(tr('Сохраняем черновик и обновляем приложение…', 'Saving your draft and updating…'));
      const releaseUpdateUi = () => {
        app.classList.remove('is-updating');
        updateButtons.forEach(button => { button.disabled = false; });
        syncNativeUpdateUI();
      };
      void new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))).then(() =>
        generation === getSessionGeneration() && waitForClientOperation(persistDraft())
      ).then(() => {
        if (generation !== getSessionGeneration()) { releaseUpdateUi(); return; }
        realtime.realtimeRunning = false;
        realtime.realtimeAbort?.abort();
        window.location.reload();
      }).catch((error) => { releaseUpdateUi(); if (generation !== getSessionGeneration()) return; showComposerSaveError(error); showToast(tr('Перед обновлением нужно сохранить черновик. Нажмите «Повторить».', 'Save the draft before updating. Press Retry.')); });
    },
    'native-update': () => { openNativeUpdate(); },
    'close-native-update': () => { closeNativeUpdate(); },
    'apply-native-update': (target) => { applyNativeUpdate(target); },
    'close-notifications': () => { notificationsDialog.close(); },
    'notification-toggle': () => {
      void toggleDeviceNotifications();
    },
    'notification-test': () => { testDeviceNotification(); },
    'switch-account': () => { switchAccount(); },
    'cancel-account-switch': () => { cancelAccountSwitch(); },
    'logout': () => { logout(); },
    'renew-session': () => { void renewSession(); },
    'demo-login': () => { void demoLogin(); },
    'close-sessions': () => { closeSessions(); },
});
})();
