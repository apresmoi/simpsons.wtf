import { buildPredictor, predictWords, completeWord } from './predictor.mjs';
const cache = new WeakMap();
let popup, active = null, serial = 0;
function hide() {
  if (active) { active.ta.setAttribute('aria-expanded', 'false'); active.ta.removeAttribute('aria-activedescendant'); }
  active = null;
  if (popup) popup.hidden = true;
}
function paint() {
  const { ta, result, index } = active;
  popup.replaceChildren(...result.suggestions.map((item, i) => {
    const button = document.createElement('button');
    button.type = 'button'; button.tabIndex = -1; button.role = 'option'; button.id = `word-option-${i}`;
    button.setAttribute('aria-selected', String(i === index)); button.textContent = item.word;
    button.addEventListener('pointerdown', ev => { ev.preventDefault(); accept(i); });
    return button;
  }));
  ta.setAttribute('aria-expanded', 'true'); ta.setAttribute('aria-activedescendant', `word-option-${index}`);
  popup.hidden = false;
  const rect = ta.getBoundingClientRect(), width = Math.min(240, innerWidth - 24);
  popup.style.width = width + 'px'; popup.style.left = Math.max(12, Math.min(rect.left, innerWidth - width - 12)) + 'px';
  const viewportBottom = window.visualViewport ? visualViewport.offsetTop + visualViewport.height : innerHeight;
  popup.style.top = (rect.bottom + popup.offsetHeight + 8 < viewportBottom ? rect.bottom + 4 : Math.max(8, rect.top - popup.offsetHeight - 4)) + 'px';
}
function accept(index) {
  if (!active) return;
  const { ta, result } = active, word = result.suggestions[index].word;
  const next = completeWord(ta.value, result, word);
  hide(); ta.value = next.text; ta.setSelectionRange(next.cursor, next.cursor);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
export function attachSuggestions(ta, getData) {
  if (!popup) {
    popup = document.createElement('div'); popup.id = 'word-suggestions'; popup.className = 'word-suggestions'; popup.role = 'listbox'; popup.setAttribute('aria-label', 'Available words'); popup.hidden = true; document.body.append(popup);
    const reposition = () => requestAnimationFrame(() => {
      if (!active) return;
      const rect = active.ta.getBoundingClientRect();
      if (!active.ta.isConnected || rect.bottom < 0 || rect.top > innerHeight) hide();
      else paint();
    });
    window.addEventListener('resize', reposition); document.addEventListener('scroll', reposition, true);
    window.visualViewport?.addEventListener('resize', reposition);
  }
  const controller = new AbortController();
  const listen = (type, handler, capture = false) => ta.addEventListener(type, handler, {signal:controller.signal, capture});
  let composing = false;
  ta.dataset.predictor = String(++serial); ta.setAttribute('aria-autocomplete', 'list'); ta.setAttribute('aria-controls', popup.id); ta.setAttribute('aria-expanded', 'false');
  const update = () => {
    if (document.activeElement !== ta || composing || ta.selectionStart !== ta.selectionEnd) { if (active?.ta === ta) hide(); return; }
    const { segments, character } = getData();
    let model = cache.get(segments); if (!model) { model = buildPredictor(segments); cache.set(segments, model); }
    const result = predictWords(model, character, ta.value, ta.selectionStart);
    hide(); if (!result.suggestions.length) return;
    active = { ta, result, index: 0 }; paint();
  };
  listen('input', update); listen('focus', update); listen('click', update);
  listen('blur', () => { if (active?.ta === ta) hide(); });
  listen('compositionstart', () => { composing = true; hide(); });
  listen('compositionend', () => { composing = false; update(); });
  listen('keydown', ev => {
    if (ev.isComposing || composing || active?.ta !== ta) return;
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); hide(); }
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); active.index = (active.index + (ev.key === 'ArrowDown' ? 1 : -1) + active.result.suggestions.length) % active.result.suggestions.length; paint(); }
    else if (ev.key === 'Tab' || ev.key === 'Enter') { ev.preventDefault(); accept(active.index); }
  }, true);
  listen('keyup', ev => { if (['ArrowLeft','ArrowRight','Home','End'].includes(ev.key)) update(); });
  return () => {controller.abort(); if (active?.ta === ta) hide();};
}
