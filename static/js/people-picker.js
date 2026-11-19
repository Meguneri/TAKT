(() => {
'use strict';

window.TaktPeoplePicker = ({ app, peopleInput, newChatForm, make, makeAvatar, tr, requestJson, animateCollection, showToast }) => {
  const peopleResults = app.querySelector('[data-people-results]');
  let peopleTimer = 0;
  let peopleRequestToken = 0;

  const renderPeople = async () => {
    const requestToken = ++peopleRequestToken;
    const query = peopleInput.value.split(',').at(-1).trim().replace(/^@/, '');
    if (!query) {
      peopleResults.classList.remove('is-loading');
      peopleResults.innerHTML = `<p>${tr('Введите имя — Такт покажет зарегистрированных пользователей.', 'Enter a name to find registered Takt users.')}</p>`; return;
    }
    peopleResults.classList.add('is-loading');
    try {
      const data = await requestJson(`/api/users?q=${encodeURIComponent(query)}`);
      if (requestToken !== peopleRequestToken) return;
      peopleResults.replaceChildren();
      if (!data.users.length) { peopleResults.append(make('p', '', tr('Никого не нашли. Проверьте логин.', 'No one was found. Check the username.'))); return; }
      data.users.forEach((user) => {
        const button = make('button', 'person-result');
        button.type = 'button'; button.dataset.personUsername = user.username;
        button.append(makeAvatar('avatar avatar-blue', user.avatar, user.display_name));
        const copy = make('span'); copy.append(make('strong', '', user.display_name), make('small', '', `@${user.username}`));
        button.append(copy); peopleResults.append(button);
      });
      animateCollection(peopleResults);
    } catch (error) {
      if (requestToken === peopleRequestToken) showToast(error.message);
    } finally {
      if (requestToken === peopleRequestToken) peopleResults.classList.remove('is-loading');
    }
  };

  const addPerson = (username) => {
    const current = peopleInput.value.split(',').slice(0, -1).map((value) => value.trim()).filter(Boolean);
    const kind = newChatForm.elements.kind.value;
    const values = kind === 'direct' ? [`@${username}`] : [...new Set([...current, `@${username}`])];
    peopleInput.value = `${values.join(', ')}${kind === 'group' ? ', ' : ''}`;
    peopleResults.innerHTML = `<p>${tr('Участник добавлен. Можно создать чат.', 'Member added. You can create the chat.')}</p>`;
    peopleInput.focus();
  };

  peopleInput.addEventListener('input', () => {
    window.clearTimeout(peopleTimer);
    peopleTimer = window.setTimeout(() => void renderPeople(), 180);
  });

  return { addPerson };
};
})();
