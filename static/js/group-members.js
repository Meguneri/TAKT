(() => {
'use strict';

window.TaktGroupMembers = ({
  app, groupDialog, memberList, memberAddForm, groupModeration, getChatId, getSessionGeneration, getNavigationEpoch,
  getUserId, clearActiveChat, closeFloatingMenus, openAppDialog, loadGroupModeration, resetGroupModeration, make, makeAvatar, tr, showToast,
  requestJson, requestAppConfirmation, loadState, bootAuthenticated,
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

  const policyPanel = app.querySelector('[data-group-policy]');
  const waiting = app.querySelector('[data-join-requests]');
  const roleLabel = (role, isOwner) => isOwner ? tr('владелец', 'owner')
    : role === 'admin' ? tr('администратор', 'admin')
    : role === 'restricted' ? tr('только чтение', 'read only') : tr('участник', 'member');

  const renderPolicy = (policy, isOwner) => {
    if (!policyPanel) return;
    policyPanel.hidden = !isOwner;
    if (!isOwner) {
      policyPanel.replaceChildren();
      policyPanel.open = false;
      return;
    }
    const summary = make('summary');
    const join = policy.approval_required ? tr('По заявке', 'Approval required') : tr('По ссылке', 'By link');
    const history = policy.history === 'full' ? tr('вся история', 'all messages') : tr('с момента вступления', 'new messages');
    summary.append(make('strong', '', tr('Вступление и история', 'Joining and history')), make('small', '', join + ' · ' + history));
    const option = (property, label, hint, checked) => {
      const row = make('label', 'policy-option');
      const text = make('span');
      text.append(make('strong', '', label), make('small', '', hint));
      const input = make('input');
      input.type = 'checkbox';
      input.checked = checked;
      input.dataset[property] = '';
      input.addEventListener('change', async () => {
        const scope = owner;
        if (!isCurrent(scope)) return;
        const body = property === 'groupHistory'
          ? { history: input.checked ? 'full' : 'from_join' } : { approval_required: input.checked };
        for (const control of policyPanel.querySelectorAll('input')) control.disabled = true;
        const revision = ++scope.revision;
        try {
          const payload = await requestJson('/api/chats/' + scope.chatId + '/group-policy', {method: 'PATCH', body: JSON.stringify(body)});
          if (isCurrent(scope) && revision === scope.revision) renderMembers(payload);
        } catch (error) {
          if (!isCurrent(scope) || revision !== scope.revision) return;
          input.checked = checked;
          for (const control of policyPanel.querySelectorAll('input')) control.disabled = false;
          showToast(error.message);
        }
      });
      row.append(text, input);
      return row;
    };
    policyPanel.replaceChildren(summary,
      option('groupApproval', tr('Одобрять заявки', 'Require approval'),
        tr('Вход по ссылке подтверждает администратор.', 'An admin approves members who follow an invite link.'), policy.approval_required),
      option('groupHistory', tr('Показывать старые сообщения', 'Show earlier messages'),
        tr('Только для тех, кто вступит или вернётся в группу.', 'Applies to new and returning members only.'), policy.history === 'full'));
  };

  const memberButton = (member, action, label, role) => {
    const button = make('button', action === 'remove' ? 'danger-action' : '', label);
    button.type = 'button';
    button.dataset.memberAction = action;
    button.dataset.memberId = member.id;
    if (role) button.dataset.memberRole = role;
    return button;
  };

  const renderMembers = (payload) => {
    title.textContent = payload.chat.title;
    const canManage = payload.current_role === 'admin';
    const policy = payload.group_policy;
    const isOwner = canManage && Number(policy?.owner_id) === Number(getUserId());
    owner.payload = payload;
    memberAddForm.hidden = !canManage;
    inviteButton.hidden = !canManage;
    groupModeration.hidden = !canManage;
    if (!canManage) {
      resetGroupModeration?.();
      errorBox.hidden = true;
      memberAddForm.reset();
    }
    if (waiting && (!canManage || !policy)) {
      waiting.hidden = true;
      waiting.replaceChildren();
    }
    renderPolicy(policy, isOwner);
    const rows = payload.members.map((member) => {
      const row = make('div', 'member-row');
      const description = make('div');
      const ownsGroup = Number(member.id) === Number(policy?.owner_id);
      const role = roleLabel(member.role, ownsGroup);
      description.append(make('strong', '', member.display_name), make('small', '', '@' + member.username + ' · ' + role));
      row.append(makeAvatar('avatar avatar-blue', member.avatar, member.display_name, member.id), description);
      if (!canManage || member.id === getUserId() || ownsGroup) return row;
      const promote = member.role === 'member';
      const roleButton = memberButton(member, 'role', promote ? tr('Сделать администратором', 'Make admin')
        : member.role === 'restricted' ? tr('Разрешить писать', 'Allow posting') : tr('Сделать участником', 'Make member'),
      promote ? 'admin' : 'member');
      const remove = memberButton(member, 'remove', tr('Исключить', 'Remove'));
      if (!policy) {
        // Older servers accept just admin/member and do not expose ownership.
        row.append(roleButton, remove);
        return row;
      }
      const options = memberButton(member, 'options', tr('Права', 'Manage'));
      options.setAttribute('aria-label', tr('Права участника ', 'Manage ') + member.display_name);
      options.setAttribute('aria-expanded', 'false');
      const actions = make('div', 'member-controls');
      actions.id = 'member-controls-' + member.id;
      actions.hidden = true;
      options.setAttribute('aria-controls', actions.id);
      actions.append(roleButton);
      if (member.role === 'member') actions.append(memberButton(member, 'role', tr('Только чтение', 'Read only'), 'restricted'));
      if (isOwner && member.role !== 'restricted') actions.append(memberButton(member, 'transfer', tr('Передать группу', 'Transfer ownership')));
      actions.append(remove);
      row.append(options, actions);
      return row;
    });
    memberList.replaceChildren(...rows);
  };

  const syncGroupPolicy = async (chatId, action) => {
    if (opening?.chatId === Number(chatId) && action === 'access-revoked') opening = null;
    if (!owner || owner.chatId !== Number(chatId)) return;
    if (action === 'access-revoked') {
      if (groupDialog.open) groupDialog.close();
      return;
    }
    if (action === 'resync' && groupDialog.open && owner.chatId === Number(getChatId())
        && owner.generation === getSessionGeneration() && owner.epoch !== getNavigationEpoch()) {
      // History recovery advances the navigation epoch without switching
      // chats. Supersede all old callbacks, including moderation responses.
      owner = { ...owner, epoch: getNavigationEpoch() };
      addButton.disabled = false;
      resetGroupModeration?.();
    }
    const scope = owner;
    if (!isCurrent(scope)) return;
    if (action === 'group-requests') return loadGroupModeration();
    const revision = ++scope.revision;
    try {
      const payload = await requestJson('/api/chats/' + scope.chatId + '/members');
      if (!isCurrent(scope) || revision !== scope.revision) return;
      renderMembers(payload);
      if (payload.current_role === 'admin') await loadGroupModeration();
    } catch (error) {
      if (!isCurrent(scope) || revision !== scope.revision) return;
      if (error.status === 403 || error.status === 404) groupDialog.close();
      else showToast(error.message);
    }
  };

  const openGroup = async () => {
    const scope = { revision: 0, chatId: Number(getChatId()), generation: getSessionGeneration(), epoch: getNavigationEpoch() };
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
    if (!isCurrent(scope) || button.disabled || scope.payload.current_role !== 'admin') return;
    const action = button.dataset.memberAction;
    if (action === 'options') {
      const controls = button.nextElementSibling;
      const opening = controls.hidden;
      for (const other of memberList.querySelectorAll('[data-member-action="options"]')) {
        other.setAttribute('aria-expanded', 'false');
        other.nextElementSibling.hidden = true;
      }
      controls.hidden = !opening;
      button.setAttribute('aria-expanded', String(opening));
      if (opening) controls.scrollIntoView({block: 'nearest'});
      return;
    }
    const deciding = action === 'approve' || action === 'decline';
    const memberId = Number(button.dataset.memberId);
    const id = Number(button.dataset.requestId);
    const member = scope.payload.members.find(item => Number(item.id) === memberId);
    if (deciding ? !id : !member) return;
    const transfer = action === 'transfer';
    if (!deciding && !transfer && action !== 'role' && action !== 'remove') return;
    const role = button.dataset.memberRole;
    const controls = deciding ? button.parentElement.querySelectorAll('button') : [button];
    for (const control of controls) control.disabled = true;
    try {
      if (transfer || (action === 'remove' && scope.payload.group_policy)) {
        const accepted = await requestAppConfirmation({
          title: transfer ? tr('Передать группу?', 'Transfer ownership?') : tr('Исключить участника?', 'Remove member?'),
          message: transfer
            ? tr('@' + member.username + ' станет владельцем. Вы останетесь администратором.',
                 '@' + member.username + ' will become the owner. You will remain an admin.')
            : tr('@' + member.username + ' потеряет доступ к группе. Вернуть участника сможет только администратор.',
                 '@' + member.username + ' will lose access. Only an admin can add them back.'),
          acceptLabel: transfer ? tr('Передать', 'Transfer') : tr('Исключить', 'Remove'),
          cancelLabel: tr('Отмена', 'Cancel'), tone: 'danger',
        });
        if (!accepted || !isCurrent(scope) || !memberList.contains(button)) return;
      }
      const revision = ++scope.revision;
      const base = '/api/chats/' + scope.chatId;
      const path = deciding ? '/requests/' + id : transfer ? '/transfer' : '/members/' + memberId;
      const method = transfer ? 'POST' : action === 'remove' ? 'DELETE' : 'PATCH';
      const body = deciding ? {action} : transfer ? {user_id:memberId} : method === 'PATCH' ? {role} : undefined;
      const payload = await requestJson(base + path, {method, body:JSON.stringify(body)});
      if (!isCurrent(scope) || scope.revision !== revision) return;
      if (deciding || method === 'DELETE') await syncGroupPolicy(scope.chatId, 'group-members');
      else renderMembers(payload);
      if (isCurrent(scope)) await loadState(false);
    } catch (error) {
      if (!isCurrent(scope)) return;
      showToast(error.message);
      if ([403, 404, 409].includes(error.status)) await syncGroupPolicy(scope.chatId, 'group-members');
    } finally {
      for (const control of controls) control.disabled = false;
    }
  };

  const addMember = async (event) => {
    event.preventDefault();
    const scope = owner;
    if (!isCurrent(scope) || addButton.disabled) return;
    if (scope.payload.current_role !== 'admin') return;
    const revision = ++scope.revision;
    addButton.disabled = true;
    errorBox.hidden = true;
    try {
      const payload = await requestJson(`/api/chats/${scope.chatId}/members`, {
        method: 'POST', body: JSON.stringify({ username: memberAddForm.elements.username.value }),
      });
      if (!isCurrent(scope)) return;
      memberAddForm.reset();
      if (scope.revision === revision) renderMembers(payload);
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
    if (!isCurrent(scope) || button.disabled || scope.payload.current_role !== 'admin') return;
    button.disabled = true;
    try {
      const data = await requestJson(`/api/chats/${scope.chatId}/invites`, { method: 'POST' });
      if (!isCurrent(scope)) return;
      void loadGroupModeration();
      try { await navigator.clipboard.writeText(`${location.origin}${data.url}`); }
      catch {
        if (isCurrent(scope)) showToast(tr('Ссылка создана. Скопируйте её в разделе приглашений.',
          'Link created. Copy it in the invites section.'));
        return;
      }
      if (!isCurrent(scope)) return;
      showToast(tr('Приглашение скопировано', 'Invite link copied'));
    } catch (error) {
      if (isCurrent(scope)) showToast(error.message);
    } finally {
      button.disabled = false;
    }
  };

  const leaveGroup = async (button) => {
    const scope = owner;
    const userId = getUserId();
    if (!isCurrent(scope) || !userId || button.disabled) return;
    button.disabled = true;
    try {
      const owns = scope.payload.group_policy?.owner_id === userId;
      const accepted = await requestAppConfirmation({
        title: tr('Выйти из этой группы?', 'Leave this group?'),
        message: owns && scope.payload.members.length > 1
          ? tr('Сначала можно передать группу в разделе «Права». Иначе владельцем станет другой администратор.',
               'You can transfer ownership under Manage first. Otherwise another admin will take over.')
          : tr('Чтобы вернуться, понадобится приглашение.', 'You will need an invitation to rejoin.'),
        acceptLabel: tr('Выйти', 'Leave'), cancelLabel: tr('Отмена', 'Cancel'), tone: 'danger',
      });
      if (!accepted || !isCurrent(scope)) return;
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
    groupDialog.addEventListener('close', () => {
      if (groupDialog.open) return;
      owner = null;
      resetGroupModeration?.();
      memberList.replaceChildren();
      memberAddForm.reset();
      renderPolicy(null, false);
      if (waiting) { waiting.replaceChildren(); waiting.hidden = true; }
    });
  };

  const getOpenGroupContext = () => isCurrent(owner) ? owner : null;

  return { openGroup, updateMember, createInvite, leaveGroup, bindGroupMembers, getOpenGroupContext, syncGroupPolicy };
};
})();
