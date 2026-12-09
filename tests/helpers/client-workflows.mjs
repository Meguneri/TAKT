import vm from 'node:vm';
import { readFileSync } from 'node:fs';

export const clientStateSource = readFileSync(new URL('../../static/js/client-state.js', import.meta.url), 'utf8');
export const clientSessionSource = readFileSync(new URL('../../static/js/client-session.js', import.meta.url), 'utf8');
export const clientRefreshSource = readFileSync(new URL('../../static/js/client-refresh.js', import.meta.url), 'utf8');
export const chatNotificationsSource = readFileSync(new URL('../../static/js/chat-notifications.js', import.meta.url), 'utf8');
export const notificationPreferencesSource = readFileSync(new URL('../../static/js/notification-preferences.js', import.meta.url), 'utf8');
export const accountActionsSource = readFileSync(new URL('../../static/js/account-actions.js', import.meta.url), 'utf8');

export const workflowSection = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  if (from < 0 || to < from) throw new Error('Missing workflow section: ' + start);
  return source.slice(from, to);
};

export const workflowStateBindings = `
var session = globalThis, navigation = globalThis;
var getView = () => currentView, getInboxFilter = () => currentInboxFilter, getLocale = () => currentLocale;
var invalidateRecordingOwner = () => { globalThis.recordingOwnerEpoch += 1; };
`;

export const notificationPolicyBindings = `
const getState = () => serverState, getChatId = () => globalThis.activeChatId;
const getCommittedEventCursor = () => globalThis.stateCommittedEventCursor || 0;
const getSessionGeneration = () => globalThis.startupViewGeneration || 0;
`;

export const clientStorageSource = readFileSync(new URL('../../static/js/client-storage.js', import.meta.url), 'utf8');
export const clientRequestsSource = readFileSync(new URL('../../static/js/client-requests.js', import.meta.url), 'utf8');
export const clientMetricsSource = readFileSync(new URL('../../static/js/client-metrics.js', import.meta.url), 'utf8');

export const notificationIndicatorsSource = readFileSync(new URL('../../static/js/notification-indicators.js', import.meta.url), 'utf8');
export function initNotificationIndicators(context) {
  vm.runInContext(notificationIndicatorsSource, context);
  return vm.runInContext('window.TaktNotificationIndicators({ getState: () => serverState, tr: globalThis.tr, nativeFcmBridge: globalThis.nativeFcmBridge })', context);
}
