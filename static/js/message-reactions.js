(() => {
'use strict';

window.TaktMessageReactions = ({ app, messageArea, messagesById, make, tr, setAvatar, motionPreference, releaseObservedMedia }) => {
  const messageReactions = (message, existing = null) => {
    if (!message.reactions?.length) return null;
    const reactions = existing || make('div', 'message-reactions');
    const previous = new Map([...reactions.children].map(button => [button.dataset.messageReaction, button]));
    const desired = [];
    const removed = new Set(previous.values());
    message.reactions.forEach((reaction) => {
      const old = previous.get(reaction.emoji);
      const signature = JSON.stringify(reaction);
      removed.delete(old);
      if (old?.dataset.reactionSignature === signature) { desired.push(old); return; }
      const button = old || make('button', 'message-reaction');
      const retainedFaces = new Map([...button.querySelectorAll('.reaction-face')].map(face => [face.dataset.avatarExpectedUserId, face]));
      button.classList.toggle('is-mine', Boolean(reaction.mine));
      button.classList.toggle('is-single', Number(reaction.count) === 1);
      button.replaceChildren(make('span', 'reaction-emoji', reaction.emoji));
      button.title = '';
      button.dataset.reactionSignature = signature;
      button.setAttribute('aria-pressed', String(Boolean(reaction.mine)));
      button.setAttribute('aria-label', `${reaction.emoji} · ${reaction.count}`);
      button.type = 'button'; button.dataset.messageReaction = reaction.emoji; button.dataset.messageId = message.id;
      const users = reaction.users || [];
      if (users.length) {
        const faces = make('span', 'reaction-faces');
        users.slice(0, 3).forEach(user => {
          const face = setAvatar(retainedFaces.get(String(user.id)) || make('span', 'reaction-face'), user.avatar || user.display_name, user.display_name, user.id);
          face.setAttribute('aria-hidden', 'true'); faces.append(face);
        });
        button.append(faces);
        button.title = users.slice(0, 8).map(user => user.display_name).join(', ');
      }
      if (!users.length || reaction.count > 3) button.append(make('span', 'reaction-count', String(reaction.count)));
      desired.push(button);
    });
    for (const button of removed) { animateReactionRemoval(button); button.remove(); }
    desired.forEach((button, index) => {
      if (reactions.children[index] !== button) reactions.insertBefore(button, reactions.children[index] || null);
    });
    return reactions;
  };

  const animateReactionRemoval = button => {
    if (motionPreference.matches || !button?.isConnected) return;
    const rect = button.getBoundingClientRect();
    if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) return;
    const ghost = button.cloneNode(true);
    // The exiting copy leaves the incoming/outgoing row. Preserve both
    // the circle's colour and its offset within the touch target.
    if (button.classList.contains('is-single')) {
      const style = getComputedStyle(button);
      for (const token of ['--reaction-fill', '--badge-inset']) {
        const value = style.getPropertyValue(token);
        if (value) ghost.style.setProperty(token, value);
      }
    }
    ghost.removeAttribute('data-message-reaction'); ghost.removeAttribute('data-message-id');
    ghost.setAttribute('aria-hidden', 'true'); ghost.tabIndex = -1;
    Object.assign(ghost.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0', pointerEvents: 'none', zIndex: '20', animation: 'none' });
    app.append(ghost);
    const animation = ghost.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.88)' }], { duration: 140, easing: 'ease-out' });
    if (animation.finished) animation.finished.catch(() => {}).finally(() => ghost.remove());
    else animation.onfinish = animation.oncancel = () => ghost.remove();
  };
  let reactionPress = null;
  let suppressReactionClickUntil = 0;
  const showReactionPeople = (button) => {
    const message = messagesById.get(String(button.dataset.messageId));
    const reaction = message?.reactions?.find(item => item.emoji === button.dataset.messageReaction);
    if (!reaction) return;
    const dialog = make('dialog', 'reaction-people-dialog');
    dialog.setAttribute('aria-label', tr('Реакции', 'Reactions'));
    const header = make('div', 'reaction-people-header');
    header.append(make('strong', '', `${reaction.emoji} · ${reaction.count}`));
    const close = make('button', '', '×'); close.type = 'button';
    close.setAttribute('aria-label', tr('Закрыть', 'Close'));
    close.addEventListener('click', () => dialog.close()); header.append(close); dialog.append(header);
    const list = make('div', 'reaction-people-list'); dialog.append(list);
    const users = reaction.users || []; let shown = 0;
    const more = make('button', 'reaction-people-more', tr('Показать ещё', 'Show more')); more.type = 'button';
    const appendPeople = () => {
      users.slice(shown, shown + 50).forEach(user => {
        const row = make('div', 'reaction-person');
        row.append(setAvatar(make('span', 'reaction-person-avatar'), user.avatar || user.display_name, user.display_name, user.id), make('span', '', user.display_name));
        list.append(row);
      });
      shown += 50; more.hidden = shown >= users.length;
    };
    more.addEventListener('click', appendPeople); dialog.append(more); appendPeople();
    if (!users.length) list.append(make('p', '', tr('Список участников пока недоступен', 'Participants are not available yet')));
    dialog.addEventListener('close', () => { releaseObservedMedia(dialog); dialog.remove(); }, { once: true });
    app.append(dialog); dialog.showModal();
  };
  messageArea.addEventListener('pointerdown', event => {
    const button = event.target.closest('.message-reaction');
    if (!button || event.pointerType === 'mouse') return;
    const press = { x: event.clientX, y: event.clientY, timer: 0 };
    reactionPress = press;
    press.timer = window.setTimeout(() => {
      reactionPress = null; suppressReactionClickUntil = Date.now() + 900;
      showReactionPeople(button);
    }, 500);
  });
  const cancelReactionPress = () => { if (reactionPress) window.clearTimeout(reactionPress.timer); reactionPress = null; };
  messageArea.addEventListener('pointermove', event => {
    if (reactionPress && Math.hypot(event.clientX - reactionPress.x, event.clientY - reactionPress.y) > 10) cancelReactionPress();
  });
  for (const name of ['pointerup', 'pointercancel', 'scroll']) messageArea.addEventListener(name, cancelReactionPress);
  messageArea.addEventListener('click', event => {
    if (Date.now() < suppressReactionClickUntil && event.target.closest('.message-reaction')) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  messageArea.addEventListener('contextmenu', event => {
    const button = event.target.closest('.message-reaction');
    if (!button) return;
    event.preventDefault(); event.stopPropagation(); cancelReactionPress();
    if (Date.now() >= suppressReactionClickUntil) showReactionPeople(button);
  });

  return { messageReactions, animateReactionRemoval };
};
})();
