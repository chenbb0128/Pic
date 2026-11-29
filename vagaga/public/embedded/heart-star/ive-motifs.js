(() => {
  function register(assets) {
    const variants = {};
    for (const [id, asset] of Object.entries(assets)) {
      if (asset.group !== 'I ♥ ME 组合') continue;
      const variantId = id.replace(/^ime-/, 'ive-');
      // Keep saved layouts using the old IDs readable, with corrected ME artwork.
      variants[variantId] = { ...asset, legacyAlias: true };
    }
    return variants;
  }
  globalThis.HeartStarIVE = { register };
})();
