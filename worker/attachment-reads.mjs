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
    const previewVariant = params.get('preview');
    if (previewVariant && !forceDownload) {
      if (!['thumb', 'display', 'full'].includes(previewVariant) || (previewVariant === 'full' && !String(row.content_type).startsWith('image/'))) return json({ error: 'Некорректный размер превью' }, 400);
      // This lightweight backend has no native image codec. Its compatible view
      // is the validated rendition supplied by the uploading client.
      const key = `${row.storage_key}.preview-${previewVariant === 'full' ? 'display' : previewVariant}`;
      const preview = await (headOnly ? env.FILES.head(key) : env.FILES.get(key));
      if (!preview) return json({ error: 'Превью пока недоступно', code: 'PREVIEW_UNAVAILABLE' }, 503);
      return new Response(headOnly ? null : preview.body, { headers: {
        'content-type': preview.httpMetadata?.contentType || 'image/webp',
        'content-length': String(preview.size), 'cache-control': 'private, max-age=86400',
        vary: 'Cookie', 'x-content-type-options': 'nosniff',
      } });
    }
    const rangeRequested = !headOnly && Boolean(request.headers.get('range'));
    let object;
    if (headOnly) {
      object = await env.FILES.head(row.storage_key);
    } else {
      try {
        object = await env.FILES.get(row.storage_key, rangeRequested ? { range: request.headers } : undefined);
      } catch {
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${row.size}` } });
      }
    }
    if (!object) return json({ error: 'Файл недоступен' }, 404);
    const inline = !forceDownload && inlineTypes.has(String(row.content_type).toLowerCase());
    const headers = new Headers({
      'content-type': row.content_type,
      'cache-control': 'private, max-age=3600, stale-while-revalidate=60',
      vary: 'Cookie',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
      'accept-ranges': 'bytes',
      'x-content-type-options': 'nosniff',
    });
    if (rangeRequested && object.range) {
      const length = Number(object.range.length || 0);
      const offset = Number.isFinite(object.range.offset) ? Number(object.range.offset) : Math.max(0, Number(row.size) - length);
      headers.set('content-length', String(length));
      headers.set('content-range', `bytes ${offset}-${offset + Math.max(0, length - 1)}/${row.size}`);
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
