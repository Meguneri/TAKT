(() => {
'use strict';

window.TaktAppDialogs = ({
  app, confirmDialog, confirmTitle, confirmMessage, confirmCancel, confirmAccept,
}) => {
  const dialogStack = [];
  const openAppDialog = (dialog) => {
    if (dialog.open) return;
    window.TaktSettingsNav?.attach?.(dialog,app.querySelector('[data-settings-dialog][open]'));
    dialog.showModal();
    const oldIndex = dialogStack.indexOf(dialog);
    if (oldIndex >= 0) dialogStack.splice(oldIndex, 1);
    dialogStack.push(dialog);
    globalThis.requestAnimationFrame?.(() => {
      if (topAppDialog() !== dialog) return;
      if (document.activeElement !== dialog && dialog.contains(document.activeElement)) return;
      dialog.querySelector('[autofocus], .dialog-header button, input:not([type="hidden"]), select, textarea, button')?.focus({ preventScroll: true });
    });
  };
  const topAppDialog = () => {
    while (dialogStack.length && !dialogStack.at(-1).open) dialogStack.pop();
    return dialogStack.at(-1) || null;
  };
  app.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      const index = dialogStack.indexOf(dialog);
      if (index >= 0) dialogStack.splice(index, 1);
    });
  });

  let appConfirmationResolve = null;
  const settleAppConfirmation = (accepted, closeDialog = true) => {
    const resolve = appConfirmationResolve;
    appConfirmationResolve = null;
    if (closeDialog && confirmDialog.open) confirmDialog.close();
    resolve?.(accepted);
  };
  const requestAppConfirmation = ({ title, message, acceptLabel, cancelLabel, tone = 'primary' }) => new Promise((resolve) => {
    if (appConfirmationResolve) settleAppConfirmation(false, false);
    confirmTitle.textContent = title;
    confirmMessage.textContent = message;
    confirmAccept.textContent = acceptLabel;
    confirmCancel.textContent = cancelLabel;
    confirmAccept.classList.toggle('is-danger', tone === 'danger');
    appConfirmationResolve = resolve;
    openAppDialog(confirmDialog);
  });
  confirmCancel.addEventListener('click', () => settleAppConfirmation(false));
  confirmAccept.addEventListener('click', () => settleAppConfirmation(true));
  confirmDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    settleAppConfirmation(false);
  });
  confirmDialog.addEventListener('close', () => {
    if (!confirmDialog.open) settleAppConfirmation(false, false);
  });

  const bindBackdropDismissal = () => {
    const backdropDismissibleDialogs = app.querySelectorAll('dialog:not([data-auth-dialog]):not([data-call-dialog]):not([data-media-viewer])');
    backdropDismissibleDialogs.forEach((dialog) => {
      let backdropPointer = null;
      dialog.addEventListener('pointerdown', (event) => {
        backdropPointer = event.target === dialog && event.isPrimary && event.button === 0 ? event.pointerId : null;
      });
      dialog.addEventListener('pointerup', (event) => {
        if (event.target !== dialog || event.pointerId !== backdropPointer) backdropPointer = null;
      });
      dialog.addEventListener('pointercancel', () => { backdropPointer = null; });
      dialog.addEventListener('close', () => { backdropPointer = null; });
      dialog.addEventListener('click', (event) => {
        const shouldClose = backdropPointer !== null && event.target === dialog && dialog.open;
        backdropPointer = null;
        if (shouldClose) dialog.close();
      });
    });
  };

  return { openAppDialog, topAppDialog, requestAppConfirmation, bindBackdropDismissal };
};
})();
