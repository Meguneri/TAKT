(() => {
'use strict';

window.TaktViewNavigation = ({
  app, list, listHeader, title, eyebrow, attention, filterRow, caughtUp, settingsDialog, profilePopover, pinterestEntry,
  mobileLayoutPreference, getView, setView, isPinterestActive, renderInbox, renderChats, renderSpaces, renderFeeds, renderCalls,
  tr, animateCollection, playMotion,
}) => {
  const buttons = app.querySelectorAll('[data-view]');
  const listPanel = app.querySelector('.list-panel');
  const settings = app.querySelector('.mobile-settings-button');
  const views = new Map([
    ['inbox', ['Входящие', 'Inbox', 'Новые сообщения', 'New messages', renderInbox]],
    ['chats', ['Чаты', 'Chats', 'Все разговоры', 'All conversations', renderChats]],
    ['spaces', ['Группы', 'Groups', 'До 100 участников', 'Up to 100 members', renderSpaces]],
    ['feeds', ['Ленты', 'Feeds', 'Новости и мемы на русском', 'News and memes in Russian', renderFeeds]],
    ['calls', ['Звонки', 'Calls', 'Аудио и видео', 'Audio and video', renderCalls]],
  ]);

  const updateCurrentPage = (button, active) => {
    if (!button) return;
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  };

  const syncNavigationSemantics = () => {
    const settingsOpen = !profilePopover.hidden || settingsDialog.open;
    const mobileSettingsOpen = mobileLayoutPreference.matches && settingsOpen;
    const pinterestActive = isPinterestActive();
    const view = getView();
    for (const button of buttons) {
      const active = !mobileSettingsOpen && !pinterestActive && button.dataset.view === view;
      button.classList.toggle('is-active', active);
      updateCurrentPage(button, active);
    }
    settings?.classList.toggle('is-active', settingsOpen);
    settings?.setAttribute('aria-expanded', String(settingsOpen));
    updateCurrentPage(settings, mobileSettingsOpen);
    updateCurrentPage(pinterestEntry, pinterestActive && !mobileSettingsOpen);
  };

  const switchView = (view) => {
    const configuration = views.get(view);
    if (!configuration) return;
    const changed = getView() !== view;
    setView(view);
    listHeader.dataset.listView = view;
    syncNavigationSemantics();
    const [ruTitle, enTitle, ruEyebrow, enEyebrow, render] = configuration;
    const heading = tr(ruTitle, enTitle);
    listPanel.setAttribute('aria-label', heading);
    title.textContent = heading;
    eyebrow.textContent = tr(ruEyebrow, enEyebrow);
    if (view !== 'inbox') {
      attention.hidden = true;
      filterRow.hidden = true;
      caughtUp.hidden = true;
    }
    render();
    if (changed) {
      animateCollection(list);
      playMotion(listHeader.firstElementChild, [
        { opacity: .55, transform: 'translateY(3px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ], { duration: 160 });
    }
  };

  const bindSettingsNavigation = () => {
    const observer = new MutationObserver(syncNavigationSemantics);
    observer.observe(profilePopover, { attributes: true, attributeFilter: ['hidden'] });
    observer.observe(settingsDialog, { attributes: true, attributeFilter: ['open'] });
    mobileLayoutPreference.addEventListener?.('change', syncNavigationSemantics);
  };

  return { switchView, syncNavigationSemantics, bindSettingsNavigation };
};
})();
