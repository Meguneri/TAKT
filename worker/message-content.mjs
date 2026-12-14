// Worker and Flask count Unicode code points. Avoid allocating a code-point
// array for every short message or arbitrarily large invalid input.
export function exceedsMessageLimit(text) {
  if (text.length <= 12000) return false;
  if (text.length > 24000) return true;
  let count = 0;
  for (const _ of text) if (++count > 12000) return true;
  return false;
}

// Shared by text, media captions and drafts. Preserve the API error order
// and accept a quote cut from either the raw or the formatted source.
export async function replyError(db, chatId, replyId, quote, matches, missing = 'Исходное сообщение не найдено в этом чате') {
  if (replyId === null) return quote ? 'Для цитаты нужно исходное сообщение' : null;
  const row = await db.prepare('SELECT chat_id, body FROM messages WHERE id = ? AND deleted_at IS NULL').bind(replyId).first();
  if (!row || Number(row.chat_id) !== Number(chatId)) return missing;
  if (exceedsMessageLimit(quote) || (quote && !matches(row.body, quote))) return 'Цитата не совпадает с исходным сообщением';
  return null;
}
