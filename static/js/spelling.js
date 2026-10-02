(() => {
  const workerUrl = document.currentScript?.dataset.spellingWorker;
  const attach = (input, options = {}) => {
    if (!input?.parentElement) return null;
    const overlay = document.createElement('div'), mirror = document.createElement('div');
    overlay.className = 'composer-spelling-overlay'; overlay.setAttribute('aria-hidden', 'true');
    overlay.hidden = true; overlay.append(mirror); input.parentElement.append(overlay);
    let worker, timer, idleTimer, layoutFrame, revision = 0, value = input.value, ranges = [], composing = false, retryAfter = 0, wasDisabled = input.disabled;
    const clearMarks = () => { ranges = []; mirror.replaceChildren(); overlay.hidden = true; };
    const layout = () => {
      if (overlay.hidden) return;
      const style = getComputedStyle(input), rect = input.getBoundingClientRect(), parent = input.parentElement.getBoundingClientRect();
      for (const property of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textAlign', 'textIndent', 'textTransform', 'direction', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft']) mirror.style[property] = style[property];
      Object.assign(overlay.style, { left: `${rect.left - parent.left - input.parentElement.clientLeft + input.clientLeft}px`, top: `${rect.top - parent.top - input.parentElement.clientTop + input.clientTop}px`, width: `${input.clientWidth}px`, height: `${input.clientHeight}px` });
      mirror.style.width = `${input.clientWidth}px`;
      mirror.style.transform = `translate(${-input.scrollLeft}px, ${-input.scrollTop}px)`;
    };
    const scheduleLayout = () => {
      cancelAnimationFrame(layoutFrame);
      layoutFrame = requestAnimationFrame(layout);
    };
    const render = () => {
      if (value !== input.value || composing || input.disabled || !ranges.length) { clearMarks(); return; }
      const fragment = document.createDocumentFragment();
      const caret = document.activeElement === input && input.selectionStart === input.selectionEnd ? input.selectionStart : -1;
      let start = 0, visible = 0;
      for (const range of ranges) {
        fragment.append(document.createTextNode(value.slice(start, range.start)));
        const node = document.createElement('span'); node.textContent = value.slice(range.start, range.end);
        // Don't label the unfinished word under the caret as a mistake.
        if (!(caret >= range.start && caret <= range.end)) { node.className = 'spelling-mistake'; visible++; }
        fragment.append(node); start = range.end;
      }
      fragment.append(document.createTextNode(value.slice(start) + '\u200b'));
      mirror.replaceChildren(fragment); overlay.hidden = !visible; layout();
    };
    const releaseWorker = () => { worker?.terminate(); worker = null; clearTimeout(idleTimer); };
    const check = () => {
      timer = null;
      if (composing || input.disabled || !input.value.trim() || Date.now() < retryAfter) return;
      try {
        if (!worker) {
          const url = options.workerUrl || workerUrl;
          if (!url || typeof Worker !== 'function') return;
          worker = new Worker(url);
          worker.onmessage = ({data}) => {
            if (data?.id !== revision || value !== input.value || composing) return;
            if (data.unavailable) { retryAfter = Date.now() + 30000; clearMarks(); return; }
            const valid = Array.isArray(data.ranges) && data.ranges.length <= 6000 && data.ranges.every((r, i, all) =>
              Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.end > r.start && r.end <= value.length && (!i || all[i - 1].end <= r.start));
            ranges = valid ? data.ranges : []; render();
          };
          worker.onerror = (event) => { event.preventDefault(); retryAfter = Date.now() + 30000; clearMarks(); releaseWorker(); };
        }
        value = input.value;
        worker.postMessage({id: revision, text: value.slice(0, 12000)});
        clearTimeout(idleTimer); idleTimer = setTimeout(releaseWorker, 120000);
      } catch { retryAfter = Date.now() + 30000; clearMarks(); releaseWorker(); }
    };
    const sync = () => {
      const disabledChanged = wasDisabled !== input.disabled;
      wasDisabled = input.disabled;
      if (value === input.value && !disabledChanged && !input.disabled) { scheduleLayout(); return; }
      value = input.value; revision++; clearTimeout(timer); clearMarks();
      if (!composing && !input.disabled && value.trim()) timer = setTimeout(check, 300);
    };
    input.addEventListener('input', sync);
    input.addEventListener('scroll', scheduleLayout, {passive: true});
    for (const event of ['select', 'keyup', 'pointerup', 'focus', 'blur']) input.addEventListener(event, render);
    document.addEventListener('selectionchange', () => { if (document.activeElement === input) render(); });
    input.addEventListener('compositionstart', () => { composing = true; revision++; clearTimeout(timer); clearMarks(); });
    input.addEventListener('compositionend', () => { composing = false; value = null; sync(); });
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(scheduleLayout); observer.observe(input); observer.observe(input.parentElement);
    }
    window.addEventListener('resize', scheduleLayout, {passive: true});
    window.addEventListener('pagehide', releaseWorker);
    // Restored drafts need the same check as manually typed text.
    value = null; sync();
    return {sync};
  };
  window.TaktSpelling = {attach};
})();
