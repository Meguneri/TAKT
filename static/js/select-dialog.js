// Keep native selects as the source of truth for both forms and the player.
window.TaktSelectDialog = () => {
  let picker = null;
  let videoMenu = null;
  const close = () => { if (picker?.open) picker.close(); };
  const bindChoices = (select, list, keyboardHost, close) => {
    const render = () => {
      const focused = document.activeElement?.dataset.choiceIndex;
      list.replaceChildren();
      [...select.options].forEach((option, index) => {
        if (option.hidden || option.parentElement?.hidden) return;
        const button = document.createElement('button'); button.type = 'button';
        button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(option.selected));
        button.dataset.choiceIndex = String(index); button.textContent = option.textContent;
        button.disabled = option.disabled || (option.parentElement?.tagName === 'OPTGROUP' && option.parentElement.disabled);
        button.tabIndex = option.selected ? 0 : -1;
        button.addEventListener('click', () => {
          if (select.disabled || !select.isConnected || select.options[index] !== option || button.disabled) return;
          const changed = select.selectedIndex !== index;
          select.selectedIndex = index;
          if (changed) {
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }
          close();
        });
        list.append(button);
      });
      if (focused !== undefined) list.querySelector(`[data-choice-index="${focused}"]`)?.focus();
    };
    render();
    const observer = new MutationObserver(render);
    observer.observe(select, { childList: true, subtree: true, attributes: true });
    keyboardHost.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();event.stopPropagation();
      const items = [...list.querySelectorAll('button:not(:disabled)')];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    });
    return observer;
  };

  const openVideoMenu = (select, panel) => {
    const viewer = panel.closest('[data-media-viewer]');
    const list = document.createElement('div');
    list.className = 'viewer-choice-list';
    list.id = 'viewer-options';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', select.getAttribute('aria-label'));
    select.setAttribute('aria-expanded', 'true');
    select.setAttribute('aria-controls', list.id);
    panel.append(list);
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const dismiss = (restore = true) => {
      if (signal.aborted) return;
      lifetime.abort();
      observer.disconnect();
      visibility.disconnect();
      videoMenu = null;
      select.removeAttribute('aria-controls');
      select.removeAttribute('aria-expanded');
      delete panel.dataset.selecting;
      if (restore && viewer.open && !panel.hidden && !select.disabled) select.focus({preventScroll:true});
      list.remove();
    };
    videoMenu = {select, dismiss};
    const observer = bindChoices(select, list, list, dismiss);
    const visibility = new MutationObserver(() => {
      if (panel.hidden || select.disabled || !viewer.open) dismiss(false);
    });
    visibility.observe(panel, {attributes:true, attributeFilter:['hidden']});
    visibility.observe(select, {attributes:true, attributeFilter:['disabled']});
    visibility.observe(viewer, {attributes:true, attributeFilter:['open']});
    list.addEventListener('click', event => event.stopPropagation());
    list.addEventListener('cancel', () => dismiss());
    list.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); dismiss(); }
      if (event.key === 'Tab') dismiss();
    });
    const outside = event => {
      if (!list.contains(event.target) && event.target !== select) dismiss(false);
    };
    document.addEventListener('pointerdown', outside, {capture:true, signal});
    document.addEventListener('focusin', outside, {capture:true, signal});
    const active = list.querySelector('[aria-selected="true"]:enabled') || list.querySelector('button:enabled');
    if (!active) { dismiss(); return; }
    active.focus({preventScroll:true});
    list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
    panel.dataset.selecting = 'true';
  };

  const open = (select) => {
    if (picker || select.disabled || select.multiple || select.size > 1) return;
    if (videoMenu) {
      const same = videoMenu.select === select;
      videoMenu.dismiss(same);
      if (same) return;
    }
    const panel = select.closest('[data-media-viewer-video-controls]');
    if (panel) return openVideoMenu(select, panel);
    const dialog = document.createElement('dialog');
    picker = dialog; dialog.className = 'app-choice-dialog';
    dialog.setAttribute('aria-labelledby', 'app-choice-title');
    const header = document.createElement('header');
    const title = document.createElement('h2'); title.id = 'app-choice-title';
    const label = select.labels?.[0]?.cloneNode(true);
    label?.querySelectorAll('select').forEach(node => node.remove());
    title.textContent = select.getAttribute('aria-label') || label?.textContent?.trim() || 'Выберите вариант';
    const dismiss = document.createElement('button'); dismiss.type = 'button'; dismiss.textContent = '×';
    dismiss.setAttribute('aria-label', 'Закрыть'); dismiss.addEventListener('click', close);
    header.append(title, dismiss);
    const list = document.createElement('div'); list.className = 'app-choice-list';
    list.setAttribute('role', 'listbox'); list.setAttribute('aria-labelledby', title.id);
    dialog.append(header, list);
    const observer = bindChoices(select, list, dialog, close);
    dialog.addEventListener('click', event => {
      event.stopPropagation();
      if (event.target === dialog) {
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
      }
    });
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); return; }
    });
    dialog.addEventListener('close', () => {
      observer.disconnect(); picker = null; dialog.remove();
      if (select.isConnected && !select.disabled) select.focus({ preventScroll: true });
    }, { once: true });
    (document.fullscreenElement || document.body).append(dialog);
    dialog.showModal();
    (list.querySelector('[aria-selected="true"]:not(:disabled)') || list.querySelector('button:not(:disabled)') || dismiss).focus();
  };
  const intercept = event => {
    const select = event.target.closest?.('select');
    if (!select || select.disabled || select.multiple || select.size > 1) return;
    event.preventDefault(); event.stopImmediatePropagation(); open(select);
  };
  document.addEventListener('pointerdown', event => {
    const select = event.target.closest?.('select');
    if (event.button !== 0 || !select || select.disabled || select.multiple || select.size > 1) return;
    event.preventDefault(); event.stopImmediatePropagation();
  }, true);
  document.addEventListener('click', intercept, true);
  document.addEventListener('keydown', event => {
    if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key) && event.target.tagName === 'SELECT') intercept(event);
  }, true);
};
