import { readFileSync } from 'node:fs';

export const conversationLifecycle = readFileSync(new URL('../../static/js/conversation-lifecycle.js', import.meta.url), 'utf8');

export const conversationLifecycleSection = (start, end) => {
  const first = conversationLifecycle.indexOf(start);
  const last = conversationLifecycle.indexOf(end, first + start.length);
  if (first < 0 || last < first) throw new Error(`Missing conversation lifecycle section: ${start}`);
  return conversationLifecycle.slice(first, last);
};

export const lifecycleBindings = `
  var navigation = globalThis;
  const syncMessageMap = (...args) => globalThis.onSyncMessageMap?.(...args);
  const getState = () => serverState;
  const closeDisputeAnalysis = () => { if (typeof disputeAnalysis !== 'undefined') disputeAnalysis?.close(); };
`;
