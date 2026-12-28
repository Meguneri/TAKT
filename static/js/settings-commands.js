(() => {
'use strict';

const settingsViews = new WeakMap();

function bindRail(rail, search, filter) {
  search.addEventListener('input', filter);
  rail.addEventListener('keydown', event => {
    const key = event.key;
    if (event.altKey || event.ctrlKey || event.metaKey ||
        !['ArrowDown','ArrowUp','Home','End'].includes(key) ||
        (event.target === search && (key === 'Home' || key === 'End'))) return;
    const rows = [...rail.querySelectorAll('button:enabled')].filter(row => row.offsetWidth);
    if (!rows.length) return;
    event.preventDefault();
    const i = rows.indexOf(event.target);
    if (key === 'ArrowUp' && i === 0) return search.focus();
    const next = key === 'Home' ? 0 : key === 'End' || (key === 'ArrowUp' && i < 0)
      ? rows.length - 1 : Math.min(rows.length - 1,i + (key === 'ArrowUp' ? -1 : 1));
    rows[next].focus();
  });
}

// Reuse a single painted frame. A second animated scene in a settings
// dialog would keep the GPU busy while the user was choosing colours.
function watchAppearanceExample(dialog, shell) {
  const sample = shell.querySelector('[data-appearance-example]');
  const canvas = sample?.querySelector('canvas');
  if (!canvas) return () => {};
  const root = document.documentElement;
  const app = dialog.closest('.messenger-app');
  const scene = new MutationObserver(paint);
  const selection = new MutationObserver(paint);
  const sky = document.querySelector('[data-cosmos-panorama]');
  function paint() {
    scene.disconnect();
    delete canvas.dataset.painted;
    sample.style.removeProperty('--example-cosmos');
    if (!dialog.open || shell.dataset.page !== 'appearance' || root.hasAttribute('data-custom-theme') ||
        root.hasAttribute('data-personal-wallpaper')) return;
    if (root.dataset.themeVariant === 'cosmos' && sky?.currentSrc && matchMedia('(min-width:821px)').matches) {
      sample.style.setProperty('--example-cosmos', 'url(' + JSON.stringify(sky.currentSrc) + ')');
    }
    if (root.dataset.themeVariant !== 'aurora' || !app) return;
    const source = app.querySelector('.aurora-wallpaper');
    if (!source) return scene.observe(app,{childList:true});
    if (!source.hasAttribute('data-painted')) return scene.observe(source,{attributeFilter:['data-painted']});
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(source,0,0,canvas.width,canvas.height);
      canvas.dataset.painted = '';
    } catch { /* The static scene also works without a canvas context. */ }
  }
  const opened = new MutationObserver(sync);
  function sync() {
    if (dialog.open) {
      selection.observe(shell,{attributeFilter:['data-page','data-wide']});
      selection.observe(root,{attributeFilter:['data-theme-variant','data-custom-theme','data-personal-wallpaper']});
      sky?.addEventListener('load',paint);
      paint();
    } else stop();
  }
  function stop() {
    scene.disconnect();
    selection.disconnect();
    sky?.removeEventListener('load',paint);
  }
  opened.observe(dialog,{attributeFilter:['open']});
  sync();
  return () => { opened.disconnect(); stop(); };
}

// Reuse the actual command buttons so native visibility, counters, keyboard
// focus and the original dialog listeners survive a resize in either direction.
function desktopNavigation(dialog, shell, rail, rows, tr, showPage, home, user, openMain) {
  const wide = matchMedia('(min-width:821px)');
  const title = document.createElement('h2');
  title.textContent = tr('Настройки','Settings');
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = tr('Поиск по настройкам','Search settings');
  search.setAttribute('aria-label', search.placeholder);
  rail.setAttribute('aria-label',title.textContent);
  const empty = document.createElement('p');
  empty.textContent = tr('Ничего не найдено','No results');
  const aliases = {
    'profile-settings': 'профиль profile',
    'account-security': 'google 2fa пароль код вход восстановление password безопасность утечка',
    sessions: 'устройства devices sessions',
    appearance: 'темы обои цвет фон theme wallpaper',
    data: 'кэш кеш память cache export экспорт скачать download диагностика',
    'report-bug': 'поддержка баг жалоба report',
    language: 'язык language русский english',
  };
  const links = rows.map(([key, button, group]) => {
    const anchor = document.createComment('settings ' + key);
    button.before(anchor);
    return {key, button, group, anchor};
  });
  const labels = [tr('Аккаунт','Account'),tr('Приложение','Application'),tr('Система','System')];
  const matches = (button,key,q) => [button.textContent,button.getAttribute('aria-label'),aliases[key]]
    .join(' ').toLocaleLowerCase().includes(q);
  const filter = () => {
    const q = search.value.trim().toLocaleLowerCase();
    rail.querySelectorAll(':scope > small').forEach(label => label.hidden = !!q);
    let count = 0;
    for (const {key, button} of links) {
      const visible = matches(button,key,q);
      button.classList.toggle('rail-filtered', !visible);
      if (!button.hidden && visible) count++;
    }
    empty.hidden = !!count;
  };
  bindRail(rail, search, filter);
  const select = key => {
    const current = links.find(row => row.key === key && row.button.dataset.settingsPage);
    if (!current) return;
    showPage(key,current.button.textContent);
    for (const {button} of links) {
      if (button === current.button) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    }
  };
  const restore = () => {
    for (const {anchor,button} of links) {
      anchor.after(button);
      button.classList.remove('rail-filtered');
      button.removeAttribute('aria-current');
    }
    rail.replaceChildren();
    delete shell.dataset.wide;
  };
  const layout = () => {
    const previous = shell.dataset.page;
    const focus = document.activeElement;
    if (wide.matches) {
      const mobile = shell.querySelector('.mobile-settings-search');
      search.value = mobile.value;
      mobile.value = '';
      mobile.dispatchEvent(new Event('input'));
      shell.dataset.wide = '';
      rail.replaceChildren(title,search);
      let last = -1;
      for (const {button,group} of links) {
        if (last !== group && labels[group]) {
          const label = document.createElement('small');
          label.textContent = labels[group];
          rail.append(label);
        }
        last = group;
        rail.append(button);
      }
      rail.append(empty);
      select(previous === 'data' ? 'data' : 'appearance');
      filter();
    } else {
      restore();
      home();
    }
    if (dialog.open && focus?.isConnected && dialog.contains(focus) && focus.offsetWidth) focus.focus({preventScroll:true});
  };
  const stopExample = watchAppearanceExample(dialog,shell);
  const cleanup = () => {
    stopExample();
    wide.removeEventListener('change', layout);
    restore();
    links.forEach(({anchor}) => anchor.remove());
  };
  const resetSearch = () => { search.value = ''; filter(); };
  const account = user && {username:user.username, display_name:user.display_name};
  settingsViews.set(dialog,{cleanup,select,user:account,tr,openMain,links,labels,resetSearch,matches});
  dialog.prepend(rail);
  wide.addEventListener('change', layout);
  layout();
}


const mountSettingsNav = (dialog, settings, user, tr, enterPage = (_, open) => open(), openMain = d => d.showModal()) => {
  if (!settings) return;
  settingsViews.get(dialog)?.cleanup();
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
    let homeScrollTop = 0;
    const returnHome = () => {
      // Mobile subpages share one dialog, so closing a subpage does not
      // trigger the browser's native dialog focus restoration.
      const link = shell.querySelector(`[data-settings-page="${shell.dataset.page}"]`);
      home();
      shell.scrollTop = homeScrollTop;
      link?.focus();
    };
    back.onclick = returnHome;
    dialog.oncancel = event => {
      if (back.offsetWidth) { event.preventDefault(); returnHome(); }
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
        if (shell.hasAttribute('data-wide')) settingsViews.get(settings).select(name);
        else {
          homeScrollTop = shell.scrollTop;
          showPage(name,label);
          back.focus({preventScroll:true});
        }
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
    const ordered = [];
    groups.forEach((group, i) => {
      const rows = group.map(action => shell.querySelector(':scope > [data-action="'+action+'"],:scope > [data-settings-page="'+action+'"]')).filter(Boolean);
      const visible = rows.filter(node => !node.hidden);
      rows.forEach((node,j) => {
        node.classList.toggle('group-first', node === visible[0]);
        node.classList.toggle('group-last', node === visible.at(-1));
        ordered.push([node.dataset.action || node.dataset.settingsPage,node,i]);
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
    desktopNavigation(dialog, shell, rail, ordered, tr, showPage, home, user, openMain);
    return;
  }
  // Nested dialogs keep their normal lifecycle and validation. Only the
  // navigation is mirrored; a single original command handles each action.
  if (!settingsViews.has(settings)) mountSettingsNav(settings,settings,user,tr);
  const view = settingsViews.get(settings);
  const security = dialog.hasAttribute('data-account-security-dialog');
  const name = dialog.dataset.settingsChild;
  const heading = document.createElement('h2');
  heading.textContent = tr('Настройки','Settings');
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = tr('Поиск по настройкам','Search settings');
  search.setAttribute('aria-label',search.placeholder);
  rail.setAttribute('aria-label',heading.textContent);
  rail.append(heading,search);
  const targets = [];
  let last = -1;
  for (const {button,key,group} of view.links) {
    if (button.hidden) continue;
    if (last !== group && view.labels[group]) {
      const label = document.createElement('small');
      label.textContent = view.labels[group];
      rail.append(label);
    }
    last = group;
    const row = document.createElement('button');
    row.type = 'button';
    row.classList.toggle('danger-action',button.classList.contains('danger-action'));
    const icon = button.querySelector('svg');
    if (icon) row.append(icon.cloneNode(true));
    if (key === 'profile-settings' && user?.username) {
      row.className = 'nav-profile';
      const handle = document.createElement('small');
      handle.textContent = '@' + user.username;
      row.append(user.display_name || user.username, handle);
    } else {
      row.append(...[...button.childNodes].filter(node => node.nodeType === Node.TEXT_NODE)
        .map(node => node.textContent.trim()).filter(Boolean));
      if (key === 'language') {
        const language = document.createElement('span');
        language.className = 'language-code';
        language.textContent = button.querySelector('[data-language-code]')?.textContent;
        row.append(language,button.querySelector('[data-language-label]')?.textContent);
      }
    }
    if (key === name) {
      row.classList.add('is-current');
      row.setAttribute('aria-current','page');
    }
    if (security && ['account-security','report-bug'].includes(key)) {
      row.dataset.securityTab = key === 'account-security' ? 'security' : 'feedback';
      row.addEventListener('click',() => dialog.dispatchEvent(new Event(key === 'account-security' ? 'securityhome' : 'feedbackpage')));
    } else row.addEventListener('click', () => {
      if (button.hidden || button.disabled || dialog.querySelector('[aria-busy="true"]') ||
          settingsViews.get(settings) !== view) return;
      if (key === name) return dialog.querySelector('.dialog-shell')?.scrollTo(0,0);
      dialog.close();
      if (!settings.open) view.openMain(settings);
      view.resetSearch();
      button.focus({preventScroll:true});
      button.click();
    });
    targets.push([row, key]);
    rail.append(row);
  }
  const empty = document.createElement('p');
  empty.textContent = tr('Ничего не найдено','No results');
  empty.hidden = true;
  rail.append(empty);
  bindRail(rail,search, () => {
    const q = search.value.trim().toLocaleLowerCase();
    rail.querySelectorAll(':scope > small').forEach(label => label.hidden = !!q);
    for (const [row,key] of targets) row.hidden = !view.matches(row,key,q);
    empty.hidden = targets.some(([row])=>!row.hidden);
  });
  dialog.prepend(rail);
};
const childSections = new Map([
  ['[data-profile-dialog]','profile-settings'], ['[data-privacy-dialog]','privacy'],
  ['[data-sessions-dialog]','sessions'], ['[data-notifications-dialog]','notifications'],
  ['.notification-sound-dialog','notification-sounds'], ['[data-trash-dialog]','trash'],
]);
mountSettingsNav.attach = (dialog, settings) => {
  const view = settingsViews.get(settings);
  if (!view || !settings.open) return;
  const section = [...childSections].find(([selector]) => dialog.matches(selector));
  if (!section) return;
  dialog.dataset.settingsChild = section[1];
  mountSettingsNav(dialog,settings,view.user,view.tr);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    delete dialog.dataset.settingsChild;
    dialog.querySelector('.settings-nav')?.remove();
  }, {once:true});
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
  updateDraftState, waitForComposerWrites,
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
      mountSettingsNav(settingsDialog, settingsDialog, session?.serverState?.current_user, tr, enterPage, openAppDialog);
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
      const labels = updateButtons.map(button => button.getAttribute?.('aria-label') || button.title || '');
      updateButtons.forEach(button => { button.disabled = true; button.setAttribute('aria-label', tr('Сохраняем и обновляем…', 'Saving and updating…')); });
      showToast(tr('Сохраняем черновик и обновляем приложение…', 'Saving your draft and updating…'));
      const releaseUpdateUi = () => {
        app.classList.remove('is-updating');
        updateButtons.forEach((button,index) => { button.disabled = false; button.setAttribute('aria-label', labels[index]); });
        syncNativeUpdateUI();
      };
      void new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))).then(async () => {
        // A user can keep typing during an IndexedDB write. Save the new
        // revision too, or leave the editor intact if it still changes.
        for (let attempt = 0; attempt < 2; attempt++) {
          if (generation !== getSessionGeneration()) return false;
          const before = updateDraftState?.();
          if (before?.busy) {
            showToast(tr('Завершите звонок, запись или отправку и повторите обновление.', 'Finish the call, recording or upload before updating.'));
            return false;
          }
          await waitForClientOperation(persistDraft());
          if (waitForComposerWrites) {
            const writes = await waitForClientOperation(waitForComposerWrites());
            const failed = writes?.find(write => write.status === 'rejected');
            if (failed) throw failed.reason;
          }
          if (generation !== getSessionGeneration()) return false;
          const after = updateDraftState?.();
          if (after?.volatile) {
            showToast(tr('Вложения пока не сохранены. Отправьте их до обновления.', 'Attachments are not saved yet. Send them before updating.'));
            return false;
          }
          if (!after?.busy && before?.key === after?.key && before?.revision === after?.revision) return true;
        }
        showToast(tr('Черновик изменился. Закончив ввод, повторите обновление.', 'Your draft changed. Finish typing and try the update again.'));
        return false;
      }).then(ready => {
        if (!ready || generation !== getSessionGeneration()) { releaseUpdateUi(); return; }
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
