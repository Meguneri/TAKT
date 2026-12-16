import {Schema, DOMParser as PMDOMParser, Fragment, Slice} from 'prosemirror-model';
import {EditorState, TextSelection} from 'prosemirror-state';
import {EditorView} from 'prosemirror-view';
import {baseKeymap, chainCommands, newlineInCode, splitBlock, toggleMark, wrapIn, lift, setBlockType} from 'prosemirror-commands';
import {history, undo, redo, closeHistory} from 'prosemirror-history';
import {keymap} from 'prosemirror-keymap';
import {emojiPacks} from './emoji-packs.mjs';

// Keep the existing message/draft protocol. Only the editing surface is rich;
// the server still receives the same safe, portable formatting syntax.
const safeLink = value => window.TaktTextFormatting.safeLink(value);
const emojiCatalog = new Map((window.TaktHotsCatalog?.heroes || []).flatMap(hero =>
  window.TaktHotsCatalog.emotions.map(([emotion], index) => [
    `:hots_${hero.id}_${emotion}:`,
    `/static/packs/hots/${hero.emojiPack || 'emojis-v1.svg'}#${hero.id}-${index}`,
  ])));
window.TaktEmojiPacks = emojiPacks;
for (const [token, item] of emojiPacks.byToken) emojiCatalog.set(token, item.url);
const emojiURL = token => {
  const path = emojiCatalog.get(token);
  return path && (window.taktNativeApiResourceUrl?.(path) || path);
};
const schema = new Schema({
  nodes: {
    doc: {content: 'block+'},
    paragraph: {content: 'inline*', group: 'block', parseDOM: [{tag: 'p'}, {tag: 'div'}], toDOM: () => ['p', 0]},
    blockquote: {content: 'block+', group: 'block', defining: true, parseDOM: [{tag: 'blockquote'}], toDOM: () => ['blockquote', 0]},
    code_block: {content: 'text*', group: 'block', marks: '', code: true, defining: true, parseDOM: [{tag: 'pre', preserveWhitespace: 'full'}], toDOM: () => ['pre', ['code', 0]]},
    text: {group: 'inline'},
    hard_break: {inline: true, group: 'inline', selectable: false, parseDOM: [{tag: 'br'}], toDOM: () => ['br']},
    emoji: {inline: true, group: 'inline', atom: true, draggable: false, attrs: {token: {}},
      parseDOM: [{tag: 'img[data-takt-emoji]', getAttrs: dom => emojiCatalog.has(dom.dataset.taktEmoji) ? {token: dom.dataset.taktEmoji} : false}],
      toDOM: ({attrs: {token}}) => ['img', {'data-takt-emoji': token, src: emojiURL(token), alt: token,
        class: emojiPacks.byToken.has(token) ? 'hots-emoji takt-emoji' : 'hots-emoji', draggable: 'false'}]},
  },
  marks: {
    bold: {parseDOM: [{tag: 'strong'}, {tag: 'b'}, {style: 'font-weight', getAttrs: value => /^(bold(er)?|[6-9]00)$/.test(value) && null}], toDOM: () => ['strong', 0]},
    italic: {parseDOM: [{tag: 'em'}, {tag: 'i'}, {style: 'font-style=italic'}], toDOM: () => ['em', 0]},
    underline: {parseDOM: [{tag: 'u'}, {style: 'text-decoration=underline'}], toDOM: () => ['u', 0]},
    strike: {parseDOM: [{tag: 's'}, {tag: 'del'}, {style: 'text-decoration=line-through'}], toDOM: () => ['s', 0]},
    spoiler: {parseDOM: [{tag: 'span[data-spoiler]'}], toDOM: () => ['span', {'data-spoiler': '', class: 'takt-rich-spoiler'}, 0]},
    link: {attrs: {href: {}}, inclusive: false, parseDOM: [{tag: 'a[href]', getAttrs: dom => {const href = safeLink(dom.getAttribute('href')); return href ? {href} : false;}}], toDOM: mark => ['a', {href: mark.attrs.href, rel: 'noopener noreferrer', tabindex: '-1'}, 0]},
    code: {excludes: '_', code: true, parseDOM: [{tag: 'code'}], toDOM: () => ['code', 0]},
  },
});

