/* Panorama loading and starfield rendering for the Cosmos theme. */
(() => {
'use strict';

window.TaktCosmosBackground = ({ mediaViewer, motionPreference, mobileLayoutPreference }) => {
  const cosmosParallax = document.querySelector('[data-cosmos-parallax]');
  const cosmosPanorama = document.querySelector('[data-cosmos-panorama]');
  const cosmosStarfield = document.querySelector('[data-cosmos-starfield]');
  const cosmosContext = cosmosStarfield?.getContext('2d', { alpha: true });
  let cosmosParallaxFrame = 0;
  let cosmosResizeFrame = 0;
  let cosmosPointerX = 0;
  let cosmosPointerY = 0;
  let cosmosTargetX = 0;
  let cosmosTargetY = 0;
  let cosmosWidth = 0;
  let cosmosHeight = 0;
  let cosmosPixelRatio = 1;
  let cosmosLastDrawTime = 0;
  let cosmosPreviousFrame = 0;
  let cosmosLastMotion = 0;
  let cosmosSlowUntil = 0;
  const cosmosAnimationStartedAt = performance.now();
  let cosmosStars = [];
  let cosmosLuminaries = [];
  let cosmosCatalog = [];
  let cosmosCatalogLoadStarted = false;
  let cosmosSceneDirty = true;
  let cosmosStaticLayer = null;
  let cosmosInteractionTimer = 0;
  let cosmosWindowFocused = document.hasFocus();
  const cosmosHaloCache = new Map();
  let cosmosRetainedPanorama = null;
  let cosmosPanoramaPromise = null;

  const waitForCosmosImage = (image) => new Promise((resolve) => {
    if (!image) { resolve(false); return; }
    if (image.complete) { resolve(Boolean(image.naturalWidth)); return; }
    image.addEventListener('load', () => resolve(true), { once: true });
    image.addEventListener('error', () => resolve(false), { once: true });
  });

  const loadCosmosPanorama = () => {
    if (!cosmosPanorama || mobileLayoutPreference.matches) return Promise.resolve(false);
    if (cosmosPanoramaPromise) return cosmosPanoramaPromise;
    const attempt = (async () => {
      cosmosPanorama.fetchPriority = 'high';
      // Match the eager preload and choose one image before starting the request.
      // Sizes include the existing overscan, cover crop and parallax scale.
      const retry = cosmosPanorama.complete && !cosmosPanorama.naturalWidth;
      if (cosmosPanorama.dataset.cosmosSrcset && (retry
          || cosmosPanorama.getAttribute('sizes') !== cosmosPanorama.dataset.cosmosSizes
          || cosmosPanorama.getAttribute('srcset') !== cosmosPanorama.dataset.cosmosSrcset)) {
        cosmosPanorama.sizes = cosmosPanorama.dataset.cosmosSizes;
        cosmosPanorama.srcset = cosmosPanorama.dataset.cosmosSrcset;
      }
      if (!cosmosPanorama.getAttribute('src') || retry) cosmosPanorama.src = cosmosPanorama.dataset.cosmosSrc;
      const loaded = await waitForCosmosImage(cosmosPanorama);
      if (!loaded) return false;
      try { await cosmosPanorama.decode?.(); } catch { /* load already confirmed usable pixels */ }
      cosmosPanorama.classList.add('is-ready');
      // A fixed source cannot change on resize. A second Image would issue
      // another request when the WebView does not cache the first response.
      if (cosmosPanorama.dataset.cosmosSrcset) void retainCosmosDuringResize();
      return true;
    })();
    cosmosPanoramaPromise = attempt;
    void attempt.then((loaded) => {
      if (!loaded && cosmosPanoramaPromise === attempt) cosmosPanoramaPromise = null;
    });
    return attempt;
  };

  const retainCosmosDuringResize = async () => {
    if (!cosmosPanorama?.currentSrc || typeof Image !== 'function' || cosmosRetainedPanorama) return;
    const frame = () => {
      // Starting from a clone with src/srcset would briefly request the small
      // fallback even when the eager preload chose a larger candidate.
      const image = new Image(); image.className = cosmosPanorama.className; image.alt = ''; image.decoding = 'async';
      image.dataset.cosmosRetained = ''; image.style.cssText = cosmosPanorama.style.cssText; image.style.visibility = 'hidden';
      return image;
    };
    let retained = frame(); retained.src = cosmosPanorama.currentSrc; cosmosRetainedPanorama = retained;
    cosmosPanorama.before(retained);
    try { await retained.decode(); } catch { retained.remove(); cosmosRetainedPanorama = null; return; }
    let revision = 0;
    window.addEventListener('resize', () => {
      if (mobileLayoutPreference.matches || !retained.complete || !retained.naturalWidth) return;
      const token = ++revision;
      retained.style.transform = cosmosPanorama.style.transform;
      retained.style.visibility = 'visible'; cosmosPanorama.style.visibility = 'hidden';
      // Native maximize starts a new responsive candidate request. Keep an
      // independently decoded frame while selection, transfer and decode settle.
      window.requestAnimationFrame(() => window.requestAnimationFrame(async () => {
        if (!await waitForCosmosImage(cosmosPanorama)) return;
        try { await cosmosPanorama.decode(); } catch { return; }
        if (token !== revision) return;
        cosmosPanorama.style.visibility = ''; retained.style.visibility = 'hidden';
        if (retained.src !== cosmosPanorama.currentSrc) {
          const updated = frame(); updated.src = cosmosPanorama.currentSrc;
          try { await updated.decode(); } catch { return; }
          if (token !== revision) return;
          updated.style.transform = cosmosPanorama.style.transform;
          retained.replaceWith(updated); retained = updated; cosmosRetainedPanorama = updated;
        }
      }));
    }, {passive: true});
  };

  const makeCosmosRandom = (initialSeed) => {
    let seed = initialSeed >>> 0;
    return () => {
      seed += 0x6d2b79f5;
      let value = seed;
      value = Math.imul(value ^ value >>> 15, value | 1);
      value ^= value + Math.imul(value ^ value >>> 7, value | 61);
      return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
  };

  const cosmosColor = (colorIndex) => colorIndex < .15
    ? '174,202,255'
    : colorIndex < .65
      ? '211,224,255'
      : colorIndex < 1.2
        ? '244,241,224'
        : colorIndex < 1.85
          ? '255,222,187'
          : '255,184,145';

  const buildCosmosLuminaries = (random) => {
    const targetCount = Math.max(7, Math.min(12, Math.round(cosmosWidth / 190)));
    if (cosmosCatalog.length) {
      const selected = [];
      for (let bucket = 0; bucket < targetCount; bucket += 1) {
        const start = bucket / targetCount;
        const end = (bucket + 1) / targetCount;
        const brightest = cosmosCatalog
          .filter((record) => {
            const x = (record.ra % 360) / 360;
            return x >= start && x < end;
          })
          .sort((left, right) => left.magnitude - right.magnitude)[0];
        if (brightest) selected.push(brightest);
      }
      cosmosLuminaries = selected.map((record, index) => {
        const brightness = Math.max(0, Math.min(1, (8.1 - record.magnitude) / 6.2));
        const depth = Math.max(.24, Math.min(1, .26 + Math.log2(Math.max(1, record.parallax) / 10) * .2));
        const companion = index % 4 === 1 || index % 7 === 3;
        const behavior = index % 4;
        return {
          x: (record.ra % 360) / 360,
          y: Math.max(0, Math.min(1, (90 - record.dec) / 180)),
          depth,
          radius: 1.25 + brightness * 1.35,
          halo: 15 + brightness * 18 + random() * 7,
          alpha: .55 + brightness * .3,
          color: cosmosColor(record.colorIndex),
          phase: random() * Math.PI * 2,
          pulseSpeed: .18 + random() * .22,
          pulseDepth: .13 + behavior * .045 + random() * .08,
          fadeSpeed: .055 + random() * .07,
          fadeDepth: behavior === 2 ? .48 : .14 + random() * .18,
          flare: behavior !== 2,
          flarePeriod: 18 + random() * 32,
          flareStrength: behavior === 0 ? .72 : .34 + random() * .28,
          motionRadius: 2.4 + depth * 4.8 + random() * 2.6,
          motionSpeed: .026 + random() * .032,
          motionPhase: random() * Math.PI * 2,
          rayAngle: random() * Math.PI,
          companion,
          companionColor: index % 2 ? '176,205,255' : '255,211,174',
          companionDistance: companion ? 5 + random() * 6 : 0,
          companionAngle: random() * Math.PI * 2,
        };
      });
      return;
    }
    const colors = ['173,205,255', '232,238,255', '255,226,195', '205,185,255', '255,194,158'];
    cosmosLuminaries = Array.from({ length: targetCount }, (_, index) => ({
      x: (index / targetCount + .035 + random() * .055) % 1,
      y: .08 + random() * .84,
      depth: .28 + random() * .72,
      radius: 1.3 + random() * 1.45,
      halo: 16 + random() * 22,
      alpha: .58 + random() * .3,
      color: colors[index % colors.length],
      phase: random() * Math.PI * 2,
      pulseSpeed: .18 + random() * .22,
      pulseDepth: .14 + (index % 4) * .045 + random() * .07,
      fadeSpeed: .055 + random() * .07,
      fadeDepth: index % 4 === 2 ? .48 : .14 + random() * .18,
      flare: index % 3 !== 2,
      flarePeriod: 18 + random() * 32,
      flareStrength: index % 4 === 0 ? .72 : .34 + random() * .28,
      motionRadius: 2.4 + random() * 7.2,
      motionSpeed: .026 + random() * .032,
      motionPhase: random() * Math.PI * 2,
      rayAngle: random() * Math.PI,
      companion: index % 4 === 1,
      companionColor: index % 2 ? '176,205,255' : '255,211,174',
      companionDistance: 5 + random() * 6,
      companionAngle: random() * Math.PI * 2,
    }));
  };

  const buildCosmosStars = () => {
    if (!cosmosWidth || !cosmosHeight) return;
    const random = makeCosmosRandom(0x74616b74 ^ Math.round(cosmosWidth * 7) ^ Math.round(cosmosHeight * 13));
    if (cosmosCatalog.length) {
      cosmosStars = cosmosCatalog.map((record, index) => {
        const depth = Math.max(.16, Math.min(1, .18 + Math.log2(Math.max(1, record.parallax) / 10) * .2));
        const brightness = Math.max(0, Math.min(1, (8.1 - record.magnitude) / 6.2));
        const color = cosmosColor(record.colorIndex);
        const flares = brightness > .28 && index % 13 === 0;
        const fading = index % 11 === 0 || index % 19 === 4;
        return {
          x: (record.ra % 360) / 360,
          y: Math.max(0, Math.min(1, (90 - record.dec) / 180)),
          depth,
          radius: .32 + Math.pow(brightness, 1.35) * 1.85,
          alpha: .28 + brightness * .68,
          color,
          spikes: brightness > .72,
          phase: random() * Math.PI * 2,
          twinkleSpeed: .34 + random() * .72,
          twinkleDepth: .045 + brightness * .12 + random() * .035,
          fadeSpeed: .05 + random() * .09,
          fadeDepth: fading ? .26 + random() * .42 : .03 + random() * .08,
          fadePhase: random() * Math.PI * 2,
          wanderRadius: .55 + depth * 2.7 + random() * 1.4,
          wanderSpeed: .022 + random() * .045,
          wanderPhase: random() * Math.PI * 2,
          flareStrength: flares ? .24 + brightness * .36 : 0,
          flarePeriod: flares ? 12 + random() * 14 : 1,
          flarePhase: random() * Math.PI * 2,
        };
      });
      buildCosmosLuminaries(random);
      cacheCosmosStars();
      return;
    }
    const count = Math.max(380, Math.min(1800, Math.round(cosmosWidth * cosmosHeight / 1500)));
    const colors = ['238,242,255', '238,242,255', '218,225,255', '211,218,255', '184,175,255', '145,190,255', '255,225,197'];
    const clusterCenters = Array.from({ length: 7 }, () => ({ x: .08 + random() * .84, y: .08 + random() * .84 }));
    cosmosStars = Array.from({ length: count }, (_, index) => {
      const depth = .14 + random() * .86;
      const inCluster = random() < .22;
      let x;
      let y;
      if (inCluster) {
        const center = clusterCenters[Math.floor(random() * clusterCenters.length)];
        const angle = random() * Math.PI * 2;
        const distance = Math.pow(random(), 2.25) * (.025 + random() * .065);
        x = (center.x + Math.cos(angle) * distance + 1) % 1;
        y = (center.y + Math.sin(angle) * distance + 1) % 1;
      } else {
        x = random();
        y = random();
      }
      if (!inCluster && random() < .34) {
        const spread = (random() + random() + random() - 1.5) * .14;
        y = (.16 + x * .52 + Math.sin(x * Math.PI * 2.2) * .035 + spread + 1) % 1;
      }
      const bright = index < 16 || random() > .99;
      const dust = !bright && random() < .55;
      const flares = !dust && random() < .085;
      const fading = !dust && (index % 11 === 0 || random() < .055);
      return {
        x,
        y,
        depth,
        radius: bright ? 1.5 + random() * 1.15 : dust ? .18 + random() * .42 : .36 + Math.pow(random(), 2.1) * 1.18,
        alpha: bright ? .82 + random() * .18 : dust ? .15 + random() * .38 : .34 + random() * .58,
        color: colors[Math.min(colors.length - 1, Math.floor(random() * colors.length))],
        spikes: bright,
        phase: random() * Math.PI * 2,
        twinkleSpeed: .4 + random() * .82,
        twinkleDepth: bright ? .12 + random() * .12 : dust ? .035 + random() * .055 : .06 + random() * .11,
        fadeSpeed: .05 + random() * .1,
        fadeDepth: fading ? .25 + random() * .45 : .03 + random() * .08,
        fadePhase: random() * Math.PI * 2,
        wanderRadius: .45 + depth * 2.9 + random() * 1.5,
        wanderSpeed: .022 + random() * .048,
        wanderPhase: random() * Math.PI * 2,
        flareStrength: flares ? .45 + random() * .5 : 0,
        flarePeriod: flares ? 8 + random() * 9 : 1,
        flarePhase: random() * Math.PI * 2,
      };
    });
    buildCosmosLuminaries(random);
    cacheCosmosStars();
  };

  const cacheCosmosStars = () => {
    // The dense, faint sky is a single reusable bitmap. Only a bounded set of
    // bright stars twinkles; the entire catalogue need not run trigonometry,
    // allocate gradients and submit paths on every animation frame.
    const animatedCount = cosmosWidth <= 820 ? 36 : 72;
    const ordered = [...cosmosStars].sort((a, b) => b.radius - a.radius);
    const layer = document.createElement('canvas');
    layer.width = Math.ceil((cosmosWidth + 128) * cosmosPixelRatio);
    layer.height = Math.ceil((cosmosHeight + 128) * cosmosPixelRatio);
    const context = layer.getContext('2d');
    if (context) {
      context.setTransform(cosmosPixelRatio, 0, 0, cosmosPixelRatio, 0, 0);
      for (const star of ordered.slice(animatedCount)) {
        context.fillStyle = `rgba(${star.color}, ${star.alpha})`;
        context.beginPath();
        context.arc(star.x * cosmosWidth + 64, star.y * cosmosHeight + 64, star.radius * (.7 + star.depth * .46), 0, Math.PI * 2);
        context.fill();
      }
      cosmosStaticLayer = layer;
    } else cosmosStaticLayer = null;
    cosmosStars = ordered.slice(0, animatedCount);
    cosmosSceneDirty = false;
  };

  const drawCosmosHalo = (x, y, radius, color, alpha, luminary = false) => {
    const key = `${color}:${luminary}`;
    let halo = cosmosHaloCache.get(key);
    if (!halo) {
      halo = document.createElement('canvas');
      halo.width = 128; halo.height = 128;
      const context = halo.getContext('2d');
      if (!context) return;
      const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
      gradient.addColorStop(0, `rgba(${color}, 1)`);
      if (luminary) {
        gradient.addColorStop(.16, `rgba(${color}, .55)`);
        gradient.addColorStop(.52, `rgba(${color}, .12)`);
      } else gradient.addColorStop(.34, `rgba(${color}, .34)`);
      gradient.addColorStop(1, `rgba(${color}, 0)`);
      context.fillStyle = gradient; context.fillRect(0, 0, 128, 128);
      cosmosHaloCache.set(key, halo);
    }
    cosmosContext.globalAlpha = alpha;
    cosmosContext.drawImage(halo, x - radius, y - radius, radius * 2, radius * 2);
    cosmosContext.globalAlpha = 1;
  };

  const drawCosmosLuminaries = (elapsed, passiveX, passiveY) => {
    cosmosContext.save();
    cosmosContext.globalCompositeOperation = 'screen';
    for (const luminary of cosmosLuminaries) {
      const driftX = (passiveX * 37 + cosmosPointerX * 46) * luminary.depth;
      const driftY = (passiveY * 27 + cosmosPointerY * 33) * luminary.depth;
      const orbit = elapsed * luminary.motionSpeed + luminary.motionPhase;
      const wanderX = Math.sin(orbit) * luminary.motionRadius;
      const wanderY = Math.cos(orbit * .73 + luminary.phase) * luminary.motionRadius * .62;
      const rawX = luminary.x * cosmosWidth - driftX + wanderX;
      const rawY = luminary.y * cosmosHeight - driftY + wanderY;
      const x = (rawX % cosmosWidth + cosmosWidth) % cosmosWidth;
      const y = Math.max(-42, Math.min(cosmosHeight + 42, rawY));
      const pulse = 1 + Math.sin(elapsed * luminary.pulseSpeed + luminary.phase) * luminary.pulseDepth;
      const fadeWave = (Math.sin(elapsed * luminary.fadeSpeed + luminary.motionPhase) + 1) / 2;
      const fade = 1 - Math.pow(fadeWave, 2.6) * luminary.fadeDepth;
      const flareWave = (Math.sin(elapsed * Math.PI * 2 / luminary.flarePeriod + luminary.phase * 1.7) + 1) / 2;
      const flare = luminary.flare ? Math.pow(flareWave, 12) * luminary.flareStrength : 0;
      const life = Math.max(.26, pulse * fade * (1 + flare));
      const radius = luminary.radius * (.78 + luminary.depth * .34) * (1 + flare * .18);
      const haloRadius = luminary.halo * (.82 + luminary.depth * .3) * (1 + flare * .34);
      const haloAlpha = luminary.alpha * (.13 + life * .13);
      drawCosmosHalo(x, y, haloRadius, luminary.color, haloAlpha, true);
      cosmosContext.fillStyle = `rgba(${luminary.color}, ${Math.min(1, luminary.alpha * life)})`;
      cosmosContext.beginPath();
      cosmosContext.arc(x, y, radius, 0, Math.PI * 2);
      cosmosContext.fill();
      if (luminary.flare) {
        const flareLength = radius * (4.4 + luminary.depth * 2.2) * (1 + flare * .65);
        const rayX = Math.cos(luminary.rayAngle) * flareLength;
        const rayY = Math.sin(luminary.rayAngle) * flareLength;
        cosmosContext.strokeStyle = `rgba(${luminary.color}, ${luminary.alpha * (.14 + life * .12)})`;
        cosmosContext.lineWidth = Math.max(.45, radius * .2);
        cosmosContext.beginPath();
        cosmosContext.moveTo(x - rayX, y - rayY);
        cosmosContext.lineTo(x + rayX, y + rayY);
        cosmosContext.moveTo(x + rayY * .62, y - rayX * .62);
        cosmosContext.lineTo(x - rayY * .62, y + rayX * .62);
        cosmosContext.stroke();
      }
      if (!luminary.companion) continue;
      const companionAngle = luminary.companionAngle + elapsed * .0035 * (.55 + luminary.depth);
      const companionX = x + Math.cos(companionAngle) * luminary.companionDistance;
      const companionY = y + Math.sin(companionAngle) * luminary.companionDistance * .62;
      cosmosContext.fillStyle = `rgba(${luminary.companionColor}, ${Math.min(1, luminary.alpha * (.42 + (2 - life) * .24))})`;
      cosmosContext.beginPath();
      cosmosContext.arc(companionX, companionY, Math.max(.7, radius * .46), 0, Math.PI * 2);
      cosmosContext.fill();
    }
    cosmosContext.restore();
  };

  const loadCosmosCatalog = async () => {
    const url = cosmosStarfield?.dataset.cosmosCatalogUrl;
    if (!url || cosmosCatalogLoadStarted) return;
    cosmosCatalogLoadStarted = true;
    try {
      const response = await fetch(url, { cache: 'force-cache' });
      if (!response.ok) throw new Error('Gaia catalog unavailable');
      const rows = (await response.text()).trim().split(/\r?\n/).slice(1);
      const parsed = rows.map((row) => {
        const [ra, dec, parallax, magnitude, colorIndex] = row.split(',').map(Number);
        return { ra, dec, parallax, magnitude, colorIndex };
      }).filter((star) => Object.values(star).every(Number.isFinite) && star.parallax > 0);
      if (!parsed.length) return;
      cosmosCatalog = parsed;
      cosmosSceneDirty = true;
      if (document.documentElement.dataset.themeVariant === 'cosmos' && !document.hidden) resizeCosmosStarfield();
    } catch {
      cosmosCatalogLoadStarted = false;
    }
  };

  const cosmosMotionAt = (timestamp = performance.now()) => {
    const elapsed = motionPreference.matches ? 0 : Math.max(0, timestamp - cosmosAnimationStartedAt) / 1000;
    const passiveX = Math.sin(elapsed * .074) * .72 + Math.sin(elapsed * .029 + 1.7) * .34;
    const passiveY = Math.sin(elapsed * .057 + .8) * .56 + Math.sin(elapsed * .021) * .24;
    return { elapsed, passiveX, passiveY };
  };

  // On slow compositors the 6K photo's CSS colour filter can run on every
  // frame. Cache the same cover crop and colour matrix at display resolution.
  let panoramaCache = null;
  const clearPanoramaCache = () => {
    if (!panoramaCache) return;
    panoramaCache.remove();
    panoramaCache = null;
    cosmosPanorama.style.opacity = '';
  };
  const cachePanorama = () => {
    if (panoramaCache || !cosmosPanorama?.naturalWidth || !cosmosPanorama.before
        || cosmosPanorama.style.visibility === 'hidden' || mobileLayoutPreference.matches) return;
    const rect = cosmosPanorama.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.ceil(rect.width * dpr), height = Math.ceil(rect.height * dpr);
    if (!width || !height || width * height > 9000000) return;
    const layer = document.createElement('canvas');
    layer.width = width;
    layer.height = height;
    const ctx = layer.getContext('2d', {alpha:false});
    if (!ctx || !('filter' in ctx)) return;
    const style = window.getComputedStyle(cosmosPanorama);
    const scale = Math.max(width / cosmosPanorama.naturalWidth, height / cosmosPanorama.naturalHeight);
    const w = cosmosPanorama.naturalWidth * scale, h = cosmosPanorama.naturalHeight * scale;
    ctx.filter = style.filter;
    ctx.drawImage(cosmosPanorama, (width - w) * .5, (height - h) * .51, w, h);
    layer.className = 'cosmos-panorama is-ready';
    layer.style.filter = 'none';
    layer.style.objectFit = 'fill';
    layer.style.transform = cosmosPanorama.style.transform;
    cosmosPanorama.before(layer);
    cosmosPanorama.style.opacity = '0';
    panoramaCache = layer;
  };

  const renderCosmosPanorama = ({ passiveX, passiveY }) => {
    const x = -(passiveX * 13 + cosmosPointerX * 7);
    const y = -(passiveY * 9 + cosmosPointerY * 5);
    if (cosmosPanorama) cosmosPanorama.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(1.08)`;
    if (panoramaCache) panoramaCache.style.transform = cosmosPanorama.style.transform;
    if (cosmosRetainedPanorama && cosmosRetainedPanorama.style.visibility === 'visible') {
      cosmosRetainedPanorama.style.transform = cosmosPanorama.style.transform;
    }
  };

  const drawCosmosStarfield = (timestamp = performance.now(), motion = cosmosMotionAt(timestamp)) => {
    if (!cosmosContext || !cosmosWidth || !cosmosHeight) return;
    const { elapsed, passiveX, passiveY } = motion;
    cosmosContext.setTransform(cosmosPixelRatio, 0, 0, cosmosPixelRatio, 0, 0);
    cosmosContext.clearRect(0, 0, cosmosWidth, cosmosHeight);
    if (cosmosStaticLayer) {
      // The cache already uses the destination pixel ratio. Blit at 1:1
      // without filtering the entire bitmap or exposing overscan to layout.
      const x = Math.round((-64 - passiveX * 12 - cosmosPointerX * 14) * cosmosPixelRatio);
      const y = Math.round((-64 - passiveY * 9 - cosmosPointerY * 10) * cosmosPixelRatio);
      cosmosContext.setTransform(1, 0, 0, 1, 0, 0);
      cosmosContext.drawImage(cosmosStaticLayer, x, y);
      cosmosContext.setTransform(cosmosPixelRatio, 0, 0, cosmosPixelRatio, 0, 0);
    }
    for (const star of cosmosStars) {
      const driftX = (passiveX * 31 + cosmosPointerX * 34) * star.depth;
      const driftY = (passiveY * 23 + cosmosPointerY * 25) * star.depth;
      const wander = elapsed * star.wanderSpeed + star.wanderPhase;
      const rawX = star.x * cosmosWidth - driftX + Math.sin(wander) * star.wanderRadius;
      const rawY = star.y * cosmosHeight - driftY + Math.cos(wander * .71 + star.phase) * star.wanderRadius * .58;
      const x = (rawX % cosmosWidth + cosmosWidth) % cosmosWidth;
      const y = Math.max(-18, Math.min(cosmosHeight + 18, rawY));
      const twinkle = 1 + Math.sin(elapsed * star.twinkleSpeed + star.phase) * star.twinkleDepth;
      const fadeWave = (Math.sin(elapsed * star.fadeSpeed + star.fadePhase) + 1) / 2;
      const fade = 1 - Math.pow(fadeWave, 2.4) * star.fadeDepth;
      const flareWave = star.flareStrength ? (Math.sin(elapsed * Math.PI * 2 / star.flarePeriod + star.flarePhase) + 1) / 2 : 0;
      const flare = star.flareStrength ? Math.pow(flareWave, 7) * star.flareStrength : 0;
      const alpha = Math.max(.035, Math.min(1, star.alpha * twinkle * fade * (1 + flare)));
      const radius = star.radius * (.7 + star.depth * .46) * (1 + flare * .1);
      if (star.spikes || flare > .12) {
        const haloRadius = radius * (star.spikes ? 5.4 : 3.8 + flare * 1.8);
        const haloAlpha = star.spikes ? alpha * .16 : alpha * flare * .12;
        drawCosmosHalo(x, y, haloRadius, star.color, haloAlpha);
      }
      cosmosContext.fillStyle = `rgba(${star.color}, ${alpha})`;
      cosmosContext.beginPath();
      cosmosContext.arc(x, y, radius, 0, Math.PI * 2);
      cosmosContext.fill();
      if (!star.spikes) continue;
      const length = radius * 3.1;
      cosmosContext.strokeStyle = `rgba(${star.color}, ${alpha * .42})`;
      cosmosContext.lineWidth = Math.max(.45, radius * .25);
      cosmosContext.beginPath();
      cosmosContext.moveTo(x - length, y);
      cosmosContext.lineTo(x + length, y);
      cosmosContext.moveTo(x, y - length);
      cosmosContext.lineTo(x, y + length);
      cosmosContext.stroke();
    }
    drawCosmosLuminaries(elapsed, passiveX, passiveY);
  };

  const resizeCosmosStarfield = () => {
    if (!cosmosStarfield || !cosmosContext || document.hidden || mediaViewer.open || cosmosInteractionTimer || document.documentElement.dataset.themeVariant !== 'cosmos') return;
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    // Bound both backing stores, including on high-DPI and 4K displays.
    const pixelRatio = Math.min(1.5, Math.max(1, window.devicePixelRatio || 1), Math.sqrt(2000000 / ((width + 128) * (height + 128))));
    if (!cosmosSceneDirty && width === cosmosWidth && height === cosmosHeight && pixelRatio === cosmosPixelRatio) return;
    cosmosWidth = width; cosmosHeight = height; cosmosPixelRatio = pixelRatio;
    cosmosStarfield.width = Math.round(cosmosWidth * cosmosPixelRatio);
    cosmosStarfield.height = Math.round(cosmosHeight * cosmosPixelRatio);
    buildCosmosStars();
    const motion = cosmosMotionAt();
    renderCosmosPanorama(motion);
    drawCosmosStarfield(performance.now(), motion);
  };

  const shouldAnimateCosmos = () => document.documentElement.dataset.themeVariant === 'cosmos'
    && !document.documentElement.classList.contains('theme-transitioning')
    && !motionPreference.matches && !navigator.connection?.saveData && !document.hidden
    && cosmosWindowFocused && !mediaViewer.open && !cosmosInteractionTimer;

  const renderCosmosParallax = (timestamp) => {
    cosmosParallaxFrame = 0;
    if (!shouldAnimateCosmos()) return;
    // Slow software compositors can queue a full-screen repaint faster than
    // they can present it. Leave room for input and recover at display rate.
    const delta = timestamp - cosmosPreviousFrame;
    if (cosmosPreviousFrame && delta > 50) {
      cosmosSlowUntil = timestamp + 1000;
      cachePanorama();
    }
    cosmosPreviousFrame = timestamp;
    const elapsed = timestamp - cosmosLastMotion;
    if (timestamp < cosmosSlowUntil && elapsed < 100) {
      cosmosParallaxFrame = window.requestAnimationFrame(renderCosmosParallax);
      return;
    }
    const easing = cosmosLastMotion ? 1 - Math.pow(.86, Math.min(6, elapsed / (1000 / 60))) : .14;
    cosmosLastMotion = timestamp;
    cosmosPointerX += (cosmosTargetX - cosmosPointerX) * easing;
    cosmosPointerY += (cosmosTargetY - cosmosPointerY) * easing;
    const motion = cosmosMotionAt(timestamp);
    renderCosmosPanorama(motion);
    if (!cosmosLastDrawTime || timestamp - cosmosLastDrawTime >= 32) {
      cosmosLastDrawTime = timestamp;
      drawCosmosStarfield(timestamp, motion);
    }
    cosmosParallaxFrame = window.requestAnimationFrame(renderCosmosParallax);
  };

  const scheduleCosmosParallax = (x, y) => {
    if (!shouldAnimateCosmos()) return;
    cosmosTargetX = Math.max(-1, Math.min(1, x));
    cosmosTargetY = Math.max(-1, Math.min(1, y));
    if (!cosmosParallaxFrame) cosmosParallaxFrame = window.requestAnimationFrame(renderCosmosParallax);
  };

  const resetCosmosParallax = () => {
    cosmosTargetX = 0;
    cosmosTargetY = 0;
    if (shouldAnimateCosmos()) {
      if (!cosmosParallaxFrame) cosmosParallaxFrame = window.requestAnimationFrame(renderCosmosParallax);
      return;
    }
    cosmosPointerX = 0;
    cosmosPointerY = 0;
    syncCosmosAnimation();
  };

  const syncCosmosAnimation = () => {
    if (document.documentElement.dataset.themeVariant !== 'cosmos') clearPanoramaCache();
    // Keep a single static scene sized correctly even with reduced motion.
    resizeCosmosStarfield();
    if (shouldAnimateCosmos()) {
      if (!cosmosParallaxFrame) cosmosParallaxFrame = window.requestAnimationFrame(renderCosmosParallax);
      return;
    }
    cosmosPreviousFrame = cosmosLastMotion = cosmosSlowUntil = 0;
    if (cosmosParallaxFrame) window.cancelAnimationFrame(cosmosParallaxFrame);
    cosmosParallaxFrame = 0;
  };

  const pauseCosmosForInteraction = () => {
    if (document.documentElement.dataset.themeVariant !== 'cosmos') return;
    window.clearTimeout(cosmosInteractionTimer);
    cosmosInteractionTimer = window.setTimeout(() => {
      cosmosInteractionTimer = 0;
      syncCosmosAnimation();
    }, 180);
    syncCosmosAnimation();
  };

  const scheduleCosmosResize = () => {
    clearPanoramaCache();
    if (cosmosResizeFrame) return;
    cosmosResizeFrame = window.requestAnimationFrame(() => {
      cosmosResizeFrame = 0;
      resizeCosmosStarfield();
    });
  };

  const updateCosmosParallax = (event) => {
    if (!cosmosParallax || !shouldAnimateCosmos() || event.pointerType === 'touch') return;
    scheduleCosmosParallax((event.clientX / Math.max(1, window.innerWidth) - .5) * 2, (event.clientY / Math.max(1, window.innerHeight) - .5) * 2);
  };

  const setCosmosWindowFocused = (focused) => {
    cosmosWindowFocused = focused;
    if (focused) syncCosmosAnimation();
    else resetCosmosParallax();
  };

  const bindCosmosBackground = (app, onMotionChange) => {
    window.addEventListener('pointermove', updateCosmosParallax, { passive: true });
    window.addEventListener('resize', scheduleCosmosResize, { passive: true });
    document.documentElement.addEventListener('pointerleave', resetCosmosParallax);
    window.addEventListener('blur', () => setCosmosWindowFocused(false));
    window.addEventListener('focus', () => setCosmosWindowFocused(true));
    app.addEventListener('scroll', pauseCosmosForInteraction, { capture: true, passive: true });
    app.addEventListener('input', pauseCosmosForInteraction, { passive: true });
    document.addEventListener('visibilitychange', syncCosmosAnimation);
    motionPreference.addEventListener?.('change', () => {
      resetCosmosParallax();
      syncCosmosAnimation();
      onMotionChange();
    });
  };

  return { loadCosmosPanorama, loadCosmosCatalog, syncCosmosAnimation, resetCosmosParallax, bindCosmosBackground };
};
})();
