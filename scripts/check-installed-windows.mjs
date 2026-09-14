// Run against an already launched, authenticated Windows build with WebView2's
// loopback debugging port enabled. Never print session credentials or chat data.
import assert from 'node:assert/strict';
const port = Number(process.env.TAKT_TEST_CDP_PORT || 9237);
const exerciseConversation = process.env.TAKT_CHECK_OPEN_CHAT === '1';
const updateFrom = String(process.env.TAKT_EXPECT_UPDATE_FROM || '').trim();
const expectedUpdate = String(process.env.TAKT_EXPECT_UPDATE_VERSION || '').trim();
assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535);
assert.equal(Boolean(updateFrom), Boolean(expectedUpdate), 'Both expected update versions must be set together');
for (const version of [updateFrom, expectedUpdate].filter(Boolean)) {
  assert.match(version, /^\d{1,3}\.\d{1,3}\.\d{1,3}$/, 'Invalid expected update version');
}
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
    expression: `(${async function ({checkOpenChat, updateFrom, expectedUpdate}) {
      const appReadyDeadline = Date.now() + 15000;
      while (Date.now() < appReadyDeadline && !document.querySelector('#messenger-app')) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!document.querySelector('#messenger-app')) return {appReady: false, authenticated: false};
      const headers = {'X-Takt-Device-Id': localStorage.getItem('takt.device.id') || '', 'X-Takt-Device-Label': 'Takt / Windows'};
      let session = null;
      do {
        try { session = await (await fetch('/api/session', {headers})).json(); } catch {}
        if (session?.authenticated) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < appReadyDeadline);
      if (!session?.authenticated) return {appReady: true, authenticated: false};
      const state = await fetch('/api/state', {headers});
      const stateData = await state.clone().json();
      const peerChats = stateData.chats.filter(chat => chat.kind === 'direct' && Number(chat.peer_user_id) > 0
        && /\/api\/users\/\d+\/avatar(?:\?|$)/.test(String(chat.avatar || '')));
      const avatarDeadline = Date.now() + 15000;
      do {
        const visibleNodes = peerChats.map(chat => document.querySelector(`.view-card[data-chat-id="${Number(chat.id)}"] > .avatar`))
          .filter(node => node?.getClientRects().length);
        const settled = visibleNodes.length > 0
          && visibleNodes.every(node => node.dataset.avatarState && node.dataset.avatarState !== 'loading');
        if (settled) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < avatarDeadline);
      const inspectAvatar = async (node, expectedUserId) => {
        if (!node) return null;
        const image = node.querySelector('img');
        let decoded = false, status = 0, imageMime = false, hasBytes = false;
        try { await image?.decode(); decoded = Boolean(image); } catch {}
        try {
          const response = await fetch(node.dataset.avatarValue || '', {cache: 'no-store', credentials: 'include'});
          const blob = await response.blob();
          status = response.status; imageMime = String(response.headers.get('content-type') || '').toLowerCase().startsWith('image/'); hasBytes = blob.size > 0;
        } catch {}
        const rect = image?.getBoundingClientRect(), style = image ? getComputedStyle(image) : null;
        return {ownerMatches: node.dataset.avatarExpectedUserId === String(expectedUserId)
            && node.dataset.avatarUserId === String(expectedUserId), state: node.dataset.avatarState || '', status,
          imageMime, hasBytes, decoded, visible: Boolean(rect && style && rect.width > 0 && rect.height > 0
            && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0)};
      };
      const waitForAvatar = async (selector, expectedUserId, timeout = 15000) => {
        const deadline = Date.now() + timeout;
        let node = null;
        do {
          node = document.querySelector(selector);
          if (node?.dataset.avatarExpectedUserId === String(expectedUserId)
              && node.dataset.avatarState && node.dataset.avatarState !== 'loading') break;
          await new Promise(resolve => setTimeout(resolve, 100));
        } while (Date.now() < deadline);
        return inspectAvatar(node, expectedUserId);
      };
      const peerAvatars = [];
      for (const chat of peerChats) {
        const node = document.querySelector(`.view-card[data-chat-id="${Number(chat.id)}"] > .avatar`);
        if (node?.getClientRects().length) peerAvatars.push(await inspectAvatar(node, Number(chat.peer_user_id)));
      }
      const avatarPassed = value => value?.ownerMatches && value.state === 'visible' && value.status === 200
        && value.imageMime && value.hasBytes && value.decoded && value.visible;
      let conversationOpened = null;
      let conversationAvatars = [];
      if (checkOpenChat) {
        const toast = document.querySelector('[data-toast]');
        toast?.classList.remove('is-visible');
        if (toast) toast.textContent = '';
        const selectedChat = peerChats.find(chat => document.querySelector(`.view-card[data-chat-id="${Number(chat.id)}"]`));
        const card = selectedChat && document.querySelector(`.view-card[data-chat-id="${Number(selectedChat.id)}"]`);
        card?.click();
        const openDeadline = Date.now() + 15000;
        while (Date.now() < openDeadline && document.querySelector('.message-area')?.getAttribute('aria-busy') === 'true') {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        conversationOpened = Boolean(card)
          && document.querySelector('.message-area')?.getAttribute('aria-busy') !== 'true'
          && !toast?.classList.contains('is-visible');
        if (conversationOpened) {
          const expected = Number(selectedChat.peer_user_id);
          conversationAvatars.push({surface: 'chat-header', ...await waitForAvatar('.chat-header .avatar', expected)});
          const peerMessage = document.querySelector(`.message-area [data-avatar-expected-user-id="${expected}"]`);
          if (peerMessage) conversationAvatars.push({surface: 'peer-message', ...await waitForAvatar(
            `.message-area [data-avatar-expected-user-id="${expected}"]`, expected)});
          document.querySelector('.chat-profile-trigger')?.click();
          const profileDeadline = Date.now() + 5000;
          while (Date.now() < profileDeadline && !document.querySelector('[data-peer-profile-dialog]')?.open) {
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          conversationAvatars.push({surface: 'peer-profile', ...await waitForAvatar('[data-peer-profile-avatar]', expected)});
          document.querySelector('[data-peer-profile-dialog]')?.close();
        }
      }
      // app.py rejects this unknown metric before any database write. A distinct
      // validation response also proves that the JSON body survived native IPC.
      const response = await fetch('/api/metrics', {method: 'POST',
        headers: {...headers, 'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf_token || ''},
        body: JSON.stringify({samples: [{metric: '__restart_probe__'}]}),
      });
      const error = await response.json();
      let updateChecks = null;
      if (updateFrom) {
        const desktopResponse = await fetch(`/api/app-updates/desktop/windows/x86_64/${encodeURIComponent(updateFrom)}`, {headers});
        const desktopUpdate = desktopResponse.status === 200 ? await desktopResponse.json() : null;
        const androidResponse = await fetch('/api/app-updates/android', {headers});
        const androidUpdate = androidResponse.status === 200 ? (await androidResponse.json()).update : null;
        updateChecks = {
          expectedUpdate,
          desktopStatus: desktopResponse.status,
          desktopVersion: desktopUpdate?.version || '',
          desktopSignature: Boolean(desktopUpdate?.signature),
          desktopUrl: String(desktopUpdate?.url || '').endsWith(`Takt-${expectedUpdate}-windows-x64-setup.exe`),
          androidStatus: androidResponse.status,
          androidVersion: androidUpdate?.version || '',
          androidSize: Number(androidUpdate?.size || 0),
          androidSha256: /^[0-9a-f]{64}$/i.test(String(androidUpdate?.sha256 || '')),
          androidFilename: (() => {
            try { return new URL(String(androidUpdate?.url || ''), location.href).pathname.split('/').at(-1) || ''; }
            catch { return ''; }
          })(),
        };
      }
      return {appReady: true, authenticated: true, version: document.querySelector('#messenger-app')?.dataset.release,
        readStatus: state.status, writeStatus: response.status,
        bodyPreserved: error.error === 'Неизвестная техническая метрика',
        peerAvatarCandidates: peerChats.length, visiblePeerAvatars: peerAvatars.length,
        peerAvatarsPassed: peerAvatars.length > 0 && peerAvatars.every(avatarPassed),
        conversationAvatarsPassed: conversationAvatars.length > 0 && conversationAvatars.every(avatarPassed),
        failedConversationSurfaces: conversationAvatars.filter(avatar => !avatarPassed(avatar)).map(avatar => ({
          surface: avatar.surface, ownerMatches: avatar.ownerMatches, state: avatar.state, status: avatar.status,
          imageMime: avatar.imageMime, hasBytes: avatar.hasBytes, decoded: avatar.decoded, visible: avatar.visible,
        })), updateChecks, conversationOpened};
    }})(${JSON.stringify({checkOpenChat: exerciseConversation, updateFrom, expectedUpdate})})`,
  }}));
  const result = await response;
  assert.ok(!result.error && !result.result?.exceptionDetails, 'App evaluation failed');
  const value = result.result.result.value;
  assert.equal(value.appReady, true, 'Installed app did not finish its first render');
  assert.equal(value.authenticated, true, 'Session not restored after app readiness');
  assert.equal(value.readStatus, 200, 'Authenticated read failed');
  assert.equal(value.writeStatus, 400, 'Expected safe validation rejection after auth/CSRF');
  assert.equal(value.bodyPreserved, true, 'Mutation JSON lost before server validation');
  assert.ok(value.peerAvatarCandidates > 0, 'No direct-chat peer with a saved avatar is available for the gate');
  assert.ok(value.visiblePeerAvatars > 0, 'No visible direct-chat peer avatar is available for the gate');
  assert.equal(value.peerAvatarsPassed, true, 'A visible peer avatar failed owner, HTTP, MIME, decode, or visibility checks');
  if (exerciseConversation) {
    assert.equal(value.conversationOpened, true, 'Conversation failed to open cleanly');
    assert.equal(value.conversationAvatarsPassed, true,
      `Conversation peer avatar failed: ${JSON.stringify(value.failedConversationSurfaces)}`);
  }
  if (updateFrom) {
    assert.equal(value.updateChecks?.expectedUpdate, expectedUpdate, 'Update check returned the wrong expectation');
    assert.equal(value.updateChecks?.desktopStatus, 200, 'Desktop updater metadata is unavailable');
    assert.equal(value.updateChecks?.desktopVersion, expectedUpdate, 'Desktop updater returned the wrong version');
    assert.equal(value.updateChecks?.desktopSignature, true, 'Desktop updater signature is missing');
    assert.equal(value.updateChecks?.desktopUrl, true, 'Desktop updater URL does not match the expected package');
    assert.equal(value.updateChecks?.androidStatus, 200, 'Android updater metadata is unavailable');
    assert.equal(value.updateChecks?.androidVersion, expectedUpdate, 'Android updater returned the wrong version');
    assert.ok(value.updateChecks?.androidSize > 0, 'Android updater size is missing');
    assert.equal(value.updateChecks?.androidSha256, true, 'Android updater SHA-256 is missing');
    assert.equal(value.updateChecks?.androidFilename, `Takt-${expectedUpdate}-android-universal-release.apk`,
      `Android updater URL does not match the expected package: ${value.updateChecks?.androidFilename || '(empty)'}`);
  }
  console.log(JSON.stringify(value));
} finally { clearTimeout(timeout); socket.close(); }
