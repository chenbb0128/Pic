(() => {
  'use strict';
  const DEFAULT_VERSION = '1.4.5';
  const DEFAULT_MODULE_URL = `https://esm.sh/@imgly/background-removal@${DEFAULT_VERSION}?bundle&target=es2022`;
  const DEFAULT_MODEL_ROOTS = [
    { label: '国内镜像', url: `https://registry.npmmirror.com/@imgly/background-removal-data/${DEFAULT_VERSION}/files/dist/` },
    { label: 'IMG.LY 官方资源', url: `https://staticimgly.com/@imgly/background-removal-data/${DEFAULT_VERSION}/dist/` },
    { label: '备用资源', url: `https://unpkg.com/@imgly/background-removal-data@${DEFAULT_VERSION}/dist/` },
  ];

  function removeConnectedNeutralBackground(sourcePixels, imageData) {
    const width = imageData.width, height = imageData.height;
    const pixelCount = width * height;
    const pixels = imageData.data;
    const neutralBackground = new Uint8Array(pixelCount);
    const queue = new Int32Array(pixelCount);
    let head = 0, tail = 0;

    const isNeutralLightPixel = index => {
      const offset = index * 4;
      if (sourcePixels[offset + 3] < 128) return false;
      const red = sourcePixels[offset], green = sourcePixels[offset + 1], blue = sourcePixels[offset + 2];
      const lowest = Math.min(red, green, blue), highest = Math.max(red, green, blue);
      return lowest >= 150 && highest - lowest <= 24;
    };
    const addBackgroundSeed = index => {
      if (neutralBackground[index] || !isNeutralLightPixel(index)) return;
      neutralBackground[index] = 1;
      queue[tail++] = index;
    };

    for (let x = 0; x < width; x++) {
      addBackgroundSeed(x);
      addBackgroundSeed((height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
      addBackgroundSeed(y * width);
      addBackgroundSeed(y * width + width - 1);
    }
    while (head < tail) {
      const index = queue[head++];
      const x = index % width, y = (index / width) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nextX = x + dx, nextY = y + dy;
          if (nextX < 0 || nextX >= width || nextY < 0 || nextY >= height) continue;
          const nextIndex = nextY * width + nextX;
          if (!neutralBackground[nextIndex] && isNeutralLightPixel(nextIndex)) {
            neutralBackground[nextIndex] = 1;
            queue[tail++] = nextIndex;
          }
        }
      }
    }

    let falseForegroundPixels = 0;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let index = 0; index < pixelCount; index++) {
      const alpha = pixels[index * 4 + 3];
      if (neutralBackground[index]) {
        if (alpha > 16) falseForegroundPixels++;
        continue;
      }
      if (alpha < 48) continue;
      const x = index % width, y = (index / width) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    if (falseForegroundPixels < Math.max(2048, pixelCount * 0.04) || maxX < minX || maxY < minY) {
      return false;
    }

    const centerX = (minX + maxX) >> 1, centerY = (minY + maxY) >> 1;
    let startIndex = -1, nearestDistance = Infinity;
    for (let index = 0; index < pixelCount; index++) {
      if (neutralBackground[index] || pixels[index * 4 + 3] < 48) continue;
      const x = index % width, y = (index / width) | 0;
      const distance = (x - centerX) * (x - centerX) + (y - centerY) * (y - centerY);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        startIndex = index;
      }
    }
    if (startIndex < 0) return false;

    for (let index = 0; index < pixelCount; index++) {
      if (neutralBackground[index]) pixels[index * 4 + 3] = 0;
    }

    const mainSubject = new Uint8Array(pixelCount);
    head = 0; tail = 0;
    queue[tail++] = startIndex;
    mainSubject[startIndex] = 1;
    while (head < tail) {
      const index = queue[head++];
      const x = index % width, y = (index / width) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nextX = x + dx, nextY = y + dy;
          if (nextX < 0 || nextX >= width || nextY < 0 || nextY >= height) continue;
          const nextIndex = nextY * width + nextX;
          if (mainSubject[nextIndex] || pixels[nextIndex * 4 + 3] <= 16) continue;
          mainSubject[nextIndex] = 1;
          queue[tail++] = nextIndex;
        }
      }
    }
    for (let index = 0; index < pixelCount; index++) {
      if (!mainSubject[index]) pixels[index * 4 + 3] = 0;
    }
    return true;
  }

  function cropForegroundSubject(cutoutCanvas, sourceCanvas) {
    const width = cutoutCanvas.width, height = cutoutCanvas.height;
    const context = cutoutCanvas.getContext('2d', { willReadFrequently: true });
    const outputImageData = context.getImageData(0, 0, width, height);
    const pixels = outputImageData.data;
    if (sourceCanvas.width === width && sourceCanvas.height === height) {
      const sourcePixels = sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data;
      if (removeConnectedNeutralBackground(sourcePixels, outputImageData)) {
        context.putImageData(outputImageData, 0, 0);
      }
    }
    let minX = width, minY = height, maxX = -1, maxY = -1, foregroundPixels = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0, i = y * width * 4; x < width; x++, i += 4) {
        if (pixels[i + 3] <= 16) continue;
        foregroundPixels++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const boundsWidth = maxX - minX + 1, boundsHeight = maxY - minY + 1;
    if (foregroundPixels < width * height * 0.01 || boundsWidth < width * 0.12 || boundsHeight < height * 0.12) {
      throw new Error('只识别到少量零散区域，原图未替换；请换清晰的人像照片重试');
    }
    const padding = Math.max(4, Math.round(Math.max(boundsWidth, boundsHeight) * 0.015));
    const cropX = Math.max(0, minX - padding), cropY = Math.max(0, minY - padding);
    const cropW = Math.min(width, maxX + 1 + padding) - cropX;
    const cropH = Math.min(height, maxY + 1 + padding) - cropY;

    const resultCanvas = document.createElement('canvas');
    resultCanvas.width = cropW;
    resultCanvas.height = cropH;
    resultCanvas.getContext('2d').drawImage(cutoutCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

    let alignedSource = sourceCanvas;
    if (sourceCanvas.width !== width || sourceCanvas.height !== height) {
      alignedSource = document.createElement('canvas');
      alignedSource.width = width;
      alignedSource.height = height;
      alignedSource.getContext('2d').drawImage(sourceCanvas, 0, 0, width, height);
    }
    const originalCropCanvas = document.createElement('canvas');
    originalCropCanvas.width = cropW;
    originalCropCanvas.height = cropH;
    originalCropCanvas.getContext('2d').drawImage(alignedSource, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

    return { cutoutCanvas: resultCanvas, originalCropCanvas };
  }

  function loadImageUrl(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('透明 PNG 读取失败'));
      image.src = url;
    });
  }

  function mount({
    button,
    statusNode,
    store,
    getBoard,
    report,
    changed,
    onCutoutPair,
    blocked = () => false,
    loadModule = () => import(DEFAULT_MODULE_URL),
    modelRoots = DEFAULT_MODEL_ROOTS,
  }) {
    let runtimePromise = null;
    let removeBackground = null;
    let working = false;

    function setStatus(message, isError = false) {
      if (statusNode) {
        statusNode.hidden = !message;
        statusNode.textContent = message;
        statusNode.dataset.state = isError ? 'error' : 'ready';
      }
    }

    function update() {
      const board = getBoard();
      button.disabled = working || blocked() || !board.ready || !board.ids.some(id => board.photoAt(id));
      button.textContent = working ? '本机抠图中…' : '本机免费抠图（所选照片）';
    }

    function ensureRuntime() {
      if (removeBackground) return Promise.resolve(removeBackground);
      if (runtimePromise) return runtimePromise;
      runtimePromise = Promise.resolve().then(loadModule).then(mod => {
        const remover = mod?.removeBackground || mod?.default;
        if (typeof remover !== 'function') throw new Error('抠图模型运行库未正确初始化');
        removeBackground = remover;
        return remover;
      }).catch(err => {
        runtimePromise = null;
        throw new Error(err?.message || '抠图运行库加载失败');
      });
      return runtimePromise;
    }

    async function segmentOne(image, shouldCancel, labelPrefix) {
      const remover = await ensureRuntime();
      if (shouldCancel?.()) throw new Error('照片或模板已变化，本机抠图已取消。');
      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = image.naturalWidth || image.width;
      sourceCanvas.height = image.naturalHeight || image.height;
      const sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
      if (!sourceCtx) throw new Error('浏览器无法创建图片画布');
      sourceCtx.drawImage(image, 0, 0, sourceCanvas.width, sourceCanvas.height);
      const sourceBlob = await new Promise(resolve => sourceCanvas.toBlob(resolve, 'image/png'));
      if (!sourceBlob) throw new Error('原图读取失败');

      let downloadController = null;
      let downloadWatchdog = null;
      let downloadStalled = false;
      const restartWatchdog = () => {
        clearTimeout(downloadWatchdog);
        if (downloadController) {
          downloadWatchdog = setTimeout(() => {
            downloadStalled = true;
            downloadController.abort();
          }, 120000);
        }
      };
      const progress = (key, current, total) => {
        const percent = total ? Math.floor(current / total * 100) : 0;
        if (key.startsWith('fetch:/models/') || key.startsWith('fetch:/onnxruntime-web/')) restartWatchdog();
        if (key.startsWith('fetch:/models/')) {
          setStatus(`${labelPrefix}正在下载本机人像模型 ${percent}%（仅首次需下载约 88 MB）…`);
        } else if (key.startsWith('fetch:/onnxruntime-web/')) {
          setStatus(`${labelPrefix}正在加载抠图运行组件 ${percent}%…`);
        } else if (key === 'compute:inference') {
          clearTimeout(downloadWatchdog);
          downloadWatchdog = null;
          setStatus(current < total ? `${labelPrefix}模型已就绪，正在本机识别主体…` : `${labelPrefix}正在生成透明边缘…`);
        }
      };

      let cutoutBlob = null;
      const failures = [];
      for (let i = 0; i < modelRoots.length; i++) {
        const root = modelRoots[i];
        downloadStalled = false;
        try {
          setStatus(`${labelPrefix}正在连接${root.label} (${i + 1}/${modelRoots.length})…`);
          const manifestCtrl = new AbortController();
          const manifestTimer = setTimeout(() => manifestCtrl.abort(), 12000);
          try {
            const res = await fetch(new URL('resources.json', root.url), { signal: manifestCtrl.signal });
            if (!res.ok) throw new Error(`资源清单请求失败（HTTP ${res.status}）`);
            const manifest = await res.json();
            if (!manifest['/models/medium'] || !manifest['/onnxruntime-web/ort-wasm-simd.wasm']) {
              throw new Error('资源清单缺少模型或 WASM 文件');
            }
          } finally {
            clearTimeout(manifestTimer);
          }

          downloadController = new AbortController();
          restartWatchdog();
          try {
            cutoutBlob = await remover(sourceBlob, {
              model: 'medium',
              publicPath: root.url,
              fetchArgs: { signal: downloadController.signal },
              progress,
              proxyToWorker: false,
              output: { format: 'image/png' },
            });
          } finally {
            clearTimeout(downloadWatchdog);
            downloadWatchdog = null;
            downloadController = null;
          }
          break;
        } catch (err) {
          const reason = downloadStalled ? '连续 2 分钟没有下载进展' : (err?.message || '未知错误');
          failures.push(`${root.label}：${reason}`);
          if (i + 1 < modelRoots.length) {
            setStatus(`${root.label}不可用，正在切换备用镜像…`);
          }
        }
      }

      if (!(cutoutBlob instanceof Blob)) {
        throw new Error('抠图模型加载失败：' + (failures.join('；') || '未知错误'));
      }

      const url = URL.createObjectURL(cutoutBlob);
      try {
        const cutoutImg = await loadImageUrl(url);
        const rawCanvas = document.createElement('canvas');
        rawCanvas.width = cutoutImg.naturalWidth || cutoutImg.width;
        rawCanvas.height = cutoutImg.naturalHeight || cutoutImg.height;
        rawCanvas.getContext('2d', { willReadFrequently: true }).drawImage(cutoutImg, 0, 0, rawCanvas.width, rawCanvas.height);
        const { cutoutCanvas, originalCropCanvas } = cropForegroundSubject(rawCanvas, sourceCanvas);
        onCutoutPair?.(cutoutCanvas, cutoutCanvas, originalCropCanvas);
        return cutoutCanvas;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    async function run(ids) {
      if (working || blocked()) return;
      let session;
      try { session = store.begin(ids); }
      catch (err) { report(err.message || '照片尚未准备好。', true); return; }
      working = true;
      update();
      changed();
      setStatus('正在准备本机免费 AI 抠图（图片仅在浏览器本地处理，不消耗云端次数）…');
      try {
        await new Promise(resolve => setTimeout(resolve, 0));
        const count = await store.apply(
          session,
          (image, _opts, shouldCancel) => segmentOne(image, shouldCancel, ''),
          (current, total) => {
            const msg = `本机免费抠图 ${current} / ${total} 张照片…`;
            setStatus(msg);
            report(msg);
          },
          'cutout'
        );
        const doneMsg = `已完成 ${count} 张照片的本机免费抠图，可点击“手动微调抠图”擦除或补回边缘细节。`;
        setStatus(doneMsg);
        report(doneMsg);
      } catch (err) {
        const errMsg = err?.message || '本机抠图失败，原图已保留。';
        setStatus(errMsg, true);
        report(errMsg, true);
      } finally {
        store.cancel(session);
        working = false;
        update();
        changed();
      }
    }

    button.addEventListener('click', () => run());
    update();
    return { update, process: run, busy: () => working };
  }

  globalThis.HeartStarLocalAICutout = { removeConnectedNeutralBackground, cropForegroundSubject, mount };
})();
