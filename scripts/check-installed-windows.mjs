// Run against an already launched, authenticated Windows build with WebView2's
// loopback debugging port enabled. Never print session credentials or chat data.
import assert from 'node:assert/strict';
const port = Number(process.env.TAKT_TEST_CDP_PORT || 9237);
const exerciseConversation = process.env.TAKT_CHECK_OPEN_CHAT === '1';
assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find(target => target.type === 'page' && /^https?:\/\/tauri\.localhost\//.test(target.url));
assert.ok(page, 'Installed app page unavailable');
const socket = new WebSocket(page.webSocketDebuggerUrl);
const timeout = setTimeout(() => { console.error('Installed app check timed out'); process.exit(1); }, 30000);
try {
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, {once: true});
    socket.addEventListener('error', reject, {once: true});
  });
  const response = new Promise(resolve => socket.addEventListener('message', event => {
    const message = JSON.parse(event.data); if (message.id === 1) resolve(message);
  }));
  socket.send(JSON.stringify({id: 1, method: 'Runtime.evaluate', params: {
    awaitPromise: true, returnByValue: true,
    expression: `(${async function (checkOpenChat) {
      const headers = {'X-Takt-Device-Id': localStorage.getItem('takt.device.id') || '', 'X-Takt-Device-Label': 'Takt / Windows'};
      const session = await (await fetch('/api/session', {headers})).json();
      if (!session.authenticated) return {authenticated: false};
      const state = await fetch('/api/state', {headers});
      const avatarDeadline = Date.now() + 15000;
      let protectedAvatars = [];
      do {
        protectedAvatars = [...document.querySelectorAll('[data-avatar-value*="/api/users/"]')];
        if (protectedAvatars.length && protectedAvatars.every(node => {
          const image = node.querySelector('img');
          return image?.complete && image.naturalWidth > 0;
        })) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < avatarDeadline);
      const avatarsLoaded = protectedAvatars.length > 0 && protectedAvatars.every(node => {
        const image = node.querySelector('img');
        return image?.complete && image.naturalWidth > 0;
      });
      let conversationOpened = null;
      if (checkOpenChat) {
        const toast = document.querySelector('[data-toast]');
        toast?.classList.remove('is-visible');
        if (toast) toast.textContent = '';
        const card = document.querySelector('.view-card[data-chat-id]:not(.is-active)')
          || document.querySelector('.view-card[data-chat-id]');
        card?.click();
        const openDeadline = Date.now() + 15000;
        while (Date.now() < openDeadline && document.querySelector('.message-area')?.getAttribute('aria-busy') === 'true') {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        conversationOpened = Boolean(card)
          && document.querySelector('.message-area')?.getAttribute('aria-busy') !== 'true'
          && !toast?.classList.contains('is-visible');
      }
      // app.py rejects this unknown metric before any database write. A distinct
      // validation response also proves that the JSON body survived native IPC.
      const response = await fetch('/api/metrics', {method: 'POST',
        headers: {...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf_token || ''},
        body: JSON.stringify({samples: [{metric: '__restart_probe__'}]}),
      });
      const error = await response.json();
      return {authenticated: true, version: document.querySelector('#messenger-app')?.dataset.release,
        readStatus: state.status, writeStatus: response.status,
        bodyPreserved: error.error === 'Неизвестная техническая метрика',
        protectedAvatars: protectedAvatars.length, avatarsLoaded, conversationOpened};
    }})(${JSON.stringify(exerciseConversation)})`,
  }}));
  const result = await response;
  assert.ok(!result.error && !result.result?.exceptionDetails, 'App evaluation failed');
  const value = result.result.result.value;
  assert.equal(value.authenticated, true, 'Session not restored');
  assert.equal(value.readStatus, 200, 'Authenticated read failed');
  assert.equal(value.writeStatus, 400, 'Expected safe validation rejection after auth/CSRF');
  assert.equal(value.bodyPreserved, true, 'Mutation JSON lost before server validation');
  assert.ok(value.protectedAvatars > 0, 'No protected profile avatar was rendered');
  assert.equal(value.avatarsLoaded, true, 'Protected profile avatar did not decode');
  if (exerciseConversation) assert.equal(value.conversationOpened, true, 'Conversation failed to open cleanly');
  console.log(JSON.stringify(value));
} finally { clearTimeout(timeout); socket.close(); }
