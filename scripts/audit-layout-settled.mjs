// This function also runs directly in the browser through page.evaluate.
export function observeSpoilerClick(id, view = window) {
  view.auditSpoilerReveal = null;
  view.addEventListener('click', event => {
    const button = event.target.closest('.media-spoiler-cover');
    if (button?.closest('[data-message-id]')?.dataset.messageId !== id) return;
    const figure = button.parentElement;
    const height = figure.getBoundingClientRect().height;
    button.addEventListener('click', () => {
      const revealed = figure.classList.contains('is-spoiler-revealing')
        && !figure.classList.contains('is-spoiler') && !figure.querySelector('.message-media-open').disabled;
      view.auditSpoilerReveal = {height, revealed};
    }, {once: true});
  }, {capture: true, once: true});
}

// Measure settled geometry without disabling the application's motion.
export async function settleAuditLayout(evaluate, timeout = 5000) {
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('Invalid layout deadline');
  return evaluate(`(async () => {
    const deadline = performance.now() + ${timeout};
    let quietFrames = 0;
    while (performance.now() < deadline) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const root = [...document.querySelectorAll('dialog[open]')].at(-1) || document.body;
      const active = document.getAnimations().some(animation =>
        root.contains(animation.effect?.target) &&
        animation.effect.target.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}) &&
        (animation.playState === 'running' || animation.pending) &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime));
      quietFrames = !active && document.fonts.status === 'loaded' ? quietFrames + 1 : 0;
      if (quietFrames >= 3) return true;
    }
    throw new Error('Layout motion did not settle before the audit deadline: ' + JSON.stringify({
      fonts: document.fonts.status, quietFrames,
      animations: document.getAnimations().filter(a => a.playState === 'running' || a.pending).map(a => ({
        target: a.effect?.target?.className, endTime: a.effect?.getComputedTiming().endTime,
        name: a.animationName || a.transitionProperty || 'web-animation'
      })).slice(0, 12)
    }));
  })()`);
}
