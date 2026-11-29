// Keep form controls as the source of truth, but present their choices in the
// app's top layer instead of Android's unthemed native select window.
window.TaktSelectDialog = () => {
  let picker = null;
  let observer = null;
  const close = () => { if (picker?.open) picker.close(); };
  const open = (select) => {
    if (picker || select.disabled || select.multiple || select.size > 1) return;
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
    observer = new MutationObserver(render);
    observer.observe(select, { childList: true, subtree: true, attributes: true });
    dialog.addEventListener('click', event => {
      event.stopPropagation();
      if (event.target === dialog) {
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
      }
    });
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();event.stopPropagation();
      const items = [...list.querySelectorAll('button:not(:disabled)')];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    });
    dialog.addEventListener('close', () => {
      observer?.disconnect(); observer = null; picker = null; dialog.remove();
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
