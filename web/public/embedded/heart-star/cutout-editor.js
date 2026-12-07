(() => {
  'use strict';

  function paintImageInBrush(ctx, widthPx, heightPx, image, points, brushWidth, composite) {
    if (!image || !points.length) return;
    const radius = Math.max(0.5, brushWidth / 2);
    ctx.save();
    ctx.beginPath();
    for (const point of points) {
      ctx.moveTo(point.x + radius, point.y);
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    }
    for (let i = 1; i < points.length; i++) {
      const from = points[i - 1], to = points[i];
      const dx = to.x - from.x, dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      const nx = -dy / length * radius, ny = dx / length * radius;
      ctx.moveTo(from.x + nx, from.y + ny);
      ctx.lineTo(to.x + nx, to.y + ny);
      ctx.lineTo(to.x - nx, to.y - ny);
      ctx.lineTo(from.x - nx, from.y - ny);
      ctx.closePath();
    }
    ctx.clip();
    ctx.globalCompositeOperation = composite;
    ctx.drawImage(image, 0, 0, widthPx, heightPx);
    ctx.restore();
  }

  function paintEraseShape(ctx, points, brushWidth) {
    if (!points.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = '#000';
    ctx.fillStyle = '#000';
    ctx.lineWidth = brushWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (points.length === 1) {
      ctx.beginPath();
      ctx.arc(points[0].x, points[0].y, brushWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
      ctx.stroke();
    }
    ctx.restore();
  }

  function paintSegment(ctx, widthPx, heightPx, originalImage, mode, points, brushWidth) {
    if (mode === 'restore') paintImageInBrush(ctx, widthPx, heightPx, originalImage, points, brushWidth, 'source-over');
    else if (mode === 'revert') paintImageInBrush(ctx, widthPx, heightPx, originalImage, points, brushWidth, 'copy');
    else paintEraseShape(ctx, points, brushWidth);
  }

  function mount({ anchor, store, getBoard, getSelectedIds, replaceImage, report, blocked = () => false }) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.id = 'cutoutEditorToggle';
    toggle.className = 'btn cutout-editor-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = '手动微调抠图';

    const panel = document.createElement('section');
    panel.id = 'cutoutEditor';
    panel.className = 'cutout-editor';
    panel.setAttribute('aria-label', '手动微调抠图');
    panel.hidden = true;
    panel.innerHTML =
      '<div class="cutout-editor-controls">' +
        '<label for="cutoutEditorPhoto"><span>选择要修边的照片</span><select id="cutoutEditorPhoto"></select></label>' +
        '<div class="cutout-editor-tools" role="group" aria-label="修边工具">' +
          '<button type="button" class="btn cutout-tool" data-cutout-mode="erase" aria-pressed="true">擦除背景</button>' +
          '<button type="button" class="btn cutout-tool" data-cutout-mode="restore" aria-pressed="false">补回原图</button>' +
          '<button type="button" class="btn cutout-tool" data-cutout-mode="revert" aria-pressed="false" title="恢复抠图前的原图内容">橡皮擦</button>' +
        '</div>' +
        '<label class="cutout-brush-control" for="cutoutZoom"><span>预览缩放</span><input id="cutoutZoom" type="range" min="100" max="500" step="25" value="100"><output id="cutoutZoomValue" for="cutoutZoom">适合窗口</output></label>' +
        '<label class="cutout-brush-control" for="cutoutBrushSize"><span>画笔大小</span><input id="cutoutBrushSize" type="range" min="1" max="64" value="20"><output id="cutoutBrushValue" for="cutoutBrushSize">20 px</output></label>' +
        '<div class="cutout-editor-actions">' +
          '<button type="button" class="btn" id="cutoutUndo" disabled>撤销</button>' +
          '<button type="button" class="btn" id="cutoutRedo" disabled>重做</button>' +
          '<button type="button" class="btn" id="cutoutReset" disabled>重置本张</button>' +
        '</div>' +
      '</div>' +
      '<div class="cutout-editor-stage">' +
        '<canvas id="cutoutEditCanvas" aria-label="透明抠图修边画布"></canvas>' +
        '<div class="cutout-brush-cursor" id="cutoutBrushCursor" hidden></div>' +
      '</div>' +
      '<p class="cutout-editor-note" id="cutoutEditorStatus" role="status" aria-live="polite">擦除背景可去掉残留，补回原图可恢复误删耳朵或发丝，橡皮擦可还原抠图前原图。</p>';

    anchor.after(toggle, panel);

    const photoSelect = panel.querySelector('#cutoutEditorPhoto');
    const canvas = panel.querySelector('#cutoutEditCanvas');
    const context = canvas.getContext('2d');
    const stage = panel.querySelector('.cutout-editor-stage');
    const brushCursor = panel.querySelector('#cutoutBrushCursor');
    const zoom = panel.querySelector('#cutoutZoom');
    const zoomValue = panel.querySelector('#cutoutZoomValue');
    const brush = panel.querySelector('#cutoutBrushSize');
    const brushValue = panel.querySelector('#cutoutBrushValue');
    const undoButton = panel.querySelector('#cutoutUndo');
    const redoButton = panel.querySelector('#cutoutRedo');
    const resetButton = panel.querySelector('#cutoutReset');
    const status = panel.querySelector('#cutoutEditorStatus');
    const toolButtons = [...panel.querySelectorAll('[data-cutout-mode]')];

    const records = new WeakMap();
    const state = {
      entries: [],
      activeRecord: null,
      mode: 'erase',
      drawing: false,
      stroke: null,
    };

    function ensureRecord(image) {
      let rec = records.get(image);
      if (rec) {
        // If image was restored or replaced externally, sync base if needed
        return rec;
      }
      const storeOrig = store?.originalOf?.(image) || image;
      rec = {
        currentImage: image,
        baseImage: image,
        originalImage: storeOrig,
        strokes: [],
        redo: [],
      };
      records.set(image, rec);
      return rec;
    }

    function registerPair(resultImage, baseImage, originalImage) {
      if (!resultImage) return;
      const rec = {
        currentImage: resultImage,
        baseImage: baseImage || resultImage,
        originalImage: originalImage || baseImage || resultImage,
        strokes: [],
        redo: [],
      };
      records.set(resultImage, rec);
    }

    function collectEntries() {
      const board = getBoard();
      if (!board.ready) return [];
      const list = [], byImage = new Map();
      for (const id of board.ids) {
        const image = board.photoAt(id);
        if (!image) continue;
        if (!byImage.has(image)) {
          const entry = { image, record: ensureRecord(image), ids: [] };
          list.push(entry);
          byImage.set(image, entry);
        }
        byImage.get(image).ids.push(id);
      }
      return list;
    }

    function setStatus(msg) {
      status.textContent = msg;
    }

    function updateHistoryButtons() {
      const rec = state.activeRecord;
      const disabled = !rec || state.drawing || blocked();
      undoButton.disabled = disabled || !rec.strokes.length;
      redoButton.disabled = disabled || !rec.redo.length;
      resetButton.disabled = disabled || (!rec.strokes.length && !rec.redo.length);
    }

    function updatePreviewScale() {
      if (!canvas.width || !canvas.height) return;
      const zoomPercent = Number(zoom.value) || 100;
      const fitWidth = Math.max(1, (stage.clientWidth || 260) - 4);
      const fitHeight = Math.max(180, (typeof window !== 'undefined' ? window.innerHeight : 600) * 0.44);
      const fitScale = Math.min(fitWidth / canvas.width, fitHeight / canvas.height, 1);
      const scale = fitScale * zoomPercent / 100;
      canvas.style.width = Math.max(1, Math.round(canvas.width * scale)) + 'px';
      canvas.style.height = Math.max(1, Math.round(canvas.height * scale)) + 'px';
      stage.classList.toggle('is-zoomed', zoomPercent > 100);
      zoomValue.value = zoomPercent === 100 ? '适合窗口' : zoomPercent + '%';
      if (zoomPercent === 100) {
        stage.scrollLeft = 0;
        stage.scrollTop = 0;
      }
    }

    function repaintActive() {
      const rec = state.activeRecord;
      if (!rec || !context) return;
      const w = rec.baseImage.naturalWidth || rec.baseImage.width;
      const h = rec.baseImage.naturalHeight || rec.baseImage.height;
      if (!w || !h) return;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      context.clearRect(0, 0, w, h);
      context.drawImage(rec.baseImage, 0, 0, w, h);
      for (const stroke of rec.strokes) {
        paintSegment(context, w, h, rec.originalImage, stroke.mode, stroke.points, stroke.width);
      }
      updatePreviewScale();
    }

    function commitActive() {
      const rec = state.activeRecord;
      if (!rec || !canvas.width || !canvas.height) return;
      const oldImage = rec.currentImage;
      const out = document.createElement('canvas');
      out.width = canvas.width;
      out.height = canvas.height;
      out.getContext('2d').drawImage(canvas, 0, 0);
      rec.currentImage = out;
      records.set(out, rec);
      const rootOriginal = store?.originalOf?.(oldImage) || rec.originalImage;
      store?.remember?.(out, rootOriginal, 'cutout');
      replaceImage(oldImage, out);
    }

    function selectEntryIndex(index) {
      const entry = state.entries[index];
      if (!entry) {
        state.activeRecord = null;
        canvas.width = canvas.height = 0;
        updateHistoryButtons();
        return;
      }
      photoSelect.value = String(index);
      state.activeRecord = entry.record;
      repaintActive();
      updateHistoryButtons();
    }

    function update() {
      const entries = collectEntries();
      state.entries = entries;
      const available = entries.length > 0 && !blocked();
      toggle.disabled = !available;
      if (!entries.length && !panel.hidden) {
        panel.hidden = true;
        toggle.textContent = '手动微调抠图';
        toggle.setAttribute('aria-expanded', 'false');
        state.activeRecord = null;
      }
      if (panel.hidden) return;

      photoSelect.replaceChildren();
      entries.forEach((entry, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = `照片 ${idx + 1}（${entry.ids.length} 处使用）`;
        photoSelect.append(opt);
      });
      let activeIdx = entries.findIndex(e => e.record === state.activeRecord);
      if (activeIdx < 0) {
        const selected = new Set(getSelectedIds ? getSelectedIds() : []);
        activeIdx = entries.findIndex(e => e.ids.some(id => selected.has(id)));
        if (activeIdx < 0) activeIdx = 0;
      }
      if (!state.drawing) selectEntryIndex(activeIdx);
    }

    function pointFromEvent(event) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      return {
        x: Math.max(0, Math.min(canvas.width, (event.clientX - rect.left) * canvas.width / rect.width)),
        y: Math.max(0, Math.min(canvas.height, (event.clientY - rect.top) * canvas.height / rect.height)),
      };
    }

    function strokeWidth() {
      const rect = canvas.getBoundingClientRect();
      return Math.max(0.5, Number(brush.value) * (rect.width ? canvas.width / rect.width : 1));
    }

    function updateBrushCursor(event) {
      const rect = stage.getBoundingClientRect();
      brushCursor.style.width = Number(brush.value) + 'px';
      brushCursor.style.height = Number(brush.value) + 'px';
      brushCursor.style.left = (event.clientX - rect.left + stage.scrollLeft - stage.clientLeft) + 'px';
      brushCursor.style.top = (event.clientY - rect.top + stage.scrollTop - stage.clientTop) + 'px';
      brushCursor.hidden = false;
    }

    canvas.addEventListener('pointerdown', event => {
      if (blocked() || event.button !== 0) return;
      const rec = state.activeRecord, point = pointFromEvent(event);
      if (!rec || !point) return;
      event.preventDefault();
      canvas.setPointerCapture?.(event.pointerId);
      state.drawing = true;
      state.stroke = { mode: state.mode, width: strokeWidth(), points: [point] };
      paintSegment(context, canvas.width, canvas.height, rec.originalImage, state.stroke.mode, state.stroke.points, state.stroke.width);
      updateHistoryButtons();
    });

    canvas.addEventListener('pointermove', event => {
      updateBrushCursor(event);
      if (!state.drawing || !state.stroke || !state.activeRecord) return;
      const point = pointFromEvent(event);
      if (!point) return;
      const previous = state.stroke.points[state.stroke.points.length - 1];
      if (Math.hypot(point.x - previous.x, point.y - previous.y) < 0.5) return;
      state.stroke.points.push(point);
      paintSegment(context, canvas.width, canvas.height, state.activeRecord.originalImage, state.stroke.mode, [previous, point], state.stroke.width);
    });

    function finishStroke() {
      if (!state.drawing || !state.stroke) return;
      const rec = state.activeRecord, finished = state.stroke;
      state.drawing = false;
      state.stroke = null;
      if (rec) {
        rec.strokes.push(finished);
        rec.redo.length = 0;
        commitActive();
        const messages = { erase: '已擦除涂抹区域并同步到排版。', restore: '已补回原图细节并同步到排版。', revert: '已还原涂抹区域为原图内容。' };
        const msg = messages[finished.mode] || '修边已同步到排版。';
        setStatus(msg);
        report?.(msg);
      }
      updateHistoryButtons();
    }

    canvas.addEventListener('pointerup', finishStroke);
    canvas.addEventListener('pointercancel', finishStroke);
    canvas.addEventListener('pointerenter', updateBrushCursor);
    canvas.addEventListener('pointerleave', () => { if (!state.drawing) brushCursor.hidden = true; });

    toolButtons.forEach(btn => btn.addEventListener('click', () => {
      state.mode = btn.dataset.cutoutMode;
      toolButtons.forEach(tool => tool.setAttribute('aria-pressed', String(tool === btn)));
    }));

    photoSelect.addEventListener('change', () => selectEntryIndex(Number(photoSelect.value)));
    zoom.addEventListener('input', updatePreviewScale);
    brush.addEventListener('input', () => {
      brushValue.value = brush.value + ' px';
      brushCursor.style.width = Number(brush.value) + 'px';
      brushCursor.style.height = Number(brush.value) + 'px';
    });
    if (typeof window !== 'undefined') window.addEventListener('resize', updatePreviewScale);

    undoButton.addEventListener('click', () => {
      const rec = state.activeRecord;
      if (!rec || !rec.strokes.length || state.drawing) return;
      rec.redo.push(rec.strokes.pop());
      repaintActive();
      commitActive();
      updateHistoryButtons();
      setStatus('已撤销上一步涂抹。');
    });

    redoButton.addEventListener('click', () => {
      const rec = state.activeRecord;
      if (!rec || !rec.redo.length || state.drawing) return;
      rec.strokes.push(rec.redo.pop());
      repaintActive();
      commitActive();
      updateHistoryButtons();
      setStatus('已恢复上一步涂抹。');
    });

    resetButton.addEventListener('click', () => {
      const rec = state.activeRecord;
      if (!rec || (!rec.strokes.length && !rec.redo.length) || state.drawing) return;
      rec.strokes.length = 0;
      rec.redo.length = 0;
      repaintActive();
      commitActive();
      updateHistoryButtons();
      setStatus('已重置本张修边。');
    });

    toggle.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
      toggle.textContent = panel.hidden ? '手动微调抠图' : '收起手动微调';
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
      if (!panel.hidden) update();
    });

    function reset() {
      state.drawing = false;
      state.stroke = null;
      state.activeRecord = null;
      state.entries = [];
      panel.hidden = true;
      toggle.textContent = '手动微调抠图';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.disabled = true;
      canvas.width = canvas.height = 0;
      updateHistoryButtons();
    }

    update();
    return { update, registerPair, reset, busy: () => state.drawing };
  }

  globalThis.HeartStarCutoutEditor = { paintSegment, mount };
})();
