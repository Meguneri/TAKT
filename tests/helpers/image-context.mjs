import vm from 'node:vm';
import {File} from 'node:buffer';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../../static/js/messenger.js',import.meta.url),'utf8');
const registry=source.slice(source.indexOf('  const rasterImageExtensions ='),source.indexOf('  const previewableAttachmentTypes ='));
const viewer=source.slice(source.indexOf('  const attachmentViewUrl ='),source.indexOf('  const attachmentPlaybackUrl ='));

// Existing renderer tests retain their lightweight DOM/transport substitutes,
// and execute the real format/URL helpers used by the newly added formats.
export function createMediaContext(globals={}) {
  const context=vm.createContext({File,URL,location:{href:'https://takt.test/'},...globals});
  vm.runInContext(registry+viewer.replace('const attachmentViewUrl =','globalThis.attachmentViewUrl ='),context);
  return context;
}