const normalizedClipboardText = value => String(value).replace(/\r\n?/g, '\n');
function clipboardContainer(html) {
  const container = document.createElement('template'); container.innerHTML = String(html);
  // A source app's layout wrappers are not editable paragraphs. A lone BR in
  // an otherwise empty block is its empty-line placeholder, not a second line.
  for (const block of container.content.querySelectorAll('p,div')) {
    if (block.children.length === 1 && block.firstElementChild.tagName === 'BR' && !block.textContent.trim()) block.firstElementChild.remove();
  }
  for (const wrapper of [...container.content.querySelectorAll('div')].reverse()) {
    if (wrapper.querySelector('p,div,blockquote,pre,ul,ol,li,h1,h2,h3,h4,h5,h6,table,section,article')) wrapper.replaceWith(...wrapper.childNodes);
  }
  return container;
}
function clipboardSlice(html, plainText, parsedSlice) {
  const slice = parsedSlice || PMDOMParser.fromSchema(schema).parseSlice(clipboardContainer(html).content);
  if (typeof plainText !== 'string') return slice;
  const text = normalizedClipboardText(plainText), units = [];
  let structured = false;
  slice.content.descendants(node => {
    if (node.isBlock && node.type !== schema.nodes.paragraph) {structured = true; return false;}
    if (node.isText) for (const char of node.text) {if (!/\s/u.test(char)) units.push({char, marks: node.marks});}
    else if (node.type === schema.nodes.emoji) units.push({char: node.attrs.token, node, marks: node.marks});
  });
  // The plain clipboard representation owns spacing, while HTML owns marks.
  // Reconcile only matching text; never substitute a differing clipboard
  // representation or flatten a code/quote block's existing structure.
  if (structured || units.map(unit => unit.char).join('') !== text.replace(/\s/gu, '')) return slice;
  const nodes = []; let offset = 0, index = 0;
  while (offset < text.length) {
    const char = String.fromCodePoint(text.codePointAt(offset));
    const unit = units[index], marks = unit?.marks || units[index - 1]?.marks || [];
    if (/\s/u.test(char)) nodes.push(char === '\n' ? schema.nodes.hard_break.create(null, null, marks) : schema.text(char, marks));
    else if (unit?.node) {nodes.push(unit.node); offset += unit.char.length; index++; continue;}
    else {nodes.push(schema.text(char, marks)); index++;}
    offset += char.length;
  }
  return new Slice(Fragment.from(schema.nodes.paragraph.create(null, nodes)), 1, 1);
}
const plainInline = (text, marks = []) => {
  const nodes = []; let cursor = 0;
  for (const match of text.matchAll(/:(?:hots|takt)_[a-z]+_[a-z]+:/g)) {
    if (!emojiCatalog.has(match[0]) || marks.some(mark => mark.type.name === 'code')) continue;
    if (match.index > cursor) nodes.push(schema.text(text.slice(cursor, match.index), marks));
    nodes.push(schema.nodes.emoji.create({token: match[0]}, null, marks)); cursor = match.index + match[0].length;
  }
  if (cursor < text.length) nodes.push(schema.text(text.slice(cursor), marks));
  return nodes;
};
function fromWire(value) {
  const blocks = []; let inline = [], afterBlock = false;
  const flush = (force = false) => {if (inline.length || force) {blocks.push(schema.nodes.paragraph.create(null, inline)); inline = [];}};
  const append = (items, marks = []) => {
    for (const item of items) {
      if (item.type === 'quote' || item.type === 'pre') {
        // The parser leaves the separating line break in the neighbouring
        // text. Blocks provide that separator themselves.
        if (inline.at(-1)?.type === schema.nodes.hard_break) inline.pop();
        flush();
        if (item.type === 'pre') blocks.push(schema.nodes.code_block.create(null, item.text ? schema.text(item.text) : null));
        else blocks.push(schema.nodes.blockquote.create(null, fromWireNodes(item.children)));
        afterBlock = true;
      } else if (item.children) {
        const mark = schema.marks[item.type];
        append(item.children, mark ? [...marks, mark.create(item.type === 'link' ? {href: item.url} : null)] : marks);
      } else {
        let text = String(item.text || '');
        if (afterBlock && text.startsWith('\n')) text = text.slice(1);
        afterBlock = false;
        const lines = text.split('\n');
        for (let index = 0; index < lines.length; index++) {
          if (index) inline.push(schema.nodes.hard_break.create());
          const itemMarks = item.type === 'code' ? [schema.marks.code.create()] : marks;
          inline.push(...plainInline(lines[index], itemMarks));
        }
      }
    }
  };
  function fromWireNodes(items) {
    // Quote children are parsed through the same block builder, preserving
    // multiline quotes without inserting an editable wrapper into the text.
    const saved = blocks.splice(0), savedInline = inline, savedAfterBlock = afterBlock; inline = []; afterBlock = false;
    append(items); flush(!blocks.length || inline.length > 0); const nested = blocks.splice(0);
    blocks.push(...saved); inline = savedInline; afterBlock = savedAfterBlock; return nested;
  }
  append(window.TaktTextFormatting.parse(String(value || ''))); flush(!blocks.length || inline.length > 0);
  return schema.nodes.doc.create(null, blocks);
}
const fenceFor = (text, minimum) => {
  let count = minimum;
  for (const run of text.matchAll(/`+/g)) count = Math.max(count, run[0].length + 1);
  if (minimum === 1 && count === 3) count = 4;
  return '`'.repeat(count);
};
function serialize(doc) {
  // Plain paragraphs need no per-character map. Both the textarea and
  // ProseMirror count UTF-16 units, with one opening paragraph token.
  const paragraph = doc.childCount === 1 && doc.firstChild;
  const text = paragraph?.childCount === 1 && paragraph.firstChild;
  if (paragraph?.type?.name === 'paragraph' && text?.isText && !text.marks.length && !/[\\[\]*_~|`>]/.test(text.text)) {
    return {wire:text.text, plain:text.text, direct:true};
  }
  let wire = '', plain = '';
  const positions = new Map();
  const at = pos => {
    const previous = positions.get(pos);
    positions.set(pos, {pos, raw: wire.length, rawMin: previous ? Math.min(previous.rawMin, wire.length) : wire.length, plain: plain.length});
  };
  const tokens = {bold: '**', italic: '*', underline: '__', strike: '~~', spoiler: '||'};
  const opening = (mark, text = '') => mark.type.name === 'link' ? '[' : mark.type.name === 'code' ? fenceFor(text, 1) + (/^`|`$|^ .* $/.test(text) && text.trim() ? ' ' : '') : tokens[mark.type.name] || '';
  const closing = (mark, text = '') => mark.type.name === 'link' ? `](${mark.attrs.href.replace(/\(/g, '%28').replace(/\)/g, '%29')})` : mark.type.name === 'code' ? (/^`|`$|^ .* $/.test(text) && text.trim() ? ' ' : '') + fenceFor(text, 1) : tokens[mark.type.name] || '';
  const writeText = (text, pos, literal = false, linePrefix = '') => {
    // URLs and custom emoji are tokens in the existing parser. Escaping their
    // underscores would change the URL or break a saved emoji on another device.
    const atomic = new Set();
    if (!literal) for (const match of text.matchAll(/(?:https?:\/\/|mailto:)[^\s<>]+|:(?:hots|takt)_[a-z]+_[a-z]+:/gi)) {
      for (let index = match.index; index < match.index + match[0].length; index++) atomic.add(index);
    }
    for (let index = 0; index < text.length; index++) {
      at(pos + index);
      const char = text[index];
      wire += !literal && !atomic.has(index) && /[\\[\]*_~|`>]/.test(char) ? `\\${char}` : char;
      if (char === '\n') wire += linePrefix;
      plain += char;
    }
    at(pos + text.length);
  };
  const block = (node, pos, prefix = '') => {
    if (node.type.name === 'blockquote') {
      let first = true;
      node.forEach((child, offset) => {if (!first) {wire += '\n'; plain += '\n';} first = false; block(child, pos + 1 + offset, `${prefix}> `);}); return;
    }
    wire += prefix;
    if (node.type.name === 'code_block') {
      const fence = fenceFor(node.textContent, 3); wire += `${fence}\n${prefix}`;
      writeText(node.textContent, pos + 1, true, prefix); wire += `\n${prefix}${fence}`; return;
    }
    let active = [], offset = 0;
    at(pos + 1);
    node.forEach(child => {
      const desired = child.marks;
      let common = 0;
      while (common < active.length && common < desired.length && active[common].mark.eq(desired[common])) common++;
      for (let index = active.length - 1; index >= common; index--) wire += closing(active[index].mark, active[index].text);
      active = active.slice(0, common);
      for (let index = common; index < desired.length; index++) {
        // Code excludes every other mark and PM coalesces adjacent text nodes.
        const entry = {mark: desired[index], text: child.text || ''};
        active.push(entry); wire += opening(entry.mark, entry.text);
      }
      const childPos = pos + 1 + offset;
      if (child.isText) writeText(child.text, childPos, desired.some(mark => mark.type.name === 'code'));
      else if (child.type.name === 'emoji') {at(childPos); wire += child.attrs.token; plain += child.attrs.token; at(childPos + 1);}
      else if (child.type.name === 'hard_break') {at(childPos); wire += `\n${prefix}`; plain += '\n'; at(childPos + 1);}
      offset += child.nodeSize;
    });
    for (let index = active.length - 1; index >= 0; index--) wire += closing(active[index].mark, active[index].text);
  };
  doc.forEach((node, offset, index) => {if (index) {wire += '\n'; plain += '\n';} block(node, offset);});
  const entries = [...positions.values()].sort((a, b) => a.pos - b.pos);
  return {wire, plain, entries, positions};
}
const upgraded = new WeakMap();
const liveEditors = new Set();
const releaseTree = root => {
  for (const host of liveEditors) if (host === root || root?.contains?.(host)) host.richEditor.destroy();
};
// Cached conversations deliberately live in DocumentFragments. A detached
// form that was cancelled or replaced has no such owner and must release the
// document listeners installed by ProseMirror after the DOM batch completes.
const editorLifecycle = new MutationObserver(() => {
  for (const host of liveEditors) {
    if (!host.isConnected && host.getRootNode().nodeType !== Node.DOCUMENT_FRAGMENT_NODE) host.richEditor.destroy();
  }
});
editorLifecycle.observe(document, {childList: true, subtree: true});
function upgrade(textarea) {
  if (!textarea || textarea.isRich) return textarea;
  if (upgraded.has(textarea)) return upgraded.get(textarea);
  const initialValue = textarea.value, host = document.createElement('div');
  for (const attribute of textarea.attributes) if (!['rows', 'cols', 'maxlength', 'readonly', 'disabled', 'value'].includes(attribute.name)) host.setAttribute(attribute.name, attribute.value);
  host.classList.add('takt-rich-editor'); host.dataset.richEditor = '';
  host.setAttribute('role', 'textbox'); host.setAttribute('aria-multiline', 'true');
  host.removeAttribute('name'); host.spellcheck = textarea.spellcheck;
  textarea.replaceWith(host);
  let disabled = textarea.disabled, readOnly = textarea.readOnly, snapshot, destroyed = false, ownerKey = null;
  const mobile = () => window.matchMedia('(pointer: coarse), (hover: none)').matches;
  const bindings = {...baseKeymap,
    'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo,
    'Shift-Enter': (state, dispatch) => {if (dispatch) dispatch(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView()); return true;},
    Enter: (state, dispatch, view) => mobile() && chainCommands(newlineInCode, splitBlock)(state, dispatch, view),
  };
  const plugins = [history(), keymap(bindings)];
  let view;
  const notify = () => {host.dispatchEvent(new Event('input', {bubbles: true}));};
  view = new EditorView({mount: host}, {
    state: EditorState.create({schema, doc: fromWire(initialValue), plugins}),
    editable: () => !disabled && !readOnly,
    attributes: {'data-rich-editor': '', class: host.className, role: 'textbox', 'aria-multiline': 'true', spellcheck: String(textarea.spellcheck)},
    handleScrollToSelection({state}) {
      // The composer scrolls independently of the timeline. Appending text
      // only needs its bottom edge, not caret geometry in every ancestor.
      if (!host.hasAttribute('data-message-input') || !state.selection.empty
          || state.selection.head !== state.doc.content.size - 1
          || host.scrollWidth > host.clientWidth) return false;
      const end = host.scrollHeight - host.clientHeight;
      if (end > 0 && Math.abs(host.scrollTop - end) > 1) host.scrollTop = end;
      return true;
    },
    dispatchTransaction(tr) {
      const before = view.state; view.updateState(before.apply(tr));
      if (tr.docChanged) {snapshot = undefined; syncEmpty(); notify();}
      else if (tr.selectionSet) host.dispatchEvent(new Event('select', {bubbles: true}));
    },
    handleDOMEvents: {
      dragstart: (_view, event) => {
        if (!event.target.closest?.('img[data-takt-emoji]')) return false;
        event.preventDefault(); return true;
      },
      click: (_view, event) => {if (event.target.closest('a')) event.preventDefault(); return false;},
    },
    // Images/files stay in the attachment pipeline; browser HTML is parsed by
    // the restricted schema, so scripts, handlers and arbitrary styles vanish.
    transformPastedHTML: html => clipboardContainer(html).innerHTML,
    handlePaste: (_view, event, parsedSlice) => {
      if (disabled || readOnly) return true;
      if (event.clipboardData?.files?.length) return true;
      const clipboard = event.clipboardData;
      if (!clipboard) return false;
      const html = clipboard.getData('text/html'), text = clipboard.getData('text/plain');
      if (html && !view.state.selection.$from.parent.type.spec.code) {
        // ProseMirror's supplied slice already respects Ctrl+Shift+V and
        // inherited marks; do not reintroduce formatting from HTML in plain mode.
        view.dispatch(view.state.tr.replaceSelection(clipboardSlice(html, text, parsedSlice)).scrollIntoView());
        return true;
      }
      return replacePlain(text);
    },
    clipboardTextSerializer: slice => slice.content.textBetween(0, slice.content.size, '\n', node => node.attrs.token || '\n'),
    handleDrop: (_view, event) => Boolean(event.dataTransfer?.files?.length),
  });
  const data = () => snapshot || (snapshot = serialize(view.state.doc));
  const point = (value, key = 'raw', bias = 1) => {
    value = Math.max(0, Number(value) || 0);
    if (data().direct) return 1 + Math.min(data().wire.length, bias > 0 ? Math.round(value) : Math.ceil(value - 0.5));
    const entries = data().entries;
    let best = entries[0], distance = Infinity;
    for (const entry of entries) {
      const next = key === 'raw' && value >= entry.rawMin && value <= entry.raw ? 0 : Math.min(Math.abs(entry[key] - value), key === 'raw' ? Math.abs(entry.rawMin - value) : Infinity);
      if (next < distance || (next === distance && (bias > 0 ? entry.pos > best.pos : entry.pos < best.pos))) {best = entry; distance = next;}
    }
    return best?.pos ?? 1;
  };
  const offset = (pos, key = 'raw', end = false) => data().direct ? Math.max(0, Math.min(pos - 1, data().wire.length)) : data().positions.get(pos)?.[key === 'raw' && end ? 'rawMin' : key] ?? data().entries.reduce((last, entry) => entry.pos <= pos ? entry[key] : last, 0);
  const setSelection = (start, end = start, direction = 'none') => {
    const from = point(start, 'raw', 1), to = point(end, 'raw', -1);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, direction === 'backward' ? to : from, direction === 'backward' ? from : to)).setMeta('addToHistory', false));
  };
  const syncEmpty = () => {
    const empty = String(!view.state.doc.firstChild?.firstChild && !view.state.doc.textContent);
    if (host.dataset.empty !== empty) host.dataset.empty = empty;
  };
  const replacePlain = (text, start = host.selectionStart, end = host.selectionEnd, mode = 'end') => {
    if (disabled || readOnly) return false;
    const from = point(start, 'raw', 1), to = point(end, 'raw', -1);
    const old = view.state, marks = old.storedMarks || old.doc.resolve(Math.min(from, to)).marks();
    const normalized = normalizedClipboardText(text);
    const code = old.doc.resolve(Math.min(from, to)).parent.type.spec.code
      && old.doc.resolve(Math.min(from, to)).sameParent(old.doc.resolve(Math.max(from, to)));
    const lines = normalized.split('\n'), nodes = [];
    if (code && normalized) nodes.push(schema.text(normalized));
    for (let index = 0; index < lines.length; index++) {
      if (code) break;
      if (index) nodes.push(schema.nodes.hard_break.create());
      nodes.push(...plainInline(lines[index], marks));
    }
    let tr = old.tr.replaceWith(Math.min(from, to), Math.max(from, to), Fragment.fromArray(nodes));
    const finish = tr.mapping.map(Math.max(from, to));
    if (mode === 'select') tr.setSelection(TextSelection.create(tr.doc, Math.min(from, to), finish));
    else if (mode === 'start') tr.setSelection(TextSelection.create(tr.doc, Math.min(from, to)));
    else tr.setSelection(TextSelection.create(tr.doc, finish));
    view.dispatch(tr.scrollIntoView()); return true;
  };
  const rangeDOM = (from, to) => {
    const left = view.domAtPos(from, 1), right = view.domAtPos(to, -1), range = document.createRange();
    try {range.setStart(left.node, left.offset); range.setEnd(right.node, right.offset); return range;} catch {return null;}
  };
  const selectedText = () => view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '\n', node => node.attrs.token || '\n');
  const applyFormat = (kind, href = '') => {
    if (disabled || readOnly || view.composing) return false;
    const state = view.state;
    if (state.selection.empty && kind !== 'clear') return false;
    const dispatch = tr => view.dispatch(closeHistory(tr));
    let result = false;
    if (kind === 'link') {
      const url = safeLink(href); if (!url) return false;
      dispatch(state.tr.addMark(state.selection.from, state.selection.to, schema.marks.link.create({href: url}))); result = true;
    } else if (kind === 'clear') {
      let tr = state.tr.removeMark(state.selection.from, state.selection.to);
      dispatch(tr); result = true;
      if (view.state.selection.$from.parent.type === schema.nodes.code_block) setBlockType(schema.nodes.paragraph)(view.state, dispatch);
      if (view.state.selection.$from.depth > 1 && view.state.selection.$from.node(1).type === schema.nodes.blockquote) lift(view.state, dispatch);
    } else if (kind === 'quote') {
      result = view.state.selection.$from.depth > 1 && view.state.selection.$from.node(1).type === schema.nodes.blockquote
        ? lift(state, dispatch) : wrapIn(schema.nodes.blockquote)(state, dispatch);
    } else if (kind === 'pre') result = setBlockType(state.selection.$from.parent.type === schema.nodes.code_block ? schema.nodes.paragraph : schema.nodes.code_block)(state, dispatch);
    else if (schema.marks[kind]) result = toggleMark(schema.marks[kind])(state, dispatch);
    if (result) view.focus(); return result;
  };
  Object.defineProperties(host, {
    isRich: {value: true},
    value: {configurable: true, get: () => data().wire, set: value => {
      value = String(value ?? '');
      if (value && value === data().wire) return;
      const doc = fromWire(value);
      // A sent message or another chat must never be resurrected by Undo.
      view.updateState(EditorState.create({schema, doc, plugins, selection: TextSelection.atEnd(doc)})); snapshot = undefined; syncEmpty();
    }},
    plainValue: {get: () => data().plain},
    selectionStart: {get: () => offset(view.state.selection.from)},
    selectionEnd: {get: () => offset(view.state.selection.to, 'raw', !view.state.selection.empty)},
    selectionDirection: {get: () => view.state.selection.anchor > view.state.selection.head ? 'backward' : 'forward'},
    plainSelectionStart: {get: () => offset(view.state.selection.from, 'plain')},
    plainSelectionEnd: {get: () => offset(view.state.selection.to, 'plain')},
    disabled: {get: () => disabled, set: value => {disabled = Boolean(value); host.setAttribute('aria-disabled', String(disabled)); view.setProps({editable: () => !disabled && !readOnly});}},
    readOnly: {get: () => readOnly, set: value => {readOnly = Boolean(value); view.setProps({editable: () => !disabled && !readOnly});}},
    placeholder: {get: () => host.getAttribute('data-placeholder') || '', set: value => host.setAttribute('data-placeholder', String(value || ''))},
    form: {get: () => host.closest('form')},
  });
  host.setSelectionRange = setSelection;
  host.setRangeText = replacePlain;
  host.select = () => setSelection(0, data().wire.length);
  host.domRanges = (start, end) => {
    const from = point(start, 'plain', 1), to = point(end, 'plain', -1), ranges = [];
    view.state.doc.nodesBetween(from, Math.max(from, to), (node, pos) => {
      if (!node.isText || node.marks.some(mark => mark.type === schema.marks.code) || view.state.doc.resolve(pos).parent.type === schema.nodes.code_block) return;
      const range = rangeDOM(Math.max(pos, from), Math.min(pos + node.nodeSize, to)); if (range) ranges.push(range);
    }); return ranges;
  };
  host.richEditor = {
    setOwner: key => {
      if (destroyed) return false;
      key = String(key ?? '');
      if (ownerKey === key) return false;
      ownerKey = key;
      // Identical draft text can belong to another chat or account. Start a
      // fresh history even when the value setter correctly keeps the same DOM.
      const state = view.state;
      view.updateState(EditorState.create({schema, doc: state.doc, plugins, selection: state.selection, storedMarks: state.storedMarks}));
      return true;
    },
    applyFormat, undo: () => undo(view.state, view.dispatch), redo: () => redo(view.state, view.dispatch),
    insertText: text => replacePlain(text), deleteSelection: () => replacePlain(''), selectedText,
    selectionRect: () => {
      const range = rangeDOM(view.state.selection.from, view.state.selection.to), rect = range?.getBoundingClientRect();
      return rect?.height ? rect : view.coordsAtPos(view.state.selection.from);
    },
    pasteHTML: (html, plainText) => {
      if (disabled || readOnly) return false;
      if (view.state.selection.$from.parent.type.spec.code && typeof plainText === 'string') return replacePlain(plainText);
      view.dispatch(view.state.tr.replaceSelection(clipboardSlice(html, plainText)).scrollIntoView()); return true;
    },
    get destroyed() {return destroyed;},
    destroy: () => {if (!destroyed) {destroyed = true; liveEditors.delete(host); view.destroy();}},
  };
  liveEditors.add(host);
  host.placeholder = textarea.placeholder; syncEmpty(); upgraded.set(textarea, host);
  return host;
}
window.TaktRichEditor = Object.freeze({upgrade, releaseTree});
for (const input of document.querySelectorAll('textarea[data-message-input]')) upgrade(input);
