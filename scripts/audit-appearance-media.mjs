// Hosted Macs can inherit Reduce Transparency. Drive all three settings
// together so a motion change cannot reset the transparency test fixture.
const mediaSessions = new WeakMap();
export async function setAppearanceMedia(page, overrides) {
  if (!mediaSessions.has(page)) {
    mediaSessions.set(page, {session: await page.context().newCDPSession(page),
      prefs: {reducedMotion:'reduce', contrast:'no-preference', transparency:'no-preference'}});
  }
  const {session, prefs} = mediaSessions.get(page);
  Object.assign(prefs, overrides);
  await session.send('Emulation.setEmulatedMedia', {features: [
    {name:'prefers-reduced-motion', value:prefs.reducedMotion},
    {name:'prefers-contrast', value:prefs.contrast},
    {name:'prefers-reduced-transparency', value:prefs.transparency},
  ]});
}
