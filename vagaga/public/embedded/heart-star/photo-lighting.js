(() => {
  'use strict';
  const maxPixels = 40000000;
  function validateSize(width, height) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > maxPixels)
      throw Error('照片尺寸无效或超过 4000 万像素，请缩小照片后再补光。');
  }
  function validateStrength(strength) {
    if (!Number.isFinite(strength) || strength < 0 || strength > 200) throw Error('补光强度须在 0% 到 200% 之间。');
  }
  function curve(pixels, strength) {
    const histogram = new Float64Array(256), step = Math.max(1, Math.floor(pixels.length / 4 / 65536));
    let total = 0;
    for (let i = 0; i < pixels.length; i += step * 4) {
      const alpha = pixels[i + 3] / 255;
      if (alpha < .1) continue;
      const light = Math.round(.2126 * pixels[i] + .7152 * pixels[i + 1] + .0722 * pixels[i + 2]);
      // White portrait backdrops must not hide an underexposed subject.
      if (light < 5 || light >= 245) continue;
      histogram[light] += alpha; total += alpha;
    }
    let middle = 0, count = 0;
    while (middle < 255 && count + histogram[middle] < total * .6) count += histogram[middle++];
    const gamma = total ? Math.max(.45, Math.min(.95, Math.log(.6) / Math.log(Math.min(.99, Math.max(.02, middle / 255))))) : 1;
    const gains = new Float64Array(256); gains[0] = 1;
    for (let i = 1; i < 256; i++) {
      const y = i / 255;
      // Preserve the black point and dark hair while lifting skin midtones;
      // taper near white and retain RGB proportions without channel clipping.
      const blackProtection = y * y / (y * y + .0256);
      const shadowBoost = 1 + .5 * (1 - y);
      const toneLift = (Math.pow(y, gamma) - y) * blackProtection * (1 - y) * shadowBoost;
      const midtoneGate = Math.max(0, Math.min(1, (y - .08) / .12));
      const exposureLift = Math.pow(1 - y, 1.4) * .2 * blackProtection * shadowBoost * midtoneGate;
      const lifted = y + (toneLift + exposureLift) * strength / 100;
      gains[i] = Math.max(1, lifted / y);
    }
    return gains;
  }
  function shade(pixels, gains, start = 0, end = pixels.length) {
    for (let i = start; i < end; i += 4) {
      if (!pixels[i + 3]) continue;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], max = Math.max(r, g, b);
      if (!max) continue;
      const light = Math.round(.2126 * r + .7152 * g + .0722 * b);
      const gain = Math.min(gains[light], 255 / max);
      pixels[i] = Math.round(r * gain); pixels[i + 1] = Math.round(g * gain); pixels[i + 2] = Math.round(b * gain);
    }
  }
  function sharpen(pixels, width, height, strength) {
    if (strength <= 0 || width * height < 2) return;
    const luma = new Uint8Array(width * height);
    for (let index = 0, pixel = 0; index < luma.length; index++, pixel += 4) {
      if (pixels[pixel + 3] >= 26) luma[index] = Math.round(.2126 * pixels[pixel] + .7152 * pixels[pixel + 1] + .0722 * pixels[pixel + 2]);
    }
    const amount = .12 * strength / 100;
    for (let y = 0, index = 0; y < height; y++) for (let x = 0; x < width; x++, index++) {
      const pixel = index * 4;
      if (pixels[pixel + 3] < 26) continue;
      if (luma[index] >= 225) continue;
      let total = 0, count = 0;
      if (x > 0 && pixels[pixel - 4 + 3] >= 26) { total += luma[index - 1]; count++; }
      if (x + 1 < width && pixels[pixel + 4 + 3] >= 26) { total += luma[index + 1]; count++; }
      if (y > 0 && pixels[pixel - width * 4 + 3] >= 26) { total += luma[index - width]; count++; }
      if (y + 1 < height && pixels[pixel + width * 4 + 3] >= 26) { total += luma[index + width]; count++; }
      if (!count || !luma[index]) continue;
      const detail = (luma[index] - total / count) * amount;
      if (!detail) continue;
      const max = Math.max(pixels[pixel], pixels[pixel + 1], pixels[pixel + 2]);
      if (!max) continue;
      const gain = Math.min((luma[index] + detail) / luma[index], 255 / max);
      pixels[pixel] = Math.max(0, Math.min(255, Math.round(pixels[pixel] * gain)));
      pixels[pixel + 1] = Math.max(0, Math.min(255, Math.round(pixels[pixel + 1] * gain)));
      pixels[pixel + 2] = Math.max(0, Math.min(255, Math.round(pixels[pixel + 2] * gain)));
    }
  }
  const whitenPresets = [
    null,
    { lift: 12, desat: .15, pull: .10 },
    { lift: 20, desat: .25, pull: .15 },
    { lift: 26, desat: .35, pull: .20 },
  ];
  function validateWhiten(level) {
    if (!Number.isInteger(level) || level < 0 || level > 3) throw Error('美白档位须在 0 到 3 之间。');
  }
  function whiten(pixels, level, start = 0, end = pixels.length) {
    const preset = whitenPresets[level];
    if (!preset) return;
    for (let i = start; i < end; i += 4) {
      if (!pixels[i + 3]) continue;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      const lum = .2126 * r + .7152 * g + .0722 * b;
      if (!(r >= g - 6 && g >= b - 6 && (r - b) > 10 && lum > 30 && lum < 242)) continue;
      const skin = Math.max(0, Math.min(1, (r - b) / 55));
      if (!skin) continue;
      const channels = [r, g, b];
      for (let k = 0; k < 3; k++) {
        let v = lum + (channels[k] - lum) * (1 - preset.desat * skin) + preset.lift * skin;
        if (k === 0) v -= (r - g) * preset.pull * skin;
        pixels[i + k] = Math.max(0, Math.min(255, Math.round(v)));
      }
    }
  }
  function adjust(image, strength = 100, whitenLevel = 0) {
    validateSize(image.width, image.height); validateStrength(strength); validateWhiten(whitenLevel);
    if (image.data?.length !== image.width * image.height * 4) throw Error('无法读取照片像素，原图已保留。');
    const data = new Uint8ClampedArray(image.data);
    if (strength) { shade(data, curve(data, strength)); sharpen(data, image.width, image.height, strength); }
    if (whitenLevel) whiten(data, whitenLevel);
    return { width: image.width, height: image.height, data };
  }
  function create() {
    // Slots keep their current render alive; obsolete slider results can be
    // collected. Repeated uses of the same photo/strength share one canvas.
    const images = new WeakMap(), slots = new WeakMap();
    function cacheKey(strength, whitenLevel) { return whitenLevel ? `${strength}_${whitenLevel}` : strength; }
    function cached(image, key) { return images.get(image)?.get(key)?.deref(); }
    function remember(image, key, canvas) {
      if (!images.has(image)) images.set(image, new Map());
      images.get(image).set(key, new WeakRef(canvas));
      return canvas;
    }
    function read(image) {
      const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
      validateSize(width, height);
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw Error('浏览器无法处理照片，原图已保留。');
      context.drawImage(image, 0, 0, width, height);
      return { canvas, context, pixels: context.getImageData(0, 0, width, height) };
    }
    function source(image, strength = 0, slot) {
      const whitenLevel = Math.max(0, Math.min(3, Math.round(Number(slot?.photoWhiten) || 0)));
      if (!image || (!strength && !whitenLevel)) { if (slot) slots.delete(slot); return image; }
      validateStrength(strength);
      const previous = slot && slots.get(slot);
      if (previous?.image === image && previous.strength === strength && previous.whiten === whitenLevel) return previous.canvas;
      const key = cacheKey(strength, whitenLevel);
      let result = cached(image, key);
      if (!result) {
        const { canvas, context, pixels } = read(image);
        if (strength) { shade(pixels.data, curve(pixels.data, strength)); sharpen(pixels.data, pixels.width, pixels.height, strength); }
        if (whitenLevel) whiten(pixels.data, whitenLevel);
        context.putImageData(pixels, 0, 0);
        result = remember(image, key, canvas);
      }
      if (slot) slots.set(slot, { image, strength, whiten: whitenLevel, canvas: result });
      return result;
    }
    async function prepare(image, strength, cancelled = () => false, whitenLevel = 0) {
      validateStrength(strength); validateWhiten(whitenLevel);
      if (!strength && !whitenLevel) return image;
      const key = cacheKey(strength, whitenLevel);
      const existing = cached(image, key); if (existing) return existing;
      const { canvas, context, pixels } = read(image), gains = strength ? curve(pixels.data, strength) : null;
      try {
        if (gains) {
          for (let start = 0; start < pixels.data.length; start += 1048576) {
            if (cancelled()) throw Error('照片或选择已变化，补光已取消。');
            shade(pixels.data, gains, start, Math.min(start + 1048576, pixels.data.length));
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          if (cancelled()) throw Error('照片或选择已变化，补光已取消。');
          sharpen(pixels.data, pixels.width, pixels.height, strength);
        }
        if (whitenLevel) {
          if (cancelled()) throw Error('照片或选择已变化，美白已取消。');
          whiten(pixels.data, whitenLevel);
        }
        if (cancelled()) throw Error('照片或选择已变化，补光已取消。');
        context.putImageData(pixels, 0, 0);
        return remember(image, key, canvas);
      } catch (error) { canvas.width = canvas.height = 0; throw error; }
    }
    return { source, prepare };
  }
  globalThis.HeartStarPhotoLighting = { adjust, whiten, create };
})();
