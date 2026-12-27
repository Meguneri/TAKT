const visibleAttachment = `
  a.id = ? AND EXISTS (
    SELECT 1 FROM message_attachments ma
    JOIN messages m ON m.id = ma.message_id
    JOIN chat_members cm ON cm.chat_id = m.chat_id
    WHERE ma.attachment_id = a.id AND m.deleted_at IS NULL
      AND cm.user_id = ? AND cm.trashed_at IS NULL AND cm.removed_at IS NULL
  )
`;

const inlineTypes = new Set([
  'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm',
  'image/gif', 'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/bmp', 'image/vnd.microsoft.icon',
  'video/mp4', 'video/webm', 'video/quicktime',
]);

// R2 accepts explicit offset + length. Limit each response to a single range
// and keep malformed requests separate from genuine storage failures.
function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2]) || size <= 0) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    const length = Math.min(size, suffix);
    return { offset: size - length, length };
  }
  const offset = Number(match[1]), last = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(last) || offset >= size || last < offset) return null;
  return { offset, length: Math.min(last, size - 1) - offset + 1 };
}

// Recheck membership on every reuse. A private cache may keep the bytes
// but must validate them with the Worker before showing them again.
function fileCacheHeaders(object) {
  return {
    'cache-control': 'private, no-cache, max-age=0, must-revalidate',
    vary: 'Cookie',
    ...(object.httpEtag ? { etag: object.httpEtag } : {}),
  };
}

export function createAttachmentReads({ json }) {
  async function getAttachment(request, env, attachmentId, user) {
    if (!env.FILES) return json({ error: 'Хранилище файлов не подключено' }, 503);
    const row = await env.DB.prepare(`SELECT a.* FROM attachments a WHERE ${visibleAttachment}`)
      .bind(attachmentId, user.id).first();
    if (!row) return json({ error: 'Файл не найден' }, 404);
    const params = new URL(request.url).searchParams;
    const headOnly = request.method === 'HEAD';
    const forceDownload = params.get('download') === '1';
    if (params.get('playback_options') === '1' && !forceDownload) {
      return json({ qualities: [{ id: 'original', width: row.width || null, height: row.height || null }] });
    }
    if (params.get('playback_status') === '1' && !forceDownload) {
      // This backend stores originals only; never advertise the original as HD/SD.
      return json({ state: 'unavailable' });
    }
    if (!forceDownload && ['1', 'compat', 'full'].includes(params.get('playback'))) {
      return json({ error: 'Доступен только исходный файл', code: 'PLAYBACK_UNAVAILABLE' }, 415);
    }
    const previewVariant = !forceDownload && params.get('preview');
    let key = row.storage_key;
    if (previewVariant) {
      if (!['thumb', 'display', 'full'].includes(previewVariant) || (previewVariant === 'full' && !String(row.content_type).startsWith('image/'))) return json({ error: 'Некорректный размер превью' }, 400);
      // This lightweight backend has no native image codec. Its compatible view
      // is the validated rendition supplied by the uploading client.
      key += '.preview-' + (previewVariant === 'full' ? 'display' : previewVariant);
    }
    let requested = headOnly || previewVariant ? null : request.headers.get('range');
    const ifRange = requested && request.headers.get('if-range');
    const validator = request.headers.get('if-none-match');
    let object, range;
    try {
      if (headOnly || validator || ifRange) {
        object = await env.FILES.head(key);
        if (object && (validator === '*' || (object.httpEtag && validator?.split(',')
          .some(value => value.trim().replace(/^W\//, '') === object.httpEtag)))) {
          return new Response(null, { status: 304, headers: fileCacheHeaders(object) });
        }
        if (ifRange && ifRange !== object?.httpEtag) requested = null;
      }
      if (requested !== null) {
        range = byteRange(requested, Number(row.size));
        if (!range) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${row.size}` } });
      }
      if (!headOnly) object = await env.FILES.get(key, range ? { range } : undefined);
    } catch {
      return json({ error: 'Хранилище временно недоступно', code: 'STORAGE_UNAVAILABLE' }, 503);
    }
    if (previewVariant) {
      if (!object) return json({ error: 'Превью пока недоступно', code: 'PREVIEW_UNAVAILABLE' }, 503);
      return new Response(headOnly ? null : object.body, { headers: {
        ...fileCacheHeaders(object), 'content-type': object.httpMetadata?.contentType || 'image/webp',
        'content-length': String(object.size), 'x-content-type-options': 'nosniff',
      } });
    }
    if (!object) return json({ error: 'Файл недоступен' }, 404);
    // A provider can omit range metadata when it returned the whole object.
    const actual = object.range || { offset: 0, length: object.size };
    if (range && (Number(object.size) !== Number(row.size)
      || actual.offset !== range.offset || actual.length !== range.length)) {
      await object.body?.cancel?.();
      return json({ error: 'Хранилище вернуло другой диапазон', code: 'STORAGE_RANGE_MISMATCH' }, 503);
    }
    const inline = !forceDownload && inlineTypes.has(String(row.content_type).toLowerCase());
    const headers = new Headers({
      ...fileCacheHeaders(object),
      'content-type': row.content_type,
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
      'accept-ranges': 'bytes',
      'x-content-type-options': 'nosniff',
    });
    if (range) {
      const { offset, length } = range;
      headers.set('content-length', String(length));
      headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${row.size}`);
      return new Response(object.body, { status: 206, headers });
    }
    headers.set('content-length', String(row.size));
    return new Response(headOnly ? null : object.body, { headers });
  }

  async function updateAttachmentDimensions(request, db, attachmentId, user) {
    const payload = await request.json().catch(() => ({}));
    const width = Number(payload.width);
    const height = Number(payload.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192) {
      return json({ error: 'Некорректный размер медиа' }, 400);
    }
    const visible = await db.prepare(`SELECT 1 FROM attachments a WHERE ${visibleAttachment}`)
      .bind(attachmentId, user.id).first();
    if (!visible) return json({ error: 'Файл не найден' }, 404);
    await db.prepare('UPDATE attachments SET width = COALESCE(width, ?), height = COALESCE(height, ?) WHERE id = ?')
      .bind(width, height, attachmentId).run();
    return json({ ok: true, width, height });
  }

  return { getAttachment, updateAttachmentDimensions };
}
