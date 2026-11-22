import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../static/js/message-media.js', import.meta.url), 'utf8');
function albumHarness() {
  const make = (_tag, className = '') => {
    const classes = new Set(className.split(' '));
    return { className, dataset: {}, children: [], properties: {},
      classList: { add: value => classes.add(value), contains: value => classes.has(value), toggle(value, on) { if (on) classes.add(value); else classes.delete(value); } },
      style: { setProperty(name, value) { this[name] = value; } },
      setAttribute() {}, append(child) { this.children.push(child); },
    };
  };
  const context = vm.createContext({ make, getLocale: () => 'ru', previewableAttachmentKind: type => type.startsWith('video/') ? 'video' : 'image',
    messageAttachment: message => Object.assign(make('figure'), { attachment: message.attachment }),
  });
  const start = source.indexOf('  const mediaAlbumLayout =');
  vm.runInContext(source.slice(start, source.indexOf('  const providerMedia =', start)) + 'globalThis.album=messageAttachmentAlbum;', context);
  return context.album;
}
const attachments = count => Array.from({ length: count }, (_, index) => ({ id: index + 1, content_type: 'image/jpeg', width: 600, height: 900 }));

test('nine photos preserve their actual count and each attachment identity', () => {
  const build = albumHarness();
  const media = attachments(9);
  const album = build({ attachments: media });
  assert.match(album.className, /media-count-9(?:\s|$)/);
  assert.equal(album.children.length, 9);
  assert.deepEqual(album.children.map(item => item.attachment.id), media.map(item => item.id));
});

test('every album from two through thirty photos fills complete rows without phantom cells', () => {
  const build = albumHarness();
  for (let count = 2; count <= 30; count++) {
    const album = build({ attachments: attachments(count) });
    let row = 0;
    for (const item of album.children) {
      const span = Number(item.style['--album-item-span']);
      assert.ok(span > 0 && span <= 6, `count=${count}: tile has no reserved span`);
      row += span;
      assert.ok(row <= 6, `count=${count}: tile spills into the next row`);
      if (row === 6) row = 0;
    }
    assert.equal(row, 0, `count=${count}: last row reserves an empty tile`);
  }
});

test('mixed albums retain video detection and original attachment ordering', () => {
  const build = albumHarness();
  const media = attachments(5); media[2].content_type = 'video/mp4';
  const album = build({ attachments: media });
  assert.equal(album.classList.contains('has-video'), true);
  assert.deepEqual(album.children.map(item => Number(item.dataset.albumPosition)), [0, 1, 2, 3, 4]);
  assert.equal(build({ deleted: true, attachments: media }), null);
});

test('album ratios use only valid dimensions in each row and preserve the fallback', () => {
  const build = albumHarness();
  const media = attachments(5);
  Object.assign(media[0], { width: 400, height: 400 });
  Object.assign(media[1], { width: 600, height: 400 });
  media[2].height = 0;
  media[3].width = 0;
  delete media[4].width;
  const album = build({ attachments: media });
  assert.deepEqual(album.children.map(item => Number(item.style['--album-tile-ratio'])), [1.25, 1.25, 1.25, .88, .88]);
});
