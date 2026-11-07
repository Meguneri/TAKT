// Intentional fixture choices use the same compare-and-write contract as the
// current client. Do not retry conflicts here: audits must expose real races.
export async function setAuditAppearance(context, base, csrfToken, appearance) {
  const state = await context.request.get(base + '/api/state');
  if (!state.ok()) throw new Error(`Cannot read fixture appearance: ${state.status()}`);
  const current = (await state.json()).appearance;
  return context.request.patch(base + '/api/preferences/appearance', {
    headers: {'X-CSRF-Token': csrfToken},
    data: {...appearance, expected_updated_at: current?.updated_at ?? null},
  });
}
