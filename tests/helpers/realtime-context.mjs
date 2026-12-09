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

const realtimeEffects = readFileSync(new URL('../../static/js/realtime-message-effects.js', import.meta.url), 'utf8');
export const realtimeEventRouter = realtimeEffects + readFileSync(new URL('../../static/js/realtime-event-router.js', import.meta.url), 'utf8');

export const initRealtimePreview = 'globalThis.window ||= {};' + realtimeEventRouter + `
const applyRealtimeMessagePreview = window.TaktRealtimeMessagePreview({
  ...globalThis, getState: () => serverState, getChatId: () => activeChatId, getRenderedChatId: () => renderedChatId,
  mergeLatestChatSummary: (...args) => mergeLatestChatSummary(...args),
  rememberConversation: (...args) => rememberConversation(...args),
});`;

export const initEventRouter = 'globalThis.window ||= {};' + realtimeEventRouter + `
const createEventRouter = window.TaktRealtimeEventRouter;
const handleRealtimeEvents = (...events) => createEventRouter({
  ...globalThis, getState: () => serverState, getChatId: () => activeChatId, getRenderedChatId: () => renderedChatId,
  getView: () => currentView, getPinnedMessages: () => activePinnedMessages, getCall: () => currentCall,
  isPinterestActive: () => pinterestActive, getCommittedEventCursor: () => globalThis.stateCommittedEventCursor,
  setLatestTabSender: (value) => { globalThis.latestTabSender = value; },
  scheduleRealtimeRefresh: (...args) => scheduleRealtimeRefresh(...args),
  chatMessageNotificationAllowed: (...args) => chatMessageNotificationAllowed(...args),
  applyChatNotificationMode: (...args) => applyChatNotificationMode(...args),
  notificationModeCursors: typeof notificationModeCursors === 'undefined' ? new Map() : notificationModeCursors,
  deferredChatNotifications: typeof deferredChatNotifications === 'undefined' ? new Map() : deferredChatNotifications,
  notificationModeKey: (...args) => notificationModeKey(...args),
  applyRealtimeMessagePreview: (...args) => applyRealtimeMessagePreview(...args),
  presenceSurfaceActive: () => presenceSurfaceActive(),
  showNativeNotification: (...args) => showNativeNotification(...args),
  playIncomingRealtimeSound: () => playIncomingRealtimeSound(),
})(...events);`;
