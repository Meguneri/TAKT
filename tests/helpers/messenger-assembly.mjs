import { readFileSync } from 'node:fs';

export const messengerAssemblyFiles = [
  'messenger-context', 'messenger-shell', 'messenger-data', 'messenger-conversations',
  'messenger-dialogs', 'messenger-account', 'messenger-bindings', 'messenger',
];

// Source assertions describe the wiring across these modules. Browser tests
// separately exercise the actual entry point, script order and initialization.
export const messengerAssemblySource = messengerAssemblyFiles.map((name) =>
  readFileSync(new URL('../../static/js/' + name + '.js', import.meta.url), 'utf8')
).join('\n');
