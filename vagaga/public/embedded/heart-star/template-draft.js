(() => {
  'use strict';

  function capture({ cfg, dimensions, source, states, catalog, customRows, assets }) {
    const background = document.createElement('canvas');
    background.width = cfg.w;
    background.height = cfg.h;
    const paint = background.getContext('2d');
    // Bake replacement artwork and uploaded background textures into the template PNG.
    const artwork = states.map(state => state.background?.type === 'image' && state.background.image
      ? state : { motif: state.motif });
    HeartStarBackground.drawTemplate(paint, cfg, source, artwork);
    const regions = HeartStarBackground.regions(cfg, source, states);
    artwork.forEach((state, index) => {
      const area = regions[index];
      if (state.background && area) HeartStarBackground.draw(paint, state, area.x, area.y, area.w, area.h, source);
    });
    const hasChanges = states.some((state, i) => state.motif || artwork[i].background);
    const areas = hasChanges ? HeartStarBackground.photoAreas(cfg, source, states) : [];
    const slots = cfg.slots.map((slot, i) => {
      const state = states[i];
      const motif = state.motif;
      const saved = { ...slot };
      if (motif) {
        Object.assign(saved, motif.frame, { type: motif.type, backgroundPart: motif.backgroundPart, bottom: motif.backgroundPart === 'heart' });
        delete saved.photoArea;
      }
      if ((motif || artwork[i].background) && !state.clip && !HeartStarBackground.photoOnly(state) && areas[i]) {
        const { x, y, w, h } = areas[i];
        saved.photoArea = { x, y, w, h };
      }
      return saved;
    });
    const template = {
      w: cfg.w, h: cfg.h, slots, placements: cfg.placements, contentOffsetX: cfg.contentOffsetX,
      motifSlots: catalog, photoTypes: cfg.photoTypes, custom: !!cfg.custom, notice: cfg.notice,
    };
    const layout = {
      template,
      states: states.map((state, i) => {
        const { size, dx, dy, shape, clip, imageScale, imageDx, imageDy } = state;
        const texture = !artwork[i].background && state.background;
        const background = texture ? { type: texture.type, color: texture.color, keepLetters: texture.keepLetters, photoBaseSize: texture.photoBaseSize } : undefined;
        return { size, dx, dy, shape, clip, imageScale, imageDx, imageDy, background };
      }),
      ...(cfg.custom ? { customRows } : {}),
    };
    HeartStarCloudEditor.validate({
      ...layout,
      template: { ...template, image: { naturalWidth: cfg.w, naturalHeight: cfg.h } },
      settings: { width: dimensions.w, height: dimensions.h, dpi: dimensions.dpi },
      photos: states.map(() => null),
    }, assets);
    return { layout: JSON.parse(JSON.stringify(layout)), background };
  }

  function preview(canvas, dimensions, draw, redraw) {
    const { contentPxW, contentPxH } = dimensions;
    const ratio = Math.min(1, 480 / Math.max(contentPxW, contentPxH));
    const surface = document.createElement('canvas');
    surface.width = Math.max(1, Math.round(contentPxW * ratio));
    surface.height = Math.max(1, Math.round(contentPxH * ratio));
    try {
      draw();
      surface.getContext('2d').drawImage(canvas, 0, 0, contentPxW, contentPxH, 0, 0, surface.width, surface.height);
    } finally { redraw(); }
    return surface;
  }

  globalThis.HeartStarTemplateDraft = { capture, preview };
})();
