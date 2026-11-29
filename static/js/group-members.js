(() => {
'use strict';

window.TaktGroupMembers = ({
  app, groupDialog, memberList, memberAddForm, groupModeration, getChatId, getSessionGeneration, getNavigationEpoch,
  getUserId, clearActiveChat, closeFloatingMenus, openAppDialog, loadGroupModeration, make, makeAvatar, tr, showToast,
  requestJson, loadState, bootAuthenticated,
}) => {
  const title = app.querySelector('#group-title');
  const inviteButton = app.querySelector('[data-action="create-invite"]');
  const errorBox = app.querySelector('[data-group-error]');
  const addButton = memberAddForm.querySelector('[type="submit"]');
  let opening = null;
  let owner = null;
  const belongsToCurrentChat = (scope) => scope?.chatId === Number(getChatId())
    && scope.generation === getSessionGeneration() && scope.epoch === getNavigationEpoch();
  const isCurrent = (scope) => groupDialog.open && owner === scope && belongsToCurrentChat(scope);

  const renderMembers = (payload) => {
    title.textContent = payload.chat.title;
    const canManage = payload.current_role === 'admin';
    memberAddForm.hidden = !canManage;
    inviteButton.hidden = !canManage;
    groupModeration.hidden = !canManage;
    const rows = payload.members.map((member) => {
      const row = make('div', 'member-row');
      const description = make('div');
      const role = member.role === 'admin' ? tr('администратор', 'admin') : tr('участник', 'member');
      description.append(make('strong', '', member.display_name), make('small', '', `@${member.username} · ${role}`));
      row.append(makeAvatar('avatar avatar-blue', member.avatar, member.display_name), description);
      if (canManage && member.id !== getUserId()) {
        const roleButton = make('button', '', member.role === 'admin' ? tr('Сделать участником', 'Make member') : tr('Сделать администратором', 'Make admin'));
        roleButton.type = 'button';
        roleButton.dataset.memberAction = 'role';
        roleButton.dataset.memberId = member.id;
        roleButton.dataset.memberRole = member.role === 'admin' ? 'member' : 'admin';
        const remove = make('button', 'danger-action', tr('Убрать', 'Remove'));
        remove.type = 'button';
        remove.dataset.memberAction = 'remove';
        remove.dataset.memberId = member.id;
        row.append(roleButton, remove);
      }
      return row;
    });
    memberList.replaceChildren(...rows);
  };

  const openGroup = async () => {
    const scope = { chatId: Number(getChatId()), generation: getSessionGeneration(), epoch: getNavigationEpoch() };
    if (!scope.chatId || belongsToCurrentChat(opening)) return;
    opening = scope;
    closeFloatingMenus();
    errorBox.hidden = true;
    try {
      const payload = await requestJson(`/api/chats/${scope.chatId}/members`);
      if (opening !== scope || !belongsToCurrentChat(scope)) return;
      owner = scope;
      addButton.disabled = false;
      renderMembers(payload);
      openAppDialog(groupDialog);
      if (payload.current_role === 'admin') void loadGroupModeration();
    } catch (error) {
      if (opening === scope && belongsToCurrentChat(scope)) showToast(error.message);
    } finally {
      if (opening === scope) opening = null;
    }
  };

  const updateMember = async (button) => {
    const scope = owner;
    if (!isCurrent(scope) || button.disabled) return;
    const memberId = Number(button.dataset.memberId);
    if (!memberId) return;
    const method = button.dataset.memberAction === 'role' ? 'PATCH' : 'DELETE';
    const body = method === 'PATCH' ? JSON.stringify({ role: button.dataset.memberRole }) : undefined;
    button.disabled = true;
    try {
      let payload = await requestJson(`/api/chats/${scope.chatId}/members/${memberId}`, { method, body });
      if (!isCurrent(scope)) return;
      if (method === 'DELETE') payload = await requestJson(`/api/chats/${scope.chatId}/members`);
      if (isCurrent(scope)) renderMembers(payload);
    } catch (error) {
      if (isCurrent(scope)) showToast(error.message);
    } finally {
      button.disabled = false;
    }
  };

  const addMember = async (event) => {
    event.preventDefault();
    const scope = owner;
    if (!isCurrent(scope) || addButton.disabled) return;
    addButton.disabled = true;
    errorBox.hidden = true;
    try {
      const payload = await requestJson(`/api/chats/${scope.chatId}/members`, {
        method: 'POST', body: JSON.stringify({ username: memberAddForm.elements.username.value }),
      });
      if (!isCurrent(scope)) return;
      memberAddForm.reset();
      renderMembers(payload);
      await loadState(false);
      if (isCurrent(scope)) showToast(tr('Участник добавлен', 'Member added'));
    } catch (error) {
      if (isCurrent(scope)) { errorBox.textContent = error.message; errorBox.hidden = false; }
    } finally {
      if (owner === scope) addButton.disabled = false;
    }
  };

  const createInvite = async (button) => {
    const scope = owner;
    if (!isCurrent(scope) || button.disabled) return;
    button.disabled = true;
    try {
      const data = await requestJson(`/api/chats/${scope.chatId}/invites`, { method: 'POST' });
      if (!isCurrent(scope)) return;
      await navigator.clipboard.writeText(`${location.origin}${data.url}`);
      if (!isCurrent(scope)) return;
      showToast(tr('Приглашение скопировано', 'Invite link copied'));
      void loadGroupModeration();
    } catch (error) {
      if (isCurrent(scope)) showToast(error.message);
    } finally {
      button.disabled = false;
    }
  };

  const leaveGroup = async (button) => {
    const scope = owner;
    const userId = getUserId();
    if (!isCurrent(scope) || !userId || button.disabled
        || !window.confirm(tr('Выйти из этой группы?', 'Leave this group?'))) return;
    button.disabled = true;
    try {
      await requestJson(`/api/chats/${scope.chatId}/members/${userId}`, { method: 'DELETE' });
      if (scope.generation !== getSessionGeneration()) return;
      if (isCurrent(scope)) groupDialog.close();
      if (belongsToCurrentChat(scope)) {
        clearActiveChat();
        await bootAuthenticated();
      } else {
        await loadState(false);
      }
      if (scope.generation === getSessionGeneration()) showToast(tr('Вы вышли из группы', 'You left the group'));
    } catch (error) {
      if (scope.generation === getSessionGeneration()) showToast(error.message);
    } finally {
      button.disabled = false;
    }
  };

  const bindGroupMembers = () => {
    memberAddForm.addEventListener('submit', addMember);
    groupDialog.addEventListener('close', () => { if (!groupDialog.open) owner = null; });
  };

  const getOpenGroupContext = () => isCurrent(owner) ? owner : null;

  return { openGroup, updateMember, createInvite, leaveGroup, bindGroupMembers, getOpenGroupContext };
};
})();
