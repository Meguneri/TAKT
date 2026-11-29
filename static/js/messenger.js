(() => {
  'use strict';
  const app = document.querySelector('#messenger-app');
  if (!app) return;

  const runtime = {};
  runtime.context = window.TaktMessengerContext(app, runtime);
  runtime.shell = window.TaktMessengerShell(runtime);
  runtime.data = window.TaktMessengerData(runtime);
  runtime.conversations = window.TaktMessengerConversations(runtime);
  runtime.dialogs = window.TaktMessengerDialogs(runtime);
  runtime.account = window.TaktMessengerAccount(runtime);
  runtime.bindings = window.TaktMessengerBindings(runtime);
  runtime.bindings.start();
})();
