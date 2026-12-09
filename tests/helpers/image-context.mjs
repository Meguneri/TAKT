import vm from 'node:vm';
import {File} from 'node:buffer';
import {readFileSync} from 'node:fs';

export const imageSources = readFileSync(new URL('../../static/js/image-sources.js', import.meta.url), 'utf8');
const mediaPreviewRuntime = readFileSync(new URL('../../static/js/media-preview-runtime.js', import.meta.url), 'utf8');
export const mediaPreviews = mediaPreviewRuntime + readFileSync(new URL('../../static/js/media-previews.js', import.meta.url), 'utf8');
export const avatars = readFileSync(new URL('../../static/js/avatars.js', import.meta.url), 'utf8');

export function createMediaContext(globals = {}) {
  const context = vm.createContext({ File, URL, location: { href: 'https://takt.test/' }, window: {}, ...globals });
  vm.runInContext(imageSources, context);
  const { attachmentViewUrl, imageAttachmentType, normalizedImageFile } = context.window.TaktImageSources;
  Object.assign(context, { attachmentViewUrl, imageAttachmentType, normalizedImageFile }, globals);
  return context;
}
