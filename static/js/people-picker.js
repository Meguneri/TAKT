(() => {
'use strict';

window.TaktPeoplePicker = ({
  app, peopleInput, newChatForm, newChatDialog, openAppDialog, make, makeAvatar, tr, requestJson, animateCollection, showToast,
  loadState, navigateToChat, switchView, getSessionGeneration,
}) => {
  const peopleResults = app.querySelector('[data-people-results]');
  const peopleStatus = app.querySelector('[data-people-status]');
  const groupTitle = app.querySelector('[data-group-title]');
  const errorBox = app.querySelector('[data-new-chat-error]');
  const submitButton = newChatForm.querySelector('[type="submit"]');
  let peopleTimer = 0;
  let peopleRequestToken = 0;
  let dialogVersion = 0;

  const cancelPeopleSearch = () => {
    window.clearTimeout(peopleTimer);
    ++peopleRequestToken;
    peopleResults.classList.remove('is-loading');
  };

  const resetPeopleSearch = () => {
    cancelPeopleSearch();
    peopleStatus.textContent = '';
    peopleResults.replaceChildren(make('p', '', tr('Введите имя — Такт покажет зарегистрированных пользователей.', 'Enter a name to find registered Takt users.')));
  };

  const renderPeople = async (requestToken) => {
    const generation = getSessionGeneration();
    const current = () => requestToken === peopleRequestToken && generation === getSessionGeneration();
    const query = peopleInput.value.split(',').at(-1).trim().replace(/^@/, '');
    if (!query) { resetPeopleSearch(); return; }
    peopleResults.classList.add('is-loading');
    try {
      const data = await requestJson(`/api/users?q=${encodeURIComponent(query)}`);
      if (!current()) return;
      peopleStatus.textContent = data.users.length
        ? tr(`Найдено пользователей — ${data.users.length}`, `Users found — ${data.users.length}`)
        : tr('Никого не нашли. Проверьте логин.', 'No one was found. Check the username.');
      if (!data.users.length) {
        peopleResults.replaceChildren(make('p', '', tr('Никого не нашли. Проверьте логин.', 'No one was found. Check the username.')));
        return;
      }
      const results = data.users.map((user) => {
        const button = make('button', 'person-result');
        button.type = 'button'; button.dataset.personUsername = user.username;
        const avatar = makeAvatar('avatar avatar-blue', user.avatar, user.display_name);
        avatar.setAttribute('aria-hidden', 'true');
        button.append(avatar);
        const copy = make('span'); copy.append(make('strong', '', user.display_name), make('small', '', `@${user.username}`));
        button.append(copy);
        return button;
      });
      peopleResults.replaceChildren(...results);
      animateCollection(peopleResults);
    } catch (error) {
      if (current()) showToast(error.message);
    } finally {
      if (current()) peopleResults.classList.remove('is-loading');
    }
  };

  const addPerson = (username) => {
    cancelPeopleSearch();
    const current = peopleInput.value.split(',').slice(0, -1).map((value) => value.trim()).filter(Boolean);
    const kind = newChatForm.elements.kind.value;
    const values = kind === 'direct' ? [`@${username}`] : [...new Set([...current, `@${username}`])];
    peopleInput.value = `${values.join(', ')}${kind === 'group' ? ', ' : ''}`;
    peopleStatus.textContent = tr('Участник добавлен. Можно создать чат.', 'Member added. You can create the chat.');
    peopleResults.replaceChildren(make('p', '', peopleStatus.textContent));
    peopleInput.focus();
  };

  const openNewChat = (query = '') => {
    if (newChatDialog.open) return;
    const version = ++dialogVersion;
    newChatForm.reset();
    submitButton.disabled = false;
    groupTitle.hidden = true;
    errorBox.hidden = true;
    resetPeopleSearch();
    openAppDialog(newChatDialog);
    if (typeof query === 'string' && query.trim()) {
      peopleInput.value = query.trim().slice(0, 80);
      void renderPeople(++peopleRequestToken);
    }
    window.setTimeout(() => {
      if (version === dialogVersion && newChatDialog.open) peopleInput.focus();
    }, 30);
  };

  const closeNewChat = () => {
    newChatDialog.close();
    cancelPeopleSearch();
  };

  const submitNewChat = async (event) => {
    event.preventDefault();
    if (submitButton.disabled || !newChatDialog.open) return;
    const generation = getSessionGeneration();
    const version = dialogVersion;
    const sameSession = () => generation === getSessionGeneration() && version === dialogVersion;
    const { kind, title, usernames } = newChatForm.elements;
    const names = usernames.value.split(',').map((value) => value.trim().replace(/^@/, '')).filter(Boolean);
    submitButton.disabled = true;
    errorBox.hidden = true;
    try {
      const data = await requestJson('/api/chats', {
        method: 'POST', body: JSON.stringify({ kind: kind.value, title: title.value, usernames: names }),
      });
      if (!sameSession() || !newChatDialog.open) return;
      closeNewChat();
      await loadState(false);
      if (!sameSession()) return;
      switchView('chats');
      await navigateToChat(data.chat.id);
      if (sameSession()) showToast(data.existing ? tr('Этот чат уже существует', 'This chat already exists') : tr('Чат создан', 'Chat created'));
    } catch (error) {
      if (sameSession() && newChatDialog.open) { errorBox.textContent = error.message; errorBox.hidden = false; }
      else if (sameSession()) showToast(error.message);
    } finally {
      if (sameSession()) submitButton.disabled = false;
    }
  };

  const bindNewChatForm = () => {
    newChatForm.addEventListener('keydown', event => {
      window.TaktSearchKeys(event, peopleInput, peopleResults);
    });
    peopleInput.addEventListener('input', () => {
      peopleStatus.textContent = '';
      peopleResults.querySelectorAll?.('[data-person-username]').forEach(button => button.remove());
      window.clearTimeout(peopleTimer);
      const requestToken = ++peopleRequestToken;
      peopleTimer = window.setTimeout(() => void renderPeople(requestToken), 180);
    });
    newChatForm.addEventListener('submit', submitNewChat);
    newChatForm.addEventListener('change', (event) => {
      if (event.target.name !== 'kind') return;
      groupTitle.hidden = event.target.value !== 'group';
      peopleInput.value = '';
      resetPeopleSearch();
    });
    newChatDialog.addEventListener('close', () => { if (!newChatDialog.open) resetPeopleSearch(); });
  };

  return { addPerson, openNewChat, closeNewChat, bindNewChatForm };
};
})();
