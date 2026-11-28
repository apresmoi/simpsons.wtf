import { timeSelection } from './selection.mjs';
// Composition coordinates are independent of each video's source timestamps.
export function timelineLayout(clips) {
  let time = 0;
  const rows = new Map();
  const items = clips.map((clip, index) => {
    const duration = clip.end - clip.start;
    const video = clip.type === 'pause' ? '__pause' : clip.videoId || '__demo';
    if (!rows.has(video)) rows.set(video, rows.size);
    const item = {clip, index, video, row: rows.get(video), time, duration};
    time += duration;
    return item;
  });
  return {items, rows: [...rows.keys()], duration: time};
}
export function trimEdge(clip, edge, delta) {
  const start = edge === 'start' ? Math.max(0, Math.min(clip.end - .04, clip.start + delta)) : clip.start;
  const end = edge === 'end' ? Math.max(start + .04, clip.end + delta) : clip.end;
  return {start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000,
    srcStart: clip.srcStart, srcEnd: clip.srcEnd};
}
export function mountAdvanced({root, button, state, seek, trim, reset, audition, stop, isAudition, setSelection}) {
  let scale = 160, selected = null, layout, cancelDrag = null;
  const waves = new Map();
  const el = (tag, cls, text) => {const n = document.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n;};
  root.innerHTML = `<div class="adv-toolbar"><strong>Timeline</strong><button id="advClearRange" class="btn small" type="button" hidden>Clear selection</button><span id="advRangeLabel" class="adv-hint"></span><span class="adv-hint">Drag on the ruler to select a range</span><div class="adv-zoom"><button type="button" id="advZoomOut" aria-label="Zoom out">−</button><label>Zoom <input id="advZoom" type="range" min="40" max="1600" value="160"></label><button type="button" id="advZoomIn" aria-label="Zoom in">+</button><button type="button" id="advFit">Fit</button></div></div><div class="adv-scroll"><div class="adv-board"></div></div><div class="adv-inspector"><span>Select a clip to trim it or preview the transition.</span></div>`;
  const board = root.querySelector('.adv-board'), inspector = root.querySelector('.adv-inspector');
  function wave(canvas, video, start, end) {
    const draw = data => {
      if (!canvas.isConnected) return;
      const width = Math.max(1, Math.min(4000, Math.round(canvas.getBoundingClientRect().width)));
      canvas.width = width; canvas.height = 40;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#ffd521';
      for (let x = 0; x < width; x++) {
        const a = Math.max(0, Math.floor((start + x / width * (end - start)) * 100));
        const b = Math.min(data.length, Math.max(a + 1, Math.ceil((start + (x + 1) / width * (end - start)) * 100)));
        let peak = 0; for (let i = a; i < b; i++) peak = Math.max(peak, data[i]);
        const h = peak / 255 * 38; ctx.fillRect(x, (40 - h) / 2, 1, Math.max(1, h));
      }
    };
    if (!/^[\w-]{11}$/.test(video)) return;
    if (!waves.has(video)) waves.set(video, fetch(`waveforms/${video}.bin`).then(r => {if (!r.ok) throw Error(); return r.arrayBuffer();}).then(b => new Uint8Array(b)).catch(() => null));
    waves.get(video).then(data => {if (data) draw(data); else canvas.title = 'Onda no disponible para este video';});
  }
  function select(item) {selected = item.clip.key; seek(item.time); render();}
  function handle(node, item, edge) {
    node.onpointerdown = event => {
      event.preventDefault(); event.stopPropagation(); stop();
      cancelDrag?.();
      const origin = event.clientX, clip = item.clip, dragScale = scale;
      let value = trimEdge(clip, edge, 0), moved = false;
      const block = node.parentElement;
      const anchor = 120 + item.time * dragScale;
      const ghost = el('div', 'adv-trim-ghost');
      ghost.style.top = `${42 + item.row * 84}px`;
      const canvas = el('canvas', 'adv-trim-wave');
      const leftMask = el('div', 'adv-trim-mask');
      const rightMask = el('div', 'adv-trim-mask');
      const selection = el('div', 'adv-trim-selection');
      const readout = el('span', 'adv-trim-readout');
      ghost.append(canvas, leftMask, rightMask, selection, readout);
      board.append(ghost); block.classList.add('trimming');
      // Source seconds stay pinned to composition pixels throughout the gesture.
      // Only the selection changes. Neighboring clips ripple on pointer release.
      let contextStart, contextEnd;
      const preview = () => {
        if (contextStart === undefined || value.start < contextStart || value.end > contextEnd) {
          contextStart = Math.max(0, Math.min(clip.start, value.start) - 1);
          contextEnd = Math.max(clip.end, value.end) + 1;
          ghost.style.left = `${anchor + (contextStart - clip.start) * dragScale}px`;
          ghost.style.width = `${(contextEnd - contextStart) * dragScale}px`;
          wave(canvas, clip.videoId, contextStart, contextEnd);
        }
        const left = (value.start - contextStart) * dragScale;
        const right = (value.end - contextStart) * dragScale;
        selection.style.left = `${left}px`;
        selection.style.width = `${right - left}px`;
        leftMask.style.cssText = `left:0;width:${Math.max(0, left)}px`;
        rightMask.style.cssText = `left:${right}px;right:0`;
        readout.style.left = `${edge === 'start' ? left : right}px`;
        readout.textContent = `${value[edge].toFixed(3)} s · ${(value.end - value.start).toFixed(3)} s`;
      };
      const cleanup = () => {
        node.onpointermove = node.onpointerup = node.onpointercancel = node.onlostpointercapture = null;
        document.removeEventListener('keydown', escape);
        ghost.remove(); block.classList.remove('trimming'); cancelDrag = null;
        if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
      };
      const cancel = () => {cleanup(); render();};
      const escape = e => {if (e.key === 'Escape') {e.preventDefault(); cancel();}};
      cancelDrag = cancel; document.addEventListener('keydown', escape);
      node.setPointerCapture(event.pointerId); preview();
      node.onpointermove = e => {
        moved ||= Math.abs(e.clientX - origin) > 2;
        value = trimEdge(clip, edge, (e.clientX - origin) / dragScale);
        preview();
      };
      node.onpointerup = () => {cleanup(); if (moved) {selected = clip.key; trim(clip, value);} else select(item);};
      node.onpointercancel = node.onlostpointercapture = cancel;
    };
    node.onclick = e => e.stopPropagation();
    node.onkeydown = e => {if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {e.preventDefault(); selected = item.clip.key; trim(item.clip, trimEdge(item.clip, edge, (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? .1 : .01))); board.querySelector(`.adv-clip.selected .adv-grip.${edge}`)?.focus();}};
  }
  function renderInspector() {
    inspector.replaceChildren();
    const item = layout.items.find(i => i.clip.key === selected);
    if (!item || item.clip.type === 'pause') {inspector.append(el('span', 'adv-hint', 'Select a clip. Changes are saved in the link.')); return;}
    const c = item.clip;
    inspector.append(el('strong', 'adv-selected', c.text || 'Action'));
    for (const edge of ['start', 'end']) {
      const label = el('label', '', edge === 'start' ? 'Start' : 'End');
      const input = el('input', ''); input.type = 'number'; input.step = '.01'; input.min = '0'; input.value = c[edge].toFixed(3);
      input.setAttribute('aria-label', edge === 'start' ? 'Clip start' : 'Clip end');
      input.onchange = () => {if (!Number.isFinite(input.valueAsNumber)) return; trim(c, trimEdge(c, edge, input.valueAsNumber - c[edge]));};
      label.append(input); inspector.append(label);
    }
    const listen = el('button', 'btn small', isAudition() ? '■ Stop loop' : '↻ Preview transition');
    listen.dataset.audition = ''; listen.type = 'button'; listen.onclick = () => {if (isAudition()) {stop();} else {audition(item.index);} renderInspector();};
    const undo = el('button', 'btn ghost small', 'Reset'); undo.type = 'button'; undo.onclick = () => {reset(c);};
    inspector.append(listen, undo);
  }
  function render() {
    if (root.hidden || cancelDrag) return;
    layout = timelineLayout(state().comp?.clips || []);
    board.replaceChildren();
    const width = Math.max(root.clientWidth - 120, layout.duration * scale + 40);
    board.style.width = `${width + 120}px`; board.style.height = `${36 + layout.rows.length * 84}px`;
    const ruler = el('div', 'adv-ruler'); ruler.style.width = `${width}px`;
    const interval = scale >= 400 ? .25 : scale >= 150 ? .5 : 1;
    for (let t = 0; t <= layout.duration; t += interval) {const tick = el('span', '', `${t.toFixed(interval < 1 ? 2 : 0)}s`); tick.style.left = `${t * scale}px`; ruler.append(tick);}
    ruler.title = 'Drag to select; click to move the playhead';
    ruler.onpointerdown = event => {
      if (event.button !== 0) return;
      event.preventDefault(); stop();
      const x = event.clientX, bounds = ruler.getBoundingClientRect();
      const at = clientX => Math.max(0, Math.min(layout.duration, (clientX - bounds.left) / scale));
      const start = at(x); let selection = null;
      ruler.setPointerCapture(event.pointerId);
      const previous = state().selection;
      const overlay = board.querySelector('.adv-range');
      const preview = range => {
        overlay.hidden = !range;
        if (range) {overlay.style.left = `${120 + range.start * scale}px`; overlay.style.width = `${(range.end - range.start) * scale}px`;}
      };
      const cleanup = () => {ruler.onpointermove = ruler.onpointerup = ruler.onpointercancel = null; cancelDrag = null; document.removeEventListener('keydown', escape); if (ruler.hasPointerCapture(event.pointerId)) ruler.releasePointerCapture(event.pointerId);};
      const cancel = () => {cleanup(); preview(previous);};
      const escape = e => {if (e.key === 'Escape') {e.preventDefault(); cancel();}};
      cancelDrag = cancel; document.addEventListener('keydown', escape);
      ruler.onpointermove = e => {selection = timeSelection(start, at(e.clientX), layout.duration); preview(selection);};
      ruler.onpointerup = e => {const dragged = Math.abs(e.clientX - x) > 3; cleanup(); setSelection(dragged ? timeSelection(start, at(e.clientX), layout.duration) : null); if (!dragged) seek(start); render();};
      ruler.onpointercancel = cancel;
    }; board.append(ruler);
    layout.rows.forEach((video, row) => {
      const label = el('div', 'adv-label'); label.style.top = `${36 + row * 84}px`;
      if (/^[\w-]{11}$/.test(video)) {const img = el('img', ''); img.src = `https://i.ytimg.com/vi/${video}/default.jpg`; img.alt = ''; label.append(img);}
      label.append(el('span', '', video === '__pause' ? 'Pauses' : `Video ${row + 1}`)); label.title = video; board.append(label);
      const track = el('div', 'adv-track'); track.style.cssText = `top:${36 + row * 84}px;width:${width}px`;
      track.onclick = e => seek((e.clientX - track.getBoundingClientRect().left) / scale); board.append(track);
    });
    layout.items.forEach(item => {
      const c = item.clip, block = el('div', 'adv-clip' + (selected === c.key ? ' selected' : '') + (c.type === 'pause' ? ' silent' : ''));
      block.style.cssText = `left:${120 + item.time * scale}px;top:${42 + item.row * 84}px;width:${Math.max(2, item.duration * scale)}px`;
      block.tabIndex = 0; block.setAttribute('role', 'button'); block.setAttribute('aria-label', `${c.text || c.type}, ${item.time.toFixed(2)} segundos`);
      block.title = `${c.text || c.type}\n${c.videoId || ''} · ${c.start.toFixed(3)} → ${c.end.toFixed(3)} s`;
      block.append(el('span', 'adv-words', c.text || (c.type === 'pause' ? 'Silence' : 'Action')));
      const canvas = el('canvas', 'adv-wave'); block.append(canvas);
      block.onclick = () => select(item); block.onkeydown = e => {if (e.target === block && (e.key === 'Enter' || e.key === ' ')) {e.preventDefault(); select(item);}};
      if (c.type !== 'pause') for (const edge of ['start', 'end']) {const grip = el('button', `adv-grip ${edge}`, ''); grip.type = 'button'; grip.setAttribute('aria-label', `${edge === 'start' ? 'Trim start' : 'Trim end'}: ${c.text || 'action'}`); handle(grip, item, edge); block.append(grip);}
      board.append(block); if (c.type !== 'pause') wave(canvas, c.videoId, c.start, c.end);
    });
    const range = state().selection;
    const overlay = el('div', 'adv-range'); overlay.hidden = !range;
    if (range) {overlay.style.left = `${120 + range.start * scale}px`; overlay.style.width = `${(range.end - range.start) * scale}px`;}
    board.append(overlay);
    root.querySelector('#advClearRange').hidden = !range;
    root.querySelector('#advRangeLabel').textContent = range ? `${range.start.toFixed(2)}–${range.end.toFixed(2)} s · Play plays the selection` : '';
    const cursor = el('div', 'adv-cursor'); board.append(cursor); update(); renderInspector();
  }
  function update() {const listen = inspector.querySelector('[data-audition]'); if (listen) listen.textContent = isAudition() ? '■ Stop loop' : '↻ Preview transition'; const cursor = board.querySelector('.adv-cursor'); if (cursor) cursor.style.left = `${120 + state().t * scale}px`;}
  root.querySelector('#advClearRange').onclick = () => {setSelection(null); render();};
  button.onclick = () => {cancelDrag?.(); root.hidden = !root.hidden; button.setAttribute('aria-expanded', String(!root.hidden)); if (root.hidden) {stop();} else render();};
  const scroll = root.querySelector('.adv-scroll');
  function zoomTo(next, anchor = scroll.clientWidth / 2) {
    if (cancelDrag) return;
    const time = (scroll.scrollLeft + anchor - 120) / scale;
    scale = Math.max(40, Math.min(1600, next));
    root.querySelector('#advZoom').value = scale;
    render(); scroll.scrollLeft = Math.max(0, 120 + time * scale - anchor);
  }
  root.querySelector('#advZoom').oninput = e => zoomTo(Number(e.target.value));
  root.querySelector('#advZoomIn').onclick = () => zoomTo(scale * 1.5);
  root.querySelector('#advZoomOut').onclick = () => zoomTo(scale / 1.5);
  root.querySelector('#advFit').onclick = () => {zoomTo((scroll.clientWidth - 160) / Math.max(.1, layout.duration), 120); scroll.scrollLeft = 0;};
  scroll.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault(); zoomTo(scale * Math.exp(-e.deltaY * .006), e.clientX - scroll.getBoundingClientRect().left);
  }, {passive:false});
  const observer = new ResizeObserver(() => {if (!root.hidden) render();}); observer.observe(root);
  return {render, update, destroy() {cancelDrag?.(); observer.disconnect(); button.onclick = null; root.replaceChildren();}};
}
