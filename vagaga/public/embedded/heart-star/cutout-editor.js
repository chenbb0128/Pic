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

  // Maps a cursor position on either canvas to normalized (u, v) in [0, 1] and CSS pixel offsets on both wraps.
  function computeMirrorPosition(normX, normY, displayWidth, displayHeight) {
    const u = Math.max(0, Math.min(1, normX));
    const v = Math.max(0, Math.min(1, normY));
    return {
      u,
      v,
      leftPx: u * displayWidth,
      topPx: v * displayHeight,
    };
  }

  function mount({ anchor, store, getBoard, getSelectedIds, replaceImage, report, blocked = () => false }) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.id = 'cutoutEditorToggle';
    toggle.className = 'btn cutout-editor-toggle';
    toggle.setAttribute('aria-haspopup', 'dialog');
    toggle.textContent = '手动微调抠图';
    anchor.after(toggle);

    const dialog = document.createElement('dialog');
    dialog.id = 'cutoutEditorDialog';
    dialog.className = 'cutout-dialog';
    dialog.setAttribute('aria-labelledby', 'cutoutDialogHeading');
    dialog.innerHTML =
      '<header class="cutout-dialog-head">' +
        '<div class="cutout-dialog-title">' +
          '<h2 id="cutoutDialogHeading">手动微调抠图</h2>' +
          '<span>左侧对照原图，右侧涂抹修边，蓝色与枚红光标实时镜像对应同一位置</span>' +
        '</div>' +
        '<button type="button" class="preview-tool" id="cutoutDialogClose" aria-label="关闭微调弹窗" title="关闭（不保存本次未确认修改）">✕</button>' +
      '</header>' +
      '<div class="cutout-dialog-toolbar">' +
        '<div class="cutout-toolbar-group">' +
          '<label class="cutout-toolbar-label" for="cutoutEditorPhoto">照片</label>' +
          '<select id="cutoutEditorPhoto"></select>' +
        '</div>' +
        '<div class="cutout-toolbar-group" role="group" aria-label="修边工具">' +
          '<button type="button" class="btn cutout-tool" data-cutout-mode="erase" aria-pressed="true">擦除背景</button>' +
          '<button type="button" class="btn cutout-tool" data-cutout-mode="restore" aria-pressed="false">补回原图</button>' +
          '<button type="button" class="btn cutout-tool" data-cutout-mode="revert" aria-pressed="false" title="直接还原为抠图前的原图内容">橡皮擦</button>' +
        '</div>' +
        '<label class="cutout-slider-inline" for="cutoutZoom">' +
          '<span>缩放</span>' +
          '<input id="cutoutZoom" type="range" min="100" max="500" step="25" value="100">' +
          '<output id="cutoutZoomValue" for="cutoutZoom">适合窗口</output>' +
        '</label>' +
        '<label class="cutout-slider-inline" for="cutoutBrushSize">' +
          '<span>画笔</span>' +
          '<input id="cutoutBrushSize" type="range" min="1" max="64" value="20">' +
          '<output id="cutoutBrushValue" for="cutoutBrushSize">20 px</output>' +
        '</label>' +
        '<div class="cutout-toolbar-group">' +
          '<button type="button" class="btn" id="cutoutUndo" disabled>撤销</button>' +
          '<button type="button" class="btn" id="cutoutRedo" disabled>重做</button>' +
          '<button type="button" class="btn" id="cutoutReset" disabled>重置本张</button>' +
        '</div>' +
      '</div>' +
      '<div class="cutout-dialog-workbench">' +
        '<section class="cutout-pane" aria-label="原图对照">' +
          '<div class="cutout-pane-head">' +
            '<strong>原图对照</strong>' +
            '<span class="cutout-pane-badge">蓝色虚线圈 = 当前画笔对应原图位置</span>' +
          '</div>' +
          '<div class="cutout-stage" id="cutoutOrigStage">' +
            '<div class="cutout-canvas-wrap" id="cutoutOrigWrap">' +
              '<canvas id="cutoutOrigCanvas" aria-label="抠图前原图对照画布"></canvas>' +
              '<div class="cutout-mirror-cursor" id="cutoutMirrorCursor" hidden></div>' +
            '</div>' +
          '</div>' +
        '</section>' +
        '<section class="cutout-pane" aria-label="可微调抠图画布">' +
          '<div class="cutout-pane-head">' +
            '<strong>微调画布（在此涂抹）</strong>' +
            '<span class="cutout-pane-badge is-editable">拖动鼠标擦除残留或补回发丝耳朵</span>' +
          '</div>' +
          '<div class="cutout-stage" id="cutoutEditStage">' +
            '<div class="cutout-canvas-wrap" id="cutoutEditWrap">' +
              '<canvas id="cutoutEditCanvas" aria-label="透明抠图修边画布"></canvas>' +
              '<div class="cutout-brush-cursor" id="cutoutBrushCursor" hidden></div>' +
            '</div>' +
          '</div>' +
        '</section>' +
      '</div>' +
      '<footer class="cutout-dialog-foot">' +
        '<p class="cutout-editor-note" id="cutoutEditorStatus" role="status" aria-live="polite">在右侧画布涂抹修改，左侧同步显示原图对应位置；点击“确认使用微调图片”后生效。</p>' +
        '<div class="cutout-dialog-foot-actions">' +
          '<button type="button" class="btn" id="cutoutCancel">取消</button>' +
          '<button type="button" class="btn primary" id="cutoutConfirm">确认使用微调图片</button>' +
        '</div>' +
      '</footer>';

    (document.body || document.documentElement).append(dialog);

    const closeBtn = dialog.querySelector('#cutoutDialogClose');
    const cancelBtn = dialog.querySelector('#cutoutCancel');
    const confirmBtn = dialog.querySelector('#cutoutConfirm');
    const photoSelect = dialog.querySelector('#cutoutEditorPhoto');
    const origStage = dialog.querySelector('#cutoutOrigStage');
    const editStage = dialog.querySelector('#cutoutEditStage');
    const origWrap = dialog.querySelector('#cutoutOrigWrap');
    const editWrap = dialog.querySelector('#cutoutEditWrap');
    const origCanvas = dialog.querySelector('#cutoutOrigCanvas');
    const editCanvas = dialog.querySelector('#cutoutEditCanvas');
    const origCtx = origCanvas.getContext('2d');
    const editCtx = editCanvas.getContext('2d');
    const mirrorCursor = dialog.querySelector('#cutoutMirrorCursor');
    const brushCursor = dialog.querySelector('#cutoutBrushCursor');
    const zoom = dialog.querySelector('#cutoutZoom');
    const zoomValue = dialog.querySelector('#cutoutZoomValue');
    const brush = dialog.querySelector('#cutoutBrushSize');
    const brushValue = dialog.querySelector('#cutoutBrushValue');
    const undoButton = dialog.querySelector('#cutoutUndo');
    const redoButton = dialog.querySelector('#cutoutRedo');
    const resetButton = dialog.querySelector('#cutoutReset');
    const status = dialog.querySelector('#cutoutEditorStatus');
    const toolButtons = [...dialog.querySelectorAll('[data-cutout-mode]')];

    const records = new WeakMap();
    const state = {
      open: false,
      entries: [],
      drafts: new Map(), // record -> { strokes: [...], redo: [...], dirty: false }
      activeEntry: null,
      displayW: 0,
      displayH: 0,
      mode: 'erase',
      drawing: false,
      stroke: null,
      syncingScroll: false,
    };

    function ensureRecord(image) {
      let rec = records.get(image);
      if (rec) return rec;
      const storeOrig = store?.originalOf?.(image) || image;
      rec = {
        currentImage: image,
        baseImage: image,
        originalImage: storeOrig,
        savedStrokes: [],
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
        savedStrokes: [],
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

    function activeDraft() {
      if (!state.activeEntry) return null;
      return state.drafts.get(state.activeEntry.record) || null;
    }

    function setStatus(msg) {
      status.textContent = msg;
    }

    function hideCursors() {
      brushCursor.hidden = true;
      mirrorCursor.hidden = true;
    }

    function updateHistoryButtons() {
      const draft = activeDraft();
      const disabled = !draft || state.drawing || blocked();
      undoButton.disabled = disabled || !draft.strokes.length;
      redoButton.disabled = disabled || !draft.redo.length;
      resetButton.disabled = disabled || (!draft.strokes.length && !draft.redo.length);
    }

    function updatePreviewScale() {
      if (!editCanvas.width || !editCanvas.height) return;
      const zoomPercent = Number(zoom.value) || 100;
      const stageW = Math.max(180, (editStage.clientWidth || 420) - 24);
      const stageH = Math.max(180, (editStage.clientHeight || 420) - 24);
      const fitScale = Math.min(stageW / editCanvas.width, stageH / editCanvas.height, 1);
      const scale = fitScale * zoomPercent / 100;
      const dw = Math.max(1, Math.round(editCanvas.width * scale));
      const dh = Math.max(1, Math.round(editCanvas.height * scale));
      state.displayW = dw;
      state.displayH = dh;

      for (const node of [origCanvas, editCanvas, origWrap, editWrap]) {
        node.style.width = dw + 'px';
        node.style.height = dh + 'px';
      }
      const zoomed = zoomPercent > 100;
      origStage.classList.toggle('is-zoomed', zoomed);
      editStage.classList.toggle('is-zoomed', zoomed);
      zoomValue.value = zoomPercent === 100 ? '适合窗口' : zoomPercent + '%';
      if (!zoomed) {
        origStage.scrollLeft = origStage.scrollTop = 0;
        editStage.scrollLeft = editStage.scrollTop = 0;
      }
    }

    function repaintActive() {
      const entry = state.activeEntry;
      const draft = activeDraft();
      if (!entry || !draft || !editCtx || !origCtx) return;
      const rec = entry.record;
      const w = rec.baseImage.naturalWidth || rec.baseImage.width;
      const h = rec.baseImage.naturalHeight || rec.baseImage.height;
      if (!w || !h) return;
      if (editCanvas.width !== w) editCanvas.width = w;
      if (editCanvas.height !== h) editCanvas.height = h;
      if (origCanvas.width !== w) origCanvas.width = w;
      if (origCanvas.height !== h) origCanvas.height = h;

      origCtx.clearRect(0, 0, w, h);
      origCtx.drawImage(rec.originalImage, 0, 0, w, h);

      editCtx.clearRect(0, 0, w, h);
      editCtx.drawImage(rec.baseImage, 0, 0, w, h);
      for (const stroke of draft.strokes) {
        paintSegment(editCtx, w, h, rec.originalImage, stroke.mode, stroke.points, stroke.width);
      }
      updatePreviewScale();
    }

    function selectEntryIndex(index) {
      const entry = state.entries[index];
      if (!entry) {
        state.activeEntry = null;
        editCanvas.width = editCanvas.height = 0;
        origCanvas.width = origCanvas.height = 0;
        hideCursors();
        updateHistoryButtons();
        return;
      }
      photoSelect.value = String(index);
      state.activeEntry = entry;
      if (!state.drafts.has(entry.record)) {
        state.drafts.set(entry.record, {
          strokes: entry.record.savedStrokes.map(s => ({ mode: s.mode, width: s.width, points: s.points.slice() })),
          redo: [],
          dirty: false,
        });
      }
      hideCursors();
      repaintActive();
      updateHistoryButtons();
    }

    function openModal() {
      const entries = collectEntries();
      if (!entries.length || blocked()) return;
      state.entries = entries;
      state.drafts = new Map();
      state.drawing = false;
      state.stroke = null;
      state.open = true;

      photoSelect.replaceChildren();
      entries.forEach((entry, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = `照片 ${idx + 1}（${entry.ids.length} 处使用）`;
        photoSelect.append(opt);
      });

      const selected = new Set(getSelectedIds ? getSelectedIds() : []);
      let initialIdx = entries.findIndex(e => e.ids.some(id => selected.has(id)));
      if (initialIdx < 0) initialIdx = 0;

      if (dialog.open !== true) dialog.showModal();
      zoom.value = '100';
      selectEntryIndex(initialIdx);
      // Measure stage dimensions after dialog layout settles
      requestAnimationFrame(() => updatePreviewScale());
      setStatus('在右侧画布拖动涂抹，左侧蓝色虚线圈实时指示原图对应位置；点击“确认使用微调图片”后生效。');
    }

    function closeModal(commit) {
      const entriesSnapshot = state.entries.slice();
      const draftsSnapshot = new Map(state.drafts);
      state.drawing = false;
      state.stroke = null;
      state.open = false;
      state.drafts.clear();
      state.activeEntry = null;
      hideCursors();
      if (dialog.open) dialog.close();

      if (commit) {
        let updatedCount = 0;
        for (const entry of entriesSnapshot) {
          const rec = entry.record;
          const draft = draftsSnapshot.get(rec);
          if (!draft || !draft.dirty) continue;
          const w = rec.baseImage.naturalWidth || rec.baseImage.width;
          const h = rec.baseImage.naturalHeight || rec.baseImage.height;
          if (!w || !h) continue;
          const out = document.createElement('canvas');
          out.width = w;
          out.height = h;
          const outCtx = out.getContext('2d');
          outCtx.drawImage(rec.baseImage, 0, 0, w, h);
          for (const s of draft.strokes) {
            paintSegment(outCtx, w, h, rec.originalImage, s.mode, s.points, s.width);
          }
          const oldImage = rec.currentImage;
          rec.savedStrokes = draft.strokes.map(s => ({ mode: s.mode, width: s.width, points: s.points.slice() }));
          rec.currentImage = out;
          records.set(out, rec);
          const rootOriginal = store?.originalOf?.(oldImage) || rec.originalImage;
          store?.remember?.(out, rootOriginal, 'cutout');
          replaceImage(oldImage, out);
          updatedCount++;
        }
        if (updatedCount > 0) {
          report?.(`已应用 ${updatedCount} 张照片的微调结果到当前排版。`);
        }
      }

      update();
    }

    function update() {
      const entries = collectEntries();
      toggle.disabled = !entries.length || blocked();
    }

    function syncMirroredCursors(sourceCanvas, event) {
      const rect = sourceCanvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const diameter = Number(brush.value) || 20;
      const pos = computeMirrorPosition(
        (event.clientX - rect.left) / rect.width,
        (event.clientY - rect.top) / rect.height,
        state.displayW || rect.width,
        state.displayH || rect.height
      );
      for (const cursor of [brushCursor, mirrorCursor]) {
        cursor.style.width = diameter + 'px';
        cursor.style.height = diameter + 'px';
        cursor.style.left = pos.leftPx + 'px';
        cursor.style.top = pos.topPx + 'px';
        cursor.hidden = false;
      }
    }

    function pointFromEditEvent(event) {
      const rect = editCanvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      return {
        x: Math.max(0, Math.min(editCanvas.width, (event.clientX - rect.left) * editCanvas.width / rect.width)),
        y: Math.max(0, Math.min(editCanvas.height, (event.clientY - rect.top) * editCanvas.height / rect.height)),
      };
    }

    function strokeWidth() {
      const rect = editCanvas.getBoundingClientRect();
      return Math.max(0.5, Number(brush.value) * (rect.width ? editCanvas.width / rect.width : 1));
    }

    // Synchronize scroll positions between original stage and editable stage when zoomed
    function syncStageScroll(from, to) {
      if (state.syncingScroll) return;
      state.syncingScroll = true;
      to.scrollLeft = from.scrollLeft;
      to.scrollTop = from.scrollTop;
      state.syncingScroll = false;
    }
    origStage.addEventListener('scroll', () => syncStageScroll(origStage, editStage));
    editStage.addEventListener('scroll', () => syncStageScroll(editStage, origStage));

    // Hover on left original canvas also mirrors cursor onto right editable canvas
    origCanvas.addEventListener('pointerenter', event => syncMirroredCursors(origCanvas, event));
    origCanvas.addEventListener('pointermove', event => syncMirroredCursors(origCanvas, event));
    origCanvas.addEventListener('pointerleave', () => { if (!state.drawing) hideCursors(); });

    editCanvas.addEventListener('pointerenter', event => syncMirroredCursors(editCanvas, event));
    editCanvas.addEventListener('pointerleave', () => { if (!state.drawing) hideCursors(); });

    editCanvas.addEventListener('pointerdown', event => {
      if (blocked() || event.button !== 0) return;
      const entry = state.activeEntry, draft = activeDraft(), point = pointFromEditEvent(event);
      if (!entry || !draft || !point) return;
      event.preventDefault();
      editCanvas.setPointerCapture?.(event.pointerId);
      syncMirroredCursors(editCanvas, event);
      state.drawing = true;
      state.stroke = { mode: state.mode, width: strokeWidth(), points: [point] };
      paintSegment(editCtx, editCanvas.width, editCanvas.height, entry.record.originalImage, state.stroke.mode, state.stroke.points, state.stroke.width);
      updateHistoryButtons();
    });

    editCanvas.addEventListener('pointermove', event => {
      syncMirroredCursors(editCanvas, event);
      if (!state.drawing || !state.stroke || !state.activeEntry) return;
      const point = pointFromEditEvent(event);
      if (!point) return;
      const previous = state.stroke.points[state.stroke.points.length - 1];
      if (Math.hypot(point.x - previous.x, point.y - previous.y) < 0.5) return;
      state.stroke.points.push(point);
      paintSegment(editCtx, editCanvas.width, editCanvas.height, state.activeEntry.record.originalImage, state.stroke.mode, [previous, point], state.stroke.width);
    });

    function finishStroke() {
      if (!state.drawing || !state.stroke) return;
      const draft = activeDraft(), finished = state.stroke;
      state.drawing = false;
      state.stroke = null;
      if (draft) {
        draft.strokes.push(finished);
        draft.redo.length = 0;
        draft.dirty = true;
        const labels = {
          erase: '已擦除区域（点击右下角“确认使用微调图片”生效）。',
          restore: '已从原图补回细节（点击右下角“确认使用微调图片”生效）。',
          revert: '已还原为原图区域（点击右下角“确认使用微调图片”生效）。',
        };
        setStatus(labels[finished.mode] || '已记录涂抹修改。');
      }
      updateHistoryButtons();
    }

    editCanvas.addEventListener('pointerup', finishStroke);
    editCanvas.addEventListener('pointercancel', finishStroke);

    toolButtons.forEach(btn => btn.addEventListener('click', () => {
      state.mode = btn.dataset.cutoutMode;
      toolButtons.forEach(tool => tool.setAttribute('aria-pressed', String(tool === btn)));
    }));

    photoSelect.addEventListener('change', () => selectEntryIndex(Number(photoSelect.value)));
    zoom.addEventListener('input', updatePreviewScale);
    brush.addEventListener('input', () => {
      brushValue.value = brush.value + ' px';
      for (const cursor of [brushCursor, mirrorCursor]) {
        cursor.style.width = Number(brush.value) + 'px';
        cursor.style.height = Number(brush.value) + 'px';
      }
    });
    if (typeof window !== 'undefined') window.addEventListener('resize', () => { if (state.open) updatePreviewScale(); });

    undoButton.addEventListener('click', () => {
      const draft = activeDraft();
      if (!draft || !draft.strokes.length || state.drawing) return;
      draft.redo.push(draft.strokes.pop());
      draft.dirty = true;
      repaintActive();
      updateHistoryButtons();
      setStatus('已撤销上一步涂抹。');
    });

    redoButton.addEventListener('click', () => {
      const draft = activeDraft();
      if (!draft || !draft.redo.length || state.drawing) return;
      draft.strokes.push(draft.redo.pop());
      draft.dirty = true;
      repaintActive();
      updateHistoryButtons();
      setStatus('已恢复上一步涂抹。');
    });

    resetButton.addEventListener('click', () => {
      const draft = activeDraft();
      if (!draft || (!draft.strokes.length && !draft.redo.length) || state.drawing) return;
      draft.strokes.length = 0;
      draft.redo.length = 0;
      draft.dirty = true;
      repaintActive();
      updateHistoryButtons();
      setStatus('已重置本张修改，点击“确认使用微调图片”即可生效。');
    });

    toggle.addEventListener('click', openModal);
    closeBtn.addEventListener('click', () => closeModal(false));
    cancelBtn.addEventListener('click', () => closeModal(false));
    confirmBtn.addEventListener('click', () => closeModal(true));
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      closeModal(false);
    });

    function reset() {
      if (state.open) closeModal(false);
      toggle.disabled = true;
    }

    update();
    return { update, registerPair, reset, busy: () => state.open || state.drawing };
  }

  globalThis.HeartStarCutoutEditor = { paintSegment, computeMirrorPosition, mount };
})();
