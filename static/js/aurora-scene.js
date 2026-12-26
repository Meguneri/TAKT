// «Северное сияние». The landscape is drawn in the 1480 × 1024 coordinates
// of the original Takt concept. Wide screens see more of the same sky.
(() => {
  'use strict';
  const {sin, cos, exp, abs, min, max, floor, round, sqrt, PI} = Math;
  const random = seed => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const mix = (a, b, k) => a + (b - a) * k;
  const clamp = x => min(1, max(0, x));
  function surface(w, h) {
    if (typeof document === 'undefined') return new OffscreenCanvas(w, h).getContext('2d');
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas.getContext('2d');
  }
  function gradient(g, y, end, ...colors) {
    const fill = g.createLinearGradient(0, y, 0, end);
    colors.forEach((c, i) => fill.addColorStop(i / (colors.length - 1), c));
    return fill;
  }
  function glow(g, x, y, size, color) {
    const fill = g.createRadialGradient(x, y, 0, x, y, size);
    fill.addColorStop(0, color);
    fill.addColorStop(1, color.slice(0, 7) + '00');
    g.fillStyle = fill;
    g.fillRect(x - size, y - size, size * 2, size * 2);
  }
  function noiseTable(seed) {
    const rnd = random(seed);
    const values = Float32Array.from({length: 4096}, () => rnd() * 2 - 1);
    return x => {
      const n = floor(x), t = x - n;
      return mix(values[n & 4095], values[(n + 1) & 4095], t * t * (3 - 2 * t));
    };
  }
  function view(w, h) {
    const span = min(2120, max(810, 1024 * w / h));
    const left = 740 - span / 2 + 120 * clamp(1 - w / h);
    const sx = w / span, sy = h / 1024;
    return {w, h, span, left, sx, sy, unit: sqrt(sx * sy)};
  }
  function sky({w, h, span, left, sx, sy, unit}) {
    const g = surface(w, h);
    g.setTransform(sx, 0, 0, sy, -left * sx, 0);
    g.fillStyle = gradient(g, 0, 1024, '#06091d', '#171849', '#303273', '#572b69', '#120f30');
    g.fillRect(left - 1, 0, span + 2, 1024);
    glow(g, 585, 483, 568, '#9928c56b');
    glow(g, 1290, 283, 475, '#007cbb78');
    glow(g, 165, 650, 483, '#7253c856');
    g.save();
    g.translate(747, 844);
    g.scale(1, .285);
    glow(g, 0, 0, 1070, '#ef7ca54d');
    g.restore();
    g.resetTransform();
    const rnd = random(813);
    // A distant, stationary dusting of faint points anchors the moving stars.
    g.fillStyle = '#dcddff';
    for (let i = 0; i < 4600; i++) {
      const size = max(.65, unit * (.2 + rnd() * .38));
      g.globalAlpha = .1 + rnd() * .36;
      g.fillRect(rnd() * w, rnd() * h * .79, size, size);
    }
    g.globalAlpha = 1;
    // Dither the very dark gradients once, never per animation frame.
    const tile = surface(251, 251), grain = tile.createImageData(251, 251);
    for (let i = 0; i < grain.data.length; i += 4) {
      grain.data[i] = grain.data[i+1] = grain.data[i+2] = rnd() * 255;
      grain.data[i+3] = 18;
    }
    tile.putImageData(grain, 0, 0);
    g.globalCompositeOperation = 'overlay';
    g.fillStyle = g.createPattern(tile.canvas, 'repeat');
    g.fillRect(0, 0, w, h);
    return g.canvas;
  }

  function forest({w, h, left, sx, sy, unit}) {
    // Only the lower part of the image needs an occlusion layer.
    const height = Math.ceil(h * .42);
    const g = surface(w, height);
    const rnd = random(173), rough = noiseTable(31);
    const tones = [
      ['#37235c', '#774071'], ['#251948', '#462556'],
      ['#141030', '#281a42'], ['#090a20', '#07091a']
    ];
    for (let j = 0; j < tones.length; j++) {
      const ridge = px => {
        const x = px / sx + left;
        const y = 810 + 50*j + sin(x*.006+j)*37 + cos(x*.021+j*.7)*11 +
          sin(x*.051)*6 - 100*abs((x-740)/740) + 4*rough(x*.092+j*307) + 1.35*rough(x*.38);
        return y * sy - h + height;
      };
      g.fillStyle = gradient(g, ridge(w / 2) - 80*sy, ridge(w / 2) + 125*sy, ...tones[j]);
      g.beginPath();
      g.moveTo(-1, height);
      for (let px = 0; px <= w; px++) g.lineTo(px, ridge(px));
      g.lineTo(w + 1, height);
      g.closePath();
      // Small batches keep software rasterisers from tessellating the
      // entire mountain and every tree as one intersecting path.
      g.fill();
      g.beginPath();
      let trees = 0;
      for (let px = -3; px < w + 3; px += max(.65, unit*(.72 + rnd()*(1 + j*.44)))) {
        if (trees++ === 64) { g.fill(); g.beginPath(); trees = 1; }
        const y = ridge(px) + unit;
        const tall = (2.5 + rnd()**2 * (4.6 + 2.7*j)) * unit;
        const half = tall * (.095 + rnd()*.098);
        g.moveTo(px, y - tall);
        for (let k = 1; k <= 4; k++) {
          g.lineTo(px + half*k*.25, y - tall*(1-k*.25));
          g.lineTo(px + half*k*.11, y - tall*(1-k*.25));
        }
        for (let k = 4; k >= 1; k--) {
          g.lineTo(px - half*k*.25, y - tall*(1-k*.25));
          g.lineTo(px - half*(k-1)*.11, y - tall*(1-(k-1)*.25));
        }
        g.closePath();
      }
      g.fill();
    }
    return g.canvas;
  }

  // Only six rows of coefficients change each frame. Let the GPU sample the
  // vertical light profiles instead of uploading a full 4K image every frame.
  function lightRenderer() {
    if (typeof OffscreenCanvas === 'undefined') return null;
    const layer = new OffscreenCanvas(1, 1);
    if (!layer.transferToImageBitmap) return null;
    const gl = layer.getContext('webgl2', {alpha:false, antialias:false, depth:false, failIfMajorPerformanceCaveat:true});
    if (!gl) return null;
    const program = gl.createProgram();
    function compile(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, '#version 300 es' + source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    compile(gl.VERTEX_SHADER, `
      void main() {
        vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
        gl_Position = vec4(corner * 2. - 1., 0., 1.);
      }`);
    compile(gl.FRAGMENT_SHADER, `
      precision highp float;
      uniform highp sampler2D columns;
      uniform sampler2D profile;
      uniform float height;
      out vec4 color;
      void main() {
        float y = 1024. * (1. - gl_FragCoord.y / height);
        vec3 sum = vec3(0.);
        for (int i = 0; i < 3; i++) {
          ivec2 pos = ivec2(int(gl_FragCoord.x), i * 2);
          vec4 shape = texelFetch(columns, pos, 0);
          vec4 dye = texelFetch(columns, pos + ivec2(0, 1), 0);
          float u = (192.5 + (shape.x - y) * shape.y) / 1024.;
          vec3 light = texture(profile, vec2(u, .5)).rgb;
          float rim = light.b * shape.w;
          sum += dye.rgb * (.42 * light.r + shape.z * light.g + rim) + dye.a * rim;
        }
        color = vec4(sum, 1.);
      }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return null;
    }
    gl.useProgram(program);
    function bind(unit, name, filter) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
    }
    bind(1, 'profile', gl.LINEAR);
    bind(0, 'columns', gl.NEAREST);
    let frame;
    function resize(w, h, halo, ray, edge) {
      layer.width = w;
      layer.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform1f(gl.getUniformLocation(program, 'height'), h);
      const table = new Uint8Array(1024*4);
      for (let i = 0; i < 1024; i++) {
        table[4*i] = round(halo[i]*255);
        table[4*i+1] = round(ray[i]*255);
        table[4*i+2] = round(edge[i]*255);
      }
      gl.activeTexture(gl.TEXTURE1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, table);
      gl.activeTexture(gl.TEXTURE0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, 6, 0, gl.RGBA, gl.FLOAT, null);
    }
    function render(data) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, layer.width, 6, gl.RGBA, gl.FLOAT, data);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frame?.close();
      frame = layer.transferToImageBitmap();
      return frame;
    }
    return {
      resize, render, lost: () => gl.isContextLost(),
      dispose() {
        frame?.close();
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    };
  }

  // The table represents a cross section of a curtain of light. Both render
  // paths share the light, colour and motion calculations.
  function aurora(v, gpu) {
    const tilt = .135, pad = 74;
    const width = min(round(v.w * (1 + 2 * pad / v.span)), gpu ? 4096 : 1536);
    const height = gpu ? v.h : min(v.h, 328);
    const columns = gpu ? new Float32Array(width * 24) : null;
    const g = gpu ? null : surface(width, height);
    const field = g?.createImageData(width, height), pixels = field?.data;
    const reset = pixels ? new Uint32Array(pixels.buffer) : null;
    let image = g?.canvas;
    const halo = new Float32Array(1024), ray = new Float32Array(1024), edge = new Float32Array(1024);
    for (let i = 0; i < halo.length; i++) {
      const u = (i - 192) / 660;
      const fade = clamp(i/108) * clamp((1023-i)/200);
      halo[i] = (exp(-abs(u)*8) * .48 + exp(-abs(u)*3.8) * .13) * fade;
      ray[i] = (u > 0 ? exp(-u*3.15) : exp(-((u*19)**2))) * fade;
      edge[i] = exp(-((u*29)**2));
    }
    gpu?.resize(width, height, halo, ray, edge);
    const ribbons = [
      // elevation, slope, initial phase, height, intensity, colours west to east
      [660, -435, .45, 1.15, 1, [[109,99,255],[197,99,255],[120,93,255],[31,220,255]]],
      [625, -293, 1.34, 1.4, .64, [[171,122,255],[116,115,255],[74,128,255],[45,245,211]]],
      [825, -480, .35, .68, .89, [[97,105,255],[210,86,255],[255,97,172],[32,219,255]]]
    ];
    const noise = noiseTable(557);
    function illuminate(col, bottom, length, light, strength, shaft, r, green, blue) {
      const center = bottom * height / 1024;
      const step = 660 * 1024 / (height * length);
      const low = min(height-1, floor(center + 192/step));
      let idx = 192 + (center-low)*step;
      for (let n = (low*width + col)*4; idx < 1024 && n >= 0; n -= width*4, idx += step) {
        const z = idx | 0;
        const line = edge[z]*light;
        const lum = strength * (.42*halo[z] + shaft*ray[z] + line);
        const gleam = strength*line*49;
        pixels[n] += r*lum + gleam;
        pixels[n+1] += green*lum + gleam;
        pixels[n+2] += blue*lum + gleam;
      }
    }
    function update(elapsed) {
      // Slow only the curtains. Star twinkle and pointer easing use real time.
      const time = elapsed * .85;
      reset?.fill(0xff000000);
      let row = 0;
      for (const [y0, slope, phase, scale, power, colors] of ribbons) {
        const sweep = time * .19 + phase * 5;
        const offset = phase * 1827;
        for (let col = 0; col < width; col++) {
          const x0 = v.left - pad + col / width * (v.span + pad*2);
          let x = x0, y;
          // Intersect a slanted ray with the original landscape-space curve.
          for (let k = 0; k < 3; k++) {
            const t = x / 1480;
            y = y0 + slope*t + sin(7.7*t+phase)*121 + sin(14.2*t+phase)*56 + cos(23*t)*17;
            x = x0 + (y-512)*tilt;
          }
          const p = x + offset, u = p + time * 6 + 23*sin(.012*p + sweep);
          const fold = noise(.018*u) + .35*noise(.049*u) + .11*noise(.11*u);
          const wave = 12*sin(x*.012+sweep) + 6*sin(x*.031-.68*sweep) + 4.5*fold;
          const bottom = y + wave;
          const stream = u + 5*fold + 4*sin(x*.046 - time*.23);
          const silk = .51*noise(stream*.14) + .35*noise(stream*.37) + .14*noise(stream*.77);
          const pulse = .5+.5*cos(.013*x - time*.46 + 1.6*noise(.004*p) + offset);
          const falloff = 1 - .62*clamp((x - 1350)/300);
          const strength = power * falloff * (.72 + .35*pulse + .22*fold + .085*sin(x*.009 + time*.45));
          const shaft = .45 + .30*silk + .13*noise(.077*u) + .29*max(0,silk)**2;
          const light = .087 + pulse**4*.21 + .075*fold;
          const length = scale * (232 + 31*sin(.021*x+sweep) + 65*sin(x*.005) + 41*fold + 38*silk);
          const hue = x/1480 + .035*sin(sweep + x*.006) + .016*fold;
          const band = hue < .37 ? 0 : hue < .65 ? 1 : 2;
          const t = clamp(band === 0 ? (hue-.105)/.265 : band === 1 ? (hue-.37)/.28 : (hue-.65)/.155);
          const k = t*t*(3-2*t), a = colors[band], b = colors[band+1];
          const r = mix(a[0],b[0],k), green = mix(a[1],b[1],k), blue = mix(a[2],b[2],k);
          if (gpu) {
            const n = row + col*4;
            columns[n] = bottom;
            columns[n+1] = 660/length;
            columns[n+2] = shaft;
            columns[n+3] = light;
            const tint = n + width*4;
            columns[tint] = r*strength/255;
            columns[tint+1] = green*strength/255;
            columns[tint+2] = blue*strength/255;
            columns[tint+3] = 49*strength/255;
            continue;
          }
          illuminate(col, bottom, length, light, strength, shaft, r, green, blue);
        }
        row += width*8;
      }
      if (gpu) image = gpu.render(columns);
      else g.putImageData(field, 0, 0);
    }
    function paint(ctx) {
      ctx.setTransform(v.sx, 0, tilt*v.sx, v.sy, -(pad+512*tilt)*v.sx, 0);
      ctx.drawImage(image, 0, 0, v.span + 2*pad, 1024);
      ctx.resetTransform();
    }
    return {update, paint};
  }

  function starSprites() {
    const g = surface(4*96, 3*96);
    ['#b5ceff', '#f5e6ff', '#9bfffa', '#ffcfb3'].forEach((color, i) => {
      const x = i*96 + 48;
      for (let j = 0; j < 3; j++) {
        const y = j*96 + 48;
        if (j > 0) {
          glow(g, x, y, 45, color+'1f');
          glow(g, x, y, 19, color+'6b');
        }
        if (j === 2) {
          g.save();
          g.translate(x, y);
          for (let arm = 0; arm < 4; arm++) {
            g.rotate(PI/2);
            g.fillStyle = gradient(g, 0, -44, '#ffffffff', color+'61', color+'00');
            g.beginPath();
            g.moveTo(-2.8, 0);
            g.lineTo(0, arm%2 ? -45 : -31);
            g.lineTo(2.8, 0);
            g.fill();
          }
          g.restore();
        }
        glow(g, x, y, 10, color+'ff');
        g.fillStyle = '#ffffff';
        g.beginPath();
        g.arc(x, y, 4.4, 0, PI*2);
        g.fill();
      }
    });
    return g.canvas;
  }
  function stars({w,h,left,span,sx,sy,unit}) {
    const atlas = starSprites();
    // Seed at the star pass of the original painting. Use another sequence
    // for motion so twinkle changes never rearrange the constellations.
    const source = random(2894923693), rnd = random(908);
    // Pick the foreground once, independently of framing, twinkle and colour.
    const foreground = random(221);
    const points = [];
    const add = (x, y, r) => {
      const depth = clamp(.63*r/1.64 + rnd()*.49);
      const tint = rnd(), phase = rnd()*PI*2, frequency = .77 + rnd()*1.3;
      const color = tint < .46 ? 0 : tint < .87 ? 1 : tint < .965 ? 2 : 3;
      const size = max(6, (r**1.25 * 13 + 1.1) * unit);
      const type = r > 1.595 ? 2 : r > 1.23 ? 1 : 0;
      const distance = foreground() < .5*depth ? (3 + 46*depth**2) * min(unit, w/1000) : 0;
      if (x > left - 95 && x < left + span + 95) {
        points.push({x:(x-left)*sx, y:y*sy, size, phase, frequency, distance, color, type});
      }
    };
    for (let i=0; i<1250; i++) add(source()*1480, source()*820, source()**4*1.36+.28);
    for (let i=0; i<850; i++) {
      add((i%2 ? 1480 : -440) + rnd()*440, rnd()*870-50, rnd()**4*1.36+.28);
    }
    for (let i=0; i<84; i++) add(rnd()*1480, rnd()*55-55, rnd()**4*1.32+.28);
    return (ctx, time, dx, dy) => {
      for (const s of points) {
        const phase = s.phase + s.frequency*time;
        const twinkle = .5 + .32*sin(phase) + .18*sin(phase*1.73 + s.phase);
        const size = s.size * (.89 + .23*twinkle);
        const x = s.x - dx*s.distance - size/2;
        const y = s.y - dy*s.distance*.68 - size/2;
        ctx.globalAlpha = min(1, (s.type ? .48 : .25) + twinkle*.66);
        ctx.drawImage(atlas, s.color*96, s.type*96, 96, 96, x, y, size, size);
      }
      ctx.globalAlpha = 1;
    };
  }

  // Both paths build the same layers. With no worker, let input run between
  // the expensive steps, and drop cancelled work before allocating the next.
  async function makeScene(w, h, gpu, pause) {
    const v = view(w, h);
    if (pause && !await pause()) return null;
    const base = sky(v);
    if (pause && !await pause()) return null;
    const trees = forest(v);
    if (pause && !await pause()) return null;
    const sparkle = stars(v);
    const curtain = aurora(v, gpu);
    return {w, h, base, curtain, trees, sparkle};
  }
  const yieldToInput = () => globalThis.scheduler?.yield?.() || new Promise(resolve => setTimeout(resolve, 0));
  function paint(ctx, {h, base, curtain, trees, sparkle}, time, dx, dy) {
    ctx.drawImage(base, 0, 0);
    ctx.globalCompositeOperation = 'screen';
    curtain.paint(ctx);
    ctx.globalCompositeOperation = 'source-over';
    sparkle(ctx, time, dx, dy);
    ctx.drawImage(trees, 0, h-trees.height);
  }
  // A profile needs a single frame, without a WebGL context or input listeners.
  async function paintStill(canvas) {
    const ctx = canvas.getContext('2d', {alpha:false});
    if (!ctx) return false;
    const scene = await makeScene(canvas.width, canvas.height, null, async () => { await yieldToInput(); return true; });
    scene.curtain.update(0);
    paint(ctx, scene, 0, 0, 0);
    return true;
  }

  // In a worker, each frame is assembled off the UI thread. Keep this same
  // renderer as the fallback for WebViews that disallow workers or WebGL.
  function renderer(canvas, useGPU = true) {
    const ctx = canvas.getContext('2d', {alpha:false});
    if (!ctx) throw new Error('Canvas unavailable');
    let scene, gpu = null, lastLight = -1;
    if (useGPU) {
      try { gpu = lightRenderer(); } catch { /* Software rendering. */ }
    }
    async function render({w, h, time, dx, dy, wallpaper}, pause) {
      const resized = scene?.w !== w || scene.h !== h;
      if (resized) {
        try {
          scene = await makeScene(w, h, gpu, pause);
        } catch (error) {
          if (!gpu) throw error;
          gpu.dispose();
          gpu = null;
          scene = await makeScene(w, h, null, pause);
        }
        if (!scene) return false;
        lastLight = -1;
      }
      if (time - lastLight >= (wallpaper ? .07 : .043)) {
        try {
          scene.curtain.update(time);
          if (gpu?.lost()) throw new Error('Graphics context lost');
        } catch (error) {
          if (!gpu) throw error;
          gpu.dispose();
          gpu = null;
          scene.curtain = aurora(view(w, h), null);
          scene.curtain.update(time);
        }
        lastLight = time;
      }
      if (resized) {
        // Do not clear the currently displayed frame until its replacement
        // is ready. A cancelled resize is retried if the scene is visible again.
        if (pause && !await pause()) { scene = null; return false; }
        canvas.width = w;
        canvas.height = h;
      }
      paint(ctx, scene, time, dx, dy);
      return true;
    }
    return {render, dispose() { gpu?.dispose(); scene = null; }};
  }

  if (typeof document === 'undefined') {
    const canvas = new OffscreenCanvas(1, 1);
    const scene = renderer(canvas);
    self.onmessage = async ({data}) => {
      try {
        await scene.render(data);
        const picture = canvas.transferToImageBitmap();
        self.postMessage(picture, [picture]);
      } catch { self.postMessage(null); } // Ask the UI for its software path.
    };
    return;
  }
  // A same-origin, versioned script works with the native and web CSP.
  const source = document.currentScript?.src;
  function mount(canvas, {input = canvas, wallpaper = false} = {}) {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const listeners = new AbortController();
    let w = 0, h = 0, dx = 0, dy = 0, tx = 0, ty = 0, point = null;
    let frame = 0, previous = 0, time = 0, resizeTimer = 0, startTimer = 0;
    let visible = true, busy = false, dirty = false, worker, direct, output;
    // IntersectionObserver still counts an obscured canvas as visible. Keep
    // its last frame while a photo or movie owns the screen.
    const covered = () => wallpaper && document.body.classList.contains('media-viewer-open');
    let obscured = covered();
    const active = () => visible && !obscured && !document.hidden && !listeners.signal.aborted;
    function fallback() {
      clearTimeout(startTimer);
      worker?.terminate();
      worker = null;
      busy = false;
      if (!listeners.signal.aborted) sync();
    }
    if (wallpaper && source && typeof Worker === 'function' && typeof OffscreenCanvas === 'function'
        && OffscreenCanvas.prototype.transferToImageBitmap) {
      try {
        worker = new Worker(source, {name:'takt-aurora'});
        worker.onerror = event => { event.preventDefault(); fallback(); };
        worker.onmessageerror = fallback;
        worker.onmessage = ({data:picture}) => {
          clearTimeout(startTimer);
          if (!picture) { fallback(); return; }
          busy = false;
          // A resize or a reduced-motion change can race an in-flight frame.
          if (!dirty && active() && picture.width === w && picture.height === h) {
            if (!output) output = canvas.getContext('2d', {alpha:false});
            if (canvas.width !== w) canvas.width = w;
            if (canvas.height !== h) canvas.height = h;
            output?.drawImage(picture, 0, 0);
            if (!canvas.hasAttribute('data-painted')) canvas.dataset.painted = '';
          }
          picture.close();
          if (dirty) draw();
        };
      } catch { worker = null; }
    }
    const pause = async () => {
      await yieldToInput();
      return active() && !dirty;
    };
    async function draw() {
      if (!active() || !w || !h) return;
      if (busy) { dirty = true; return; }
      dirty = false;
      const args = {w, h, time, dx, dy, wallpaper};
      if (worker) {
        // At most one frame in flight. Never queue pointer events or a backlog
        // of large bitmaps when the graphics device cannot meet the cadence.
        busy = true;
        if (!output) startTimer = setTimeout(fallback, 5000);
        try { worker.postMessage(args); } catch { fallback(); }
        return;
      }
      // Avoid synchronous WebGL readback on a restricted WebView.
      busy = true;
      try {
        if (!direct) direct = renderer(canvas, !wallpaper);
        if (await direct.render(args, wallpaper ? pause : null) && active() && !canvas.hasAttribute('data-painted')) {
          canvas.dataset.painted = '';
        }
      } catch {
        // The CSS sky remains usable even when 2D contexts are exhausted.
        stop();
        canvas.remove();
      } finally {
        busy = false;
        if (dirty) draw();
      }
    }
    // Retain the last wallpaper frame during direct manipulation. Keep
    // input and tilt targets live and resume without advancing by the gap.
    let quietUntil = 0, wakeTimer = 0, lastMotion = performance.now();
    function cancelTick() {
      cancelAnimationFrame(frame);
      clearTimeout(wakeTimer);
      frame = wakeTimer = 0;
    }
    function schedule(wait = 0) {
      if (!active() || reduced.matches || frame || wakeTimer) return;
      if (wait > 0) {
        wakeTimer = setTimeout(() => { wakeTimer = 0; schedule(); }, wait);
      } else frame = requestAnimationFrame(tick);
    }
    function yieldWallpaper() {
      quietUntil = performance.now() + 320;
      // One wake-up for the whole scroll burst, no per-event timer churn.
      if (frame) { cancelTick(); schedule(320); }
    }
    function wakeMotion() {
      if (wakeTimer && performance.now() >= quietUntil) {
        cancelTick();
        schedule();
      }
    }
    function tick(now) {
      frame = 0;
      if (!active() || reduced.matches) return;
      if (now < quietUntil) { previous = now; schedule(quietUntil - now); return; }
      const moving = point || abs(dx-tx) + abs(dy-ty) > .001;
      if (moving) lastMotion = now;
      // Keep the sky live at full resolution. Save GPU work when there is
      // no parallax to follow, and wake immediately for a new motion sample.
      const idle = wallpaper && !moving && now-lastMotion >= 4000;
      const period = moving ? 15 : idle ? (handheld ? 120 : 90) : wallpaper ? 40 : 30;
      const elapsed = now - previous;
      if (busy || resizeTimer) { schedule(idle ? period : 12); return; }
      // Idle frames are already rate-limited by the timer below. A frame
      // timestamp can precede its callback by one refresh, so gating it
      // again here would often request a second frame for the same paint.
      if (!idle && elapsed < period-1) { schedule(period-elapsed-5); return; }
      if (point) {
        const box = canvas.getBoundingClientRect();
        if (box.width && box.height) {
          tx = 2*clamp((point.x-box.left)/box.width)-1;
          ty = 2*clamp((point.y-box.top)/box.height)-1;
        }
        point = null;
      }
      previous = now;
      const dt = min(idle ? .15 : .1, elapsed / 1000);
      time += dt;
      const follow = 1 - exp(-dt*6.7);
      dx += (tx-dx)*follow;
      dy += (ty-dy)*follow;
      draw();
      schedule(idle ? period : moving ? 0 : period-8);
    }
    function sync() {
      cancelTick();
      if (!w || !h || !active()) return;
      if (reduced.matches) {
        point = null;
        dx = dy = tx = ty = 0;
      }
      draw();
      if (!reduced.matches) {
        previous = performance.now();
        schedule();
      }
    }
    function measure() {
      resizeTimer = 0;
      if (listeners.signal.aborted) return;
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = min(devicePixelRatio || 1, 3840/max(width,height), sqrt(3840*2160/(width*height)));
      const nextW = max(1,round(width*ratio)), nextH = max(1,round(height*ratio));
      if (w === nextW && h === nextH) return;
      w = nextW;
      h = nextH;
      sync();
    }
    function resize() {
      // Keep the previous frame stretched by CSS while the window is dragged.
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(measure, 100);
    }
    function move(e) {
      if (reduced.matches || !active() || e.isPrimary === false) return;
      point = {x:e.clientX, y:e.clientY};
      wakeMotion();
    }
    function rest(e) {
      if (e.type === 'pointerup' && e.pointerType === 'mouse') return;
      point = null;
      tx = ty = 0;
    }
    const opts = {signal:listeners.signal,passive:true};
    if (wallpaper) {
      for (const scroller of document.querySelectorAll('.message-area, .inbox-list')) {
        scroller.addEventListener('scroll', yieldWallpaper, opts);
      }
      const composer = document.querySelector('.composer');
      composer?.addEventListener('input', yieldWallpaper, opts);
      composer?.addEventListener('keydown', yieldWallpaper, opts);
      composer?.addEventListener('pointerdown', yieldWallpaper, opts);
    }
    const handheld = wallpaper && (document.documentElement.dataset.nativePlatform === 'android'
      || matchMedia('(pointer: coarse)').matches);
    if (handheld) {
      let base = null;
      const reset = () => { base = null; tx = ty = 0; };
      // Gravity follows tilt, while the acceleration component adds a small
      // displacement when walking. The existing frame loop eases both axes.
      const motion = event => {
        const a = event.accelerationIncludingGravity;
        if (!active() || reduced.matches || !a || ![a.x,a.y,a.z].every(Number.isFinite)) return;
        if (!base) base = {x:a.x,y:a.y,z:a.z};
        const x = (a.x-base.x)/5, y = (a.y-base.y-(a.z-base.z)*.5)/5;
        const angle = (screen.orientation?.angle || 0)*PI/180;
        const axis = v => abs(v)<.035 ? 0 : max(-1,min(1,v));
        tx = axis(x*cos(angle)-y*sin(angle)); ty = axis(-y*cos(angle)-x*sin(angle));
        if (abs(dx-tx) + abs(dy-ty) > .001) wakeMotion();
      };
      const track = () => {
        reset();
        window.removeEventListener('devicemotion',motion);
        if (active() && !reduced.matches) window.addEventListener('devicemotion',motion,opts);
      };
      document.addEventListener('visibilitychange',track,opts);
      reduced.addEventListener('change',track,opts);
      screen.orientation?.addEventListener?.('change',reset,opts);
      track();
    } else {
      input.addEventListener('pointermove',move,opts);
      input.addEventListener('pointerdown',move,opts);
      input.addEventListener('pointerup',rest,opts);
      input.addEventListener('pointercancel',rest,opts);
      (input === window ? document.documentElement : input).addEventListener('pointerleave',rest,opts);
    }
    window.addEventListener('blur',rest,opts);
    window.addEventListener('resize',resize,opts);
    document.addEventListener('visibilitychange',sync,opts);
    reduced.addEventListener('change',sync,opts);
    const size = new ResizeObserver(resize);
    size.observe(canvas);
    const visibility = new IntersectionObserver(([entry]) => {
      if (visible === entry.isIntersecting) return;
      visible = entry.isIntersecting;
      sync();
    });
    visibility.observe(canvas);
    const viewer = wallpaper ? new MutationObserver(() => {
      if (obscured === covered()) return;
      obscured = covered();
      sync();
    }) : null;
    viewer?.observe(document.body, {attributeFilter:['class']});
    function stop() {
      listeners.abort();
      size.disconnect();
      visibility.disconnect();
      viewer?.disconnect();
      clearTimeout(resizeTimer);
      clearTimeout(startTimer);
      cancelTick();
      worker?.terminate();
      direct?.dispose();
    }
    measure();
    return stop;
  }
  globalThis.TaktAurora = {mount, paintStill};
})();
