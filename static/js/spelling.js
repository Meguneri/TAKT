(() => {
  const workerUrl = document.currentScript?.dataset.spellingWorker;
  const attach = (input, options = {}) => {
    if (!input?.parentElement) return null;
    const overlay = document.createElement('div'), mirror = document.createElement('div');
    overlay.className = 'composer-spelling-overlay'; overlay.setAttribute('aria-hidden', 'true');
    overlay.hidden = true; overlay.append(mirror); input.parentElement.append(overlay);
    let worker, timer, idleTimer, layoutFrame, revision = 0, value = input.value, ranges = [], composing = false, retryAfter = 0, wasDisabled = input.disabled;
    const requests = new Map();
    let appliedRevision = -1;
    let rendered;
    const remap = (marks, before, after) => {
      if (before === after) return marks;
      let left = 0, oldRight = before.length, newRight = after.length;
      while (left < oldRight && left < newRight && before[left] === after[left]) left++;
      while (oldRight > left && newRight > left && before[oldRight - 1] === after[newRight - 1]) { oldRight--; newRight--; }
      const delta = newRight - oldRight, wordPart = /[\p{L}\p{M}\p{N}_'’\-@#]/u;
      return marks.flatMap(mark => {
        const start = mark.contextStart ?? mark.start, end = mark.contextEnd ?? mark.end;
        const shift = end <= left ? 0 : start >= oldRight ? delta : null;
        if (shift === null) return [];
        const next = {...mark, start:mark.start + shift, end:mark.end + shift};
        if (mark.contextStart !== undefined) { next.contextStart += shift; next.contextEnd += shift; }
        if (mark.kind !== 'punctuation' && (wordPart.test(after[next.start - 1] || '') || wordPart.test(after[next.end] || ''))) return [];
        return [next];
      });
    };
    const clearMarks = () => { ranges = []; rendered = null; mirror.replaceChildren(); overlay.hidden = true; };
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
      if (value !== input.value || input.disabled || !ranges.length) { clearMarks(); return; }
      const caret = document.activeElement === input && input.selectionStart === input.selectionEnd ? input.selectionStart : -1;
      if (rendered?.value === value && rendered.ranges === ranges && rendered.caret === caret) { scheduleLayout(); return; }
      rendered = {value,ranges,caret};
      const fragment = document.createDocumentFragment();
      let start = 0, visible = 0;
      for (const range of ranges) {
        fragment.append(document.createTextNode(value.slice(start, range.start)));
        const node = document.createElement('span'); node.textContent = value.slice(range.start, range.end);
        // Don't label the unfinished word under the caret as a mistake.
        if (range.kind === 'punctuation' || !(caret >= range.start && caret <= range.end)) {
          node.className = range.kind === 'punctuation' ? 'spelling-punctuation' : 'spelling-mistake'; visible++;
        }
        fragment.append(node); start = range.end;
      }
      fragment.append(document.createTextNode(value.slice(start) + '\u200b'));
      mirror.replaceChildren(fragment); overlay.hidden = !visible; layout();
    };
    const releaseWorker = () => { worker?.terminate(); worker = null; requests.clear(); clearTimeout(idleTimer); };
    const check = () => {
      timer = null;
      if (composing || input.disabled || !input.value.trim() || Date.now() < retryAfter) return;
      try {
        if (!worker) {
          const url = options.workerUrl || workerUrl;
          if (!url || typeof Worker !== 'function') return;
          worker = new Worker(url);
          worker.onmessage = ({data}) => {
            const checkedValue = requests.get(data?.id);
            requests.delete(data?.id);
            if (checkedValue === undefined || data.id < appliedRevision || value !== input.value || composing) return;
            if (data.unavailable) { retryAfter = Date.now() + 30000; clearMarks(); return; }
            const valid = Array.isArray(data.ranges) && data.ranges.length <= 6000 && data.ranges.every((r, i, all) =>
              Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.end > r.start && r.end <= checkedValue.length &&
              (!i || all[i - 1].end <= r.start) && (!r.kind || r.kind === 'punctuation') &&
              (r.contextStart === undefined && r.contextEnd === undefined || Number.isInteger(r.contextStart) && Number.isInteger(r.contextEnd) &&
                r.contextStart >= 0 && r.contextStart <= r.start && r.contextEnd >= r.end && r.contextEnd <= checkedValue.length));
            if (valid) appliedRevision = data.id;
            ranges = valid ? remap(data.ranges, checkedValue, value) : []; render();
          };
          worker.onerror = (event) => { event.preventDefault(); retryAfter = Date.now() + 30000; clearMarks(); releaseWorker(); };
        }
        value = input.value;
        requests.set(revision, value);
        while (requests.size > 8) requests.delete(requests.keys().next().value);
        worker.postMessage({id: revision, text: value.slice(0, 12000)});
        clearTimeout(idleTimer); idleTimer = setTimeout(releaseWorker, 120000);
      } catch { retryAfter = Date.now() + 30000; clearMarks(); releaseWorker(); }
    };
    const sync = (event) => {
      const disabledChanged = wasDisabled !== input.disabled;
      wasDisabled = input.disabled;
      if (value === input.value && !disabledChanged && !input.disabled) { scheduleLayout(); return; }
      const before = value;
      value = input.value; revision++;
      if (event?.type === 'input' && typeof before === 'string' && !disabledChanged && !input.disabled) {
        ranges = remap(ranges, before, value); render();
      } else { requests.clear(); clearTimeout(timer); timer = null; clearMarks(); }
      // Check during continuous typing too; completed errors must not wait for
      // a pause. The worker coalesces drafts while dictionaries are loading.
      if (!composing && !input.disabled && value.trim() && !timer) timer = setTimeout(check, 200);
    };
    input.addEventListener('input', sync);
    input.addEventListener('scroll', scheduleLayout, {passive: true});
    for (const event of ['select', 'keyup', 'pointerup', 'focus', 'blur']) input.addEventListener(event, render);
    document.addEventListener('selectionchange', () => { if (document.activeElement === input) render(); });
    input.addEventListener('compositionstart', () => { composing = true; revision++; requests.clear(); clearTimeout(timer); timer = null; render(); });
    input.addEventListener('compositionend', () => { composing = false; sync({type:'input'}); render(); if (!input.disabled && value.trim() && !timer) timer = setTimeout(check, 200); });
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
