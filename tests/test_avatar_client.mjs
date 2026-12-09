import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../static/js/profile-settings.js', import.meta.url), 'utf8');
const crop = readFileSync(new URL('../static/js/avatar-crop.js', import.meta.url), 'utf8');
function harness(file, pending = null) {
  let select;
  const crops = [];
  const context = vm.createContext({
    profileAvatarInput: { files: file ? [file] : [], value: 'selected', addEventListener: (_, fn) => { select = fn; } },
    profileError: { hidden: true, textContent: '' },
    profileForm: { elements: { display_name: { value: 'Test' } } },
    profileAvatarPreview: {}, pendingProfileAvatarFile: pending, profilePreviewUrl: 'blob:previous',
    openAvatarCrop: value => crops.push(value), tr: ru => ru,
  });
  const start = crop.indexOf("  profileAvatarInput.addEventListener('change',");
  vm.runInContext(crop.slice(start, crop.indexOf("  avatarCropZoom.addEventListener", start)), context);
  select();
  return { context, crops };
}

test('GIF selection opens the same interactive crop flow as static avatars', () => {
  const file = new File([readFileSync(new URL('./fixtures/avatar-animated.gif', import.meta.url))], 'animated.gif', { type: 'image/gif' });
  const { context, crops } = harness(file);
  assert.equal(context.pendingProfileAvatarFile, null);
  assert.deepEqual(crops, [file]);
  assert.equal(context.profileAvatarInput.value, 'selected');
});

test('all supported avatar formats retain one interactive crop flow', () => {
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif']) {
    const file = { type, size: 1024 };
    const { context, crops } = harness(file);
    assert.deepEqual(crops, [file]);
    assert.equal(context.pendingProfileAvatarFile, null);
  }
});

test('GIF crop uploads the original animation and source crop rectangle instead of a flattened canvas file', () => {
  assert.match(crop, /if \(avatarCropState\.file\.type === 'image\/gif'\)[\s\S]*?setPendingAvatar\(avatarCropState\.file, \{ x: sourceX, y: sourceY, size: sourceSize \}\);/);
  assert.match(source, /form\.append\('crop_x', pendingProfileAvatarCrop\.x\.toFixed\(4\)\);/);
  assert.match(source, /form\.append\('crop_y', pendingProfileAvatarCrop\.y\.toFixed\(4\)\);/);
  assert.match(source, /form\.append\('crop_size', pendingProfileAvatarCrop\.size\.toFixed\(4\)\);/);
});

test('oversized GIF and unsupported selection leave the pending avatar unchanged', () => {
  for (const file of [{type:'image/gif',size:4*1024*1024+1},{type:'image/svg+xml',size:100}]) {
    const previous = { name: 'previous.gif' };
    const { context, crops } = harness(file, previous);
    assert.equal(context.profileError.hidden, false);
    assert.equal(context.pendingProfileAvatarFile, previous);
    assert.equal(crops.length, 0);
  }
  assert.equal(harness(null).context.profileError.hidden, true);
});
