import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../static/js/messenger.js', import.meta.url), 'utf8');
function harness(file, pending = null) {
  let select;
  const crops = [], previews = [], revoked = [];
  const context = vm.createContext({
    profileAvatarInput: { files: file ? [file] : [], value: 'selected', addEventListener: (_, fn) => { select = fn; } },
    profileError: { hidden: true, textContent: '' },
    profileForm: { elements: { display_name: { value: 'Test' } } },
    profileAvatarPreview: {}, pendingProfileAvatarFile: pending, profilePreviewUrl: 'blob:previous',
    clearProfilePreviewUrl: () => revoked.push(context.profilePreviewUrl),
    URL: { createObjectURL: value => { assert.equal(value, file); return 'blob:animated'; } },
    setAvatar: (...args) => previews.push(args), openAvatarCrop: value => crops.push(value), tr: ru => ru,
  });
  const start = source.indexOf("  profileAvatarInput.addEventListener('change',");
  vm.runInContext(source.slice(start, source.indexOf("  avatarCropZoom.addEventListener", start)), context);
  select();
  return { context, crops, previews, revoked };
}

test('GIF selection preserves the original animated file and replaces the old preview without canvas cropping', () => {
  const file = new File([readFileSync(new URL('./fixtures/avatar-animated.gif', import.meta.url))], 'animated.gif', { type: 'image/gif' });
  const { context, crops, previews, revoked } = harness(file);
  assert.equal(context.pendingProfileAvatarFile, file);
  assert.equal(context.profilePreviewUrl, 'blob:animated');
  assert.equal(previews.length, 1);
  assert.equal(previews[0][1], 'blob:animated');
  assert.deepEqual(crops, []);
  assert.deepEqual(revoked, ['blob:previous']);
  assert.equal(context.profileAvatarInput.value, '');
});

test('JPEG, PNG and WebP retain their existing interactive crop flow', () => {
  for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
    const file = { type, size: 1024 };
    const { context, crops, previews } = harness(file);
    assert.deepEqual(crops, [file]);
    assert.equal(context.pendingProfileAvatarFile, null);
    assert.equal(previews.length, 0);
  }
});

test('oversized GIF and unsupported selection leave the pending avatar unchanged', () => {
  for (const file of [{type:'image/gif',size:4*1024*1024+1},{type:'image/svg+xml',size:100}]) {
    const previous = { name: 'previous.gif' };
    const { context, crops, previews } = harness(file, previous);
    assert.equal(context.profileError.hidden, false);
    assert.equal(context.pendingProfileAvatarFile, previous);
    assert.equal(crops.length, 0);
    assert.equal(previews.length, 0);
  }
  assert.equal(harness(null).context.profileError.hidden, true);
});
