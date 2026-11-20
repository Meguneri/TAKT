import { readFileSync } from 'node:fs';

const realtimeTransport = readFileSync(new URL('../../static/js/realtime-transport.js', import.meta.url), 'utf8');
const realtimeRefresh = readFileSync(new URL('../../static/js/realtime-refresh.js', import.meta.url), 'utf8');
const realtimeMessages = readFileSync(new URL('../../static/js/realtime-messages.js', import.meta.url), 'utf8');

export { realtimeTransport, realtimeRefresh, realtimeMessages };

export const initRealtime = 'globalThis.window ||= {};' + realtimeTransport + `
const { startRealtime, restartRealtime } = window.TaktRealtimeTransport({
  ...globalThis, realtime: globalThis, getState: () => serverState,
  isStartupPending: () => globalThis.cachedStartupPending,
  handleRealtimeEvents: (...args) => handleRealtimeEvents(...args),
});`;

export const initRefresh = 'globalThis.window ||= {};' + realtimeRefresh + `
const { scheduleRealtimeRefresh } = window.TaktRealtimeRefresh({
  ...globalThis, getChatId: () => activeChatId, isNavigating: () => Boolean(globalThis.chatNavigationToken),
  openChat: (...args) => openChat(...args), loadState: (...args) => loadState(...args),
});`;

export const initRealtimeMessages = 'globalThis.window ||= {};' + realtimeMessages + `
const { applyRealtimeReceipt, removeConversationMessage } = window.TaktRealtimeMessages({
  ...globalThis, getState: () => serverState, getChatId: () => activeChatId,
  getPinnedMessages: () => activePinnedMessages,
  rememberConversation: (...args) => rememberConversation(...args),
});`;
