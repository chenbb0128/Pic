(() => {
  'use strict';
  const WHITEN_LABELS = ['未美白', '自然 (1/3)', '透亮 (2/3)', '白皙 (3/3)'];

  function photoFamily(type) {
    if (type === 'circle' || type === 'oval') return 'round';
    if (type === 'square' || type === 'roundRect' || type === 'rect') return 'square';
    if (type === 'flower' || type === 'scallop') return 'flower';
    return type || 'round';
  }

  function slotFamily(cfg, states, slots, index, fallbackShape) {
    const slot = slots[index] || {};
    const state = states[index] || {};
    if (state.shape && state.shape !== 'template') return photoFamily(state.shape);
    if (state.motif?.type) return photoFamily(state.motif.type);
    if (slot.shapeFamily) return photoFamily(slot.shapeFamily);
    if (cfg.photoTypes?.[index]) return photoFamily(cfg.photoTypes[index]);
    return photoFamily(fallbackShape ? fallbackShape(slot, index) : slot.type);
  }

  function copyPhotoTone(src, dst) {
    dst.imageScale = src.imageScale ?? 1;
    dst.imageDx = src.imageDx || 0;
    dst.imageDy = src.imageDy || 0;
    if (src.photoLight) dst.photoLight = src.photoLight;
    else delete dst.photoLight;
    if (src.photoWhiten) dst.photoWhiten = src.photoWhiten;
    else delete dst.photoWhiten;
  }

  function mount({ lightingRoot, frameField, getBoard, changed, report }) {
    const whitenBox = document.createElement('div');
    whitenBox.className = 'photo-whiten-compact';
    whitenBox.innerHTML =
      '<div class="label"><span>人像美白</span><output data-whiten-value>未美白</output></div>' +
      '<div class="photo-lighting-compact-actions">' +
      '<button type="button" class="btn primary" id="photoWhiten" data-whiten-step>一键美白</button>' +
      '<button type="button" class="btn" id="photoWhitenReset" data-whiten-reset>恢复肤色</button>' +
      '</div>';
    lightingRoot?.append(whitenBox);

    const batchBox = document.createElement('div');
    batchBox.className = 'photo-batch-sync';
    batchBox.innerHTML =
      '<button type="button" class="btn" id="applyAllPhoto">应用到全部</button>' +
      '<button type="button" class="btn" id="applySameShape">应用到同系列</button>' +
      '<button type="button" class="btn" id="resetAllPhoto">全部复位居中</button>';
    const help = frameField?.querySelector('.photo-tune-help');
    if (help) help.before(batchBox);
    else frameField?.append(batchBox);

    const stepBtn = whitenBox.querySelector('[data-whiten-step]');
    const resetBtn = whitenBox.querySelector('[data-whiten-reset]');
    const readout = whitenBox.querySelector('[data-whiten-value]');
    const applyAllBtn = batchBox.querySelector('#applyAllPhoto');
    const applySameBtn = batchBox.querySelector('#applySameShape');
    const resetAllBtn = batchBox.querySelector('#resetAllPhoto');

    function filledIds(board) {
      return board.states.map((_, i) => board.photoAt(i) ? i : -1).filter(i => i >= 0);
    }

    function selectedFilledIds(board) {
      return board.ids.filter(i => board.states[i] && board.photoAt(i));
    }

    function update() {
      const board = getBoard();
      const selected = selectedFilledIds(board);
      const allFilled = board.ready ? filledIds(board) : [];
      const enabledSelected = board.ready && selected.length > 0;
      const enabledAny = board.ready && allFilled.length > 0;

      const levels = selected.map(i => board.states[i]?.photoWhiten || 0);
      const maxLevel = levels.length ? Math.max(...levels) : 0;
      const sameLevel = levels.every(v => v === levels[0]);

      stepBtn.disabled = !enabledSelected;
      resetBtn.disabled = !enabledSelected || maxLevel === 0;
      readout.value = !selected.length ? '—' : sameLevel ? WHITEN_LABELS[levels[0]] : `混合（最高 ${maxLevel} 档）`;

      applyAllBtn.disabled = !enabledSelected || allFilled.length < 1;
      applySameBtn.disabled = !enabledSelected || allFilled.length < 1;
      resetAllBtn.disabled = !enabledAny;
    }

    stepBtn.addEventListener('click', () => {
      const board = getBoard();
      const ids = selectedFilledIds(board);
      if (!board.ready || !ids.length) return;
      const allMax = ids.every(i => (board.states[i].photoWhiten || 0) >= 3);
      if (allMax) {
        report('当前所选图片已是最高 3 档（白皙），点击“恢复肤色”可还原。');
        return;
      }
      ids.forEach(i => {
        board.states[i].photoWhiten = Math.min(3, (board.states[i].photoWhiten || 0) + 1);
      });
      const nextLevels = ids.map(i => board.states[i].photoWhiten || 0);
      const same = nextLevels.every(v => v === nextLevels[0]);
      update();
      changed();
      report(same
        ? `已为所选图片开启${WHITEN_LABELS[nextLevels[0]]}美白，再次点击可继续加强（最多 3 档）。`
        : '已加强所选图片的美白档位（最多 3 档）。');
    });

    resetBtn.addEventListener('click', () => {
      const board = getBoard();
      const ids = selectedFilledIds(board);
      if (!board.ready || !ids.length) return;
      ids.forEach(i => { delete board.states[i].photoWhiten; });
      update();
      changed();
      report('已恢复所选图片的原始肤色。');
    });

    applyAllBtn.addEventListener('click', () => {
      const board = getBoard();
      const all = filledIds(board);
      const selected = selectedFilledIds(board);
      if (!board.ready || !all.length || !selected.length) return;
      const rep = selected[0];
      const src = board.states[rep];
      all.forEach(i => { if (board.states[i]) copyPhotoTone(src, board.states[i]); });
      update();
      changed();
      report(`已把当前头像的大小、位置、补光与美白同步应用到全部 ${all.length} 个位置。`);
    });

    applySameBtn.addEventListener('click', () => {
      const board = getBoard();
      const all = filledIds(board);
      const selected = selectedFilledIds(board);
      if (!board.ready || !all.length || !selected.length) return;
      const rep = selected[0];
      const src = board.states[rep];
      const family = slotFamily(board.cfg, board.states, board.slots, rep, board.slotShape);
      const targets = all.filter(i => slotFamily(board.cfg, board.states, board.slots, i, board.slotShape) === family);
      targets.forEach(i => { if (board.states[i]) copyPhotoTone(src, board.states[i]); });
      update();
      changed();
      report(`已把当前头像的大小、位置、补光与美白应用到 ${targets.length} 个同系列图形。`);
    });

    resetAllBtn.addEventListener('click', () => {
      const board = getBoard();
      const all = filledIds(board);
      if (!board.ready || !all.length) return;
      all.forEach(i => {
        if (!board.states[i]) return;
        const defaultScale = board.defaultScale ? board.defaultScale(i) : 1;
        Object.assign(board.states[i], { imageScale: defaultScale, imageDx: 0, imageDy: 0 });
      });
      update();
      changed();
      report('已把全部头像复位为默认居中适配。');
    });

    update();
    return { update };
  }

  globalThis.HeartStarPhotoBeautySync = { photoFamily, slotFamily, copyPhotoTone, mount };
})();
