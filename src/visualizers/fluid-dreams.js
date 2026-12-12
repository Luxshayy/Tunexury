import * as THREE from 'three';
import { themeStyle, applyPalette, paletteUniforms } from './theme-style.js';

/**
 * FLUID DREAMS — a real-time GPU fluid simulation (stable fluids):
 *   splat → curl → vorticity confinement → divergence → Jacobi pressure solve →
 *   gradient subtraction (incompressibility) → semi-Lagrangian advection of
 *   velocity and dye, all in half-float render targets.
 *
 * Audio drives the forces:
 *   mid     → two Lissajous emitters stir the fluid continuously (flowing motion)
 *   bass    → outward pushes from the centre; every beat fires a radial burst (expansion)
 *   treble  → fine splats + stronger vorticity → surface detail; also sharpens the
 *             surface shading in the display pass
 * Colours cycle through the palette over time; each theme has its own display pass.
 * If float render targets are unavailable, a shader-only domain-warp flow is used.
 */
const QUALITY = {
  performance: { sim: 96, dye: 384, iterations: 12 },
  balanced: { sim: 128, dye: 640, iterations: 18 },
  high: { sim: 176, dye: 1024, iterations: 24 },
};

const BASE_VERTEX = /* glsl */ `
  uniform vec2 texelSize;
  varying vec2 vUv, vL, vR, vT, vB;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    vL = vUv - vec2(texelSize.x, 0.0);
    vR = vUv + vec2(texelSize.x, 0.0);
    vT = vUv + vec2(0.0, texelSize.y);
    vB = vUv - vec2(0.0, texelSize.y);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAG = {
  splat: /* glsl */ `
    uniform sampler2D uTarget; uniform float aspectRatio, radius; uniform vec3 color; uniform vec2 point;
    varying vec2 vUv;
    void main() {
      vec2 p = vUv - point; p.x *= aspectRatio;
      vec3 splat = exp(-dot(p, p) / radius) * color;
      gl_FragColor = vec4(texture2D(uTarget, vUv).xyz + splat, 1.0);
    }`,
  advection: /* glsl */ `
    uniform sampler2D uVelocity, uSource; uniform vec2 texelSize; uniform float dt, dissipation;
    varying vec2 vUv;
    void main() {
      vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;
      gl_FragColor = texture2D(uSource, coord) / (1.0 + dissipation * dt);
    }`,
  divergence: /* glsl */ `
    uniform sampler2D uVelocity; varying vec2 vUv, vL, vR, vT, vB;
    void main() {
      float L = texture2D(uVelocity, vL).x, R = texture2D(uVelocity, vR).x;
      float T = texture2D(uVelocity, vT).y, B = texture2D(uVelocity, vB).y;
      vec2 C = texture2D(uVelocity, vUv).xy;
      if (vL.x < 0.0) L = -C.x; if (vR.x > 1.0) R = -C.x;
      if (vT.y > 1.0) T = -C.y; if (vB.y < 0.0) B = -C.y;
      gl_FragColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
    }`,
  curl: /* glsl */ `
    uniform sampler2D uVelocity; varying vec2 vUv, vL, vR, vT, vB;
    void main() {
      float L = texture2D(uVelocity, vL).y, R = texture2D(uVelocity, vR).y;
      float T = texture2D(uVelocity, vT).x, B = texture2D(uVelocity, vB).x;
      gl_FragColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
    }`,
  vorticity: /* glsl */ `
    uniform sampler2D uVelocity, uCurl; uniform float curl, dt;
    varying vec2 vUv, vL, vR, vT, vB;
    void main() {
      float L = texture2D(uCurl, vL).x, R = texture2D(uCurl, vR).x;
      float T = texture2D(uCurl, vT).x, B = texture2D(uCurl, vB).x;
      float C = texture2D(uCurl, vUv).x;
      vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
      force /= length(force) + 0.0001;
      force *= curl * C;
      force.y *= -1.0;
      vec2 vel = texture2D(uVelocity, vUv).xy + force * dt;
      gl_FragColor = vec4(clamp(vel, -1000.0, 1000.0), 0.0, 1.0);
    }`,
  pressure: /* glsl */ `
    uniform sampler2D uPressure, uDivergence; varying vec2 vUv, vL, vR, vT, vB;
    void main() {
      float L = texture2D(uPressure, vL).x, R = texture2D(uPressure, vR).x;
      float T = texture2D(uPressure, vT).x, B = texture2D(uPressure, vB).x;
      float div = texture2D(uDivergence, vUv).x;
      gl_FragColor = vec4((L + R + B + T - div) * 0.25, 0.0, 0.0, 1.0);
    }`,
  gradient: /* glsl */ `
    uniform sampler2D uPressure, uVelocity; varying vec2 vUv, vL, vR, vT, vB;
    void main() {
      float L = texture2D(uPressure, vL).x, R = texture2D(uPressure, vR).x;
      float T = texture2D(uPressure, vT).x, B = texture2D(uPressure, vB).x;
      vec2 vel = texture2D(uVelocity, vUv).xy - vec2(R - L, T - B);
      gl_FragColor = vec4(vel, 0.0, 1.0);
    }`,
  clear: /* glsl */ `
    uniform sampler2D uTexture; uniform float value; varying vec2 vUv;
    void main() { gl_FragColor = value * texture2D(uTexture, vUv); }`,
};

const DISPLAY = /* glsl */ `
  uniform sampler2D uDye;
  uniform vec2 texelSize;
  uniform float uStyle, uTreble, uTime, uTransient, uAlphaMode;
  uniform vec3 uPrimary, uSecondary, uHighlight, uBackground;
  varying vec2 vUv;
  float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
  void main() {
    vec3 raw = texture2D(uDye, vUv).rgb;
    // Filmic-ish tone curve: dense dye saturates gracefully instead of clipping flat.
    // Faint residue is cut so the dark background stays clean between ribbons.
    vec3 c = 1.0 - exp(-max(raw - 0.03, 0.0) * 1.8);
    // Surface normal from dye density: treble sharpens the relief.
    vec2 px = texelSize * (2.0 - uTreble);
    float l = lum(texture2D(uDye, vUv - vec2(px.x, 0.0)).rgb), r = lum(texture2D(uDye, vUv + vec2(px.x, 0.0)).rgb);
    float b = lum(texture2D(uDye, vUv - vec2(0.0, px.y)).rgb), t = lum(texture2D(uDye, vUv + vec2(0.0, px.y)).rgb);
    vec3 n = normalize(vec3(l - r, b - t, 0.08 / (0.4 + uTreble * 2.0)));
    vec3 light = normalize(vec3(-0.4, 0.6, 0.7));
    float diffuse = clamp(dot(n, light), 0.0, 1.0);
    float spec = pow(clamp(dot(reflect(-light, n), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 24.0);
    float d = lum(c);
    vec3 col;
    float alpha = 1.0;
    if (uStyle < 0.5) {
      // COSMIC: luminous gas; dense regions bloom toward the highlight colour.
      col = c * (0.75 + diffuse * 0.45) + c * c * 0.5 + uHighlight * spec * (0.15 + uTreble * 0.6) * smoothstep(0.02, 0.2, d);
    } else if (uStyle < 1.5) {
      // CYBERPUNK: posterised neon with chromatic split on transients and scanlines.
      float shift = 0.002 + uTransient * 0.01;
      vec3 split = vec3(1.0 - exp(-texture2D(uDye, vUv + vec2(shift, 0.0)).r * 1.6), c.g, 1.0 - exp(-texture2D(uDye, vUv - vec2(shift, 0.0)).b * 1.6));
      // Lift mid densities before posterising so ribbons read as solid neon bands.
      col = floor(pow(split, vec3(0.6)) * 6.0 + 0.5) / 6.0 * 1.15;
      col += uHighlight * spec * uTreble * 0.8;
      col += uHighlight * smoothstep(0.03, 0.0, abs(d - 0.35)) * 0.6; // contour line
      col *= 0.88 + 0.12 * sin(gl_FragCoord.y * 1.7);
    } else {
      // MINIMAL: ink in water — monochrome density, embossed light, muted accent.
      float ink = smoothstep(0.0, 0.6, d);
      col = mix(uBackground, uPrimary, ink * (0.55 + diffuse * 0.45));
      col = mix(col, uSecondary, smoothstep(0.1, 0.9, c.b - c.r + 0.5) * ink * 0.35);
      col += spec * 0.25 * ink;
      alpha = clamp(ink * 1.4, 0.0, 1.0);
    }
    gl_FragColor = uAlphaMode > 0.5 ? vec4(col, alpha) : vec4(col, 1.0);
  }
`;

/** Shader-only fallback (no float render targets): domain-warped flow. */
const FALLBACK = /* glsl */ `
  uniform float uTime, uBass, uMid, uTreble, uStyle;
  uniform vec2 uResolution;
  uniform vec3 uPrimary, uSecondary, uHighlight, uBackground;
  varying vec2 vUv;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y); }
  float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.02; a *= 0.5; } return v; }
  void main() {
    vec2 p = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0) * (2.2 - uBass * 0.6);
    float t = uTime * 0.12;
    vec2 q = vec2(fbm(p + t), fbm(p + vec2(5.2, 1.3) - t));
    vec2 r = vec2(fbm(p + 3.0 * q + vec2(1.7, 9.2) + t * (1.0 + uMid)), fbm(p + 3.0 * q + vec2(8.3, 2.8)));
    float f = fbm(p + 3.0 * r + uTreble * 0.5);
    vec3 col = mix(uSecondary, uPrimary, clamp(f * f * 2.0, 0.0, 1.0));
    col = mix(col, uHighlight, clamp(length(q) * 0.6 * uTreble, 0.0, 1.0));
    col = mix(uBackground, col, smoothstep(0.2, 0.8, f) * (0.6 + uBass * 0.4));
    gl_FragColor = vec4(col, 1.0);
  }
`;

export class FluidDreams {
  constructor({ renderer, theme, palette, settings, quality, reducedMotion }) {
    this.renderer = renderer;
    this.reducedMotion = reducedMotion;
    this.style = themeStyle(theme);
    this.palette = palette;
    this.settings = { ...settings };
    this.q = QUALITY[quality] || QUALITY.balanced;
    this.width = 1;
    this.height = 1;
    this.time = 0;
    this.emitterPhase = 0;
    this.colorPhase = 0;
    this.burstAngle = 0;
    this._color = new THREE.Color();
    this._colorB = new THREE.Color();

    this.scene = new THREE.Scene();
    this.camera = new THREE.Camera();
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(tri, null);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);

    const caps = renderer.capabilities;
    this.supported = caps.isWebGL2 && (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
    this.palUniforms = paletteUniforms();

    if (this.supported) this._createPrograms();
    else this._createFallback();
    this.setTheme(theme, palette);
  }

  /* ───────────── Setup ───────────── */

  _material(fragmentShader, uniforms, vertexShader = BASE_VERTEX) {
    return new THREE.ShaderMaterial({
      uniforms: { texelSize: { value: new THREE.Vector2() }, ...uniforms },
      vertexShader,
      fragmentShader: `precision highp float;\n${fragmentShader}`,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
  }

  _createPrograms() {
    const tex = () => ({ value: null });
    this.mat = {
      splat: this._material(FRAG.splat, { uTarget: tex(), aspectRatio: { value: 1 }, radius: { value: 0.003 }, color: { value: new THREE.Vector3() }, point: { value: new THREE.Vector2() } }),
      advection: this._material(FRAG.advection, { uVelocity: tex(), uSource: tex(), dt: { value: 0.016 }, dissipation: { value: 1 } }),
      divergence: this._material(FRAG.divergence, { uVelocity: tex() }),
      curl: this._material(FRAG.curl, { uVelocity: tex() }),
      vorticity: this._material(FRAG.vorticity, { uVelocity: tex(), uCurl: tex(), curl: { value: 20 }, dt: { value: 0.016 } }),
      pressure: this._material(FRAG.pressure, { uPressure: tex(), uDivergence: tex() }),
      gradient: this._material(FRAG.gradient, { uPressure: tex(), uVelocity: tex() }),
      clear: this._material(FRAG.clear, { uTexture: tex(), value: { value: 0.8 } }),
      display: this._material(DISPLAY, {
        uDye: tex(), uStyle: { value: 0 }, uTreble: { value: 0 }, uTime: { value: 0 }, uTransient: { value: 0 }, uAlphaMode: { value: 0 },
        ...this.palUniforms,
      }),
    };
    this.mat.display.transparent = true;
  }

  _createFallback() {
    this.fallback = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uBass: { value: 0 }, uMid: { value: 0 }, uTreble: { value: 0 }, uStyle: { value: 0 },
        uResolution: { value: new THREE.Vector2(1, 1) },
        ...this.palUniforms,
      },
      vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `precision highp float;\n${FALLBACK}`,
      depthTest: false,
      depthWrite: false,
    });
    this.fallbackNotice = 'Fluid Dreams is using its simplified shader mode: this device cannot render to floating-point textures.';
  }

  _target(w, h, filter) {
    return new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: filter,
      magFilter: filter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
    });
  }

  _double(w, h, filter) {
    const pair = { read: this._target(w, h, filter), write: this._target(w, h, filter) };
    pair.swap = () => {
      const t = pair.read;
      pair.read = pair.write;
      pair.write = t;
    };
    pair.dispose = () => {
      pair.read.dispose();
      pair.write.dispose();
    };
    pair.texel = new THREE.Vector2(1 / w, 1 / h);
    return pair;
  }

  _resolution(base) {
    let aspect = this.width / this.height;
    if (aspect < 1) aspect = 1 / aspect;
    const min = Math.round(base);
    const max = Math.round(base * aspect);
    return this.width > this.height ? [max, min] : [min, max];
  }

  _allocate() {
    this._disposeTargets();
    const [sw, sh] = this._resolution(this.q.sim);
    const [dw, dh] = this._resolution(this.q.dye);
    const L = THREE.LinearFilter;
    const N = THREE.NearestFilter;
    this.velocity = this._double(sw, sh, L);
    this.dye = this._double(dw, dh, L);
    this.pressure = this._double(sw, sh, N);
    this.divergence = this._target(sw, sh, N);
    this.curlTarget = this._target(sw, sh, N);
    this.simTexel = new THREE.Vector2(1 / sw, 1 / sh);
    this.dyeTexel = new THREE.Vector2(1 / dw, 1 / dh);
    // Clear new targets.
    const r = this.renderer;
    const prev = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    for (const t of [this.velocity.read, this.velocity.write, this.dye.read, this.dye.write, this.pressure.read, this.pressure.write, this.divergence, this.curlTarget]) {
      r.setRenderTarget(t);
      r.clear(true, false, false);
    }
    r.setRenderTarget(null);
    r.setClearColor(0x000000, prev);
    this.seeded = false;
  }

  _disposeTargets() {
    this.velocity?.dispose();
    this.dye?.dispose();
    this.pressure?.dispose();
    this.divergence?.dispose();
    this.curlTarget?.dispose();
  }

  _run(material, target, texel) {
    if (material.uniforms.texelSize) material.uniforms.texelSize.value.copy(texel || this.simTexel);
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  /* ───────────── Forces ───────────── */

  _splat(x, y, dx, dy, color, radius) {
    const m = this.mat.splat;
    m.uniforms.aspectRatio.value = this.width / this.height;
    m.uniforms.point.value.set(x, y);
    m.uniforms.radius.value = radius * (this.width > this.height ? this.width / this.height : 1) * 0.01;
    m.uniforms.uTarget.value = this.velocity.read.texture;
    m.uniforms.color.value.set(dx, dy, 0);
    this._run(m, this.velocity.write);
    this.velocity.swap();
    m.uniforms.uTarget.value = this.dye.read.texture;
    m.uniforms.color.value.set(color.r, color.g, color.b);
    this._run(m, this.dye.write, this.dyeTexel);
    this.dye.swap();
  }

  /** Palette colour cycling over time: secondary → primary → highlight → secondary. */
  _paletteColor(phase, out) {
    const p = this.palette;
    const k = ((phase % 3) + 3) % 3;
    const stops = [p.secondary, p.primary, this.style.id === 'minimal' ? p.primary : p.highlight];
    const i = Math.floor(k);
    out.set(stops[i]).lerp(this._colorB.set(stops[(i + 1) % 3]), k - i);
    return out;
  }

  _applyAudio(f) {
    const a = f.audio;
    const s = this.settings;
    const intensity = s.intensity * (this.reducedMotion ? 0.5 : 1);
    const dt = f.motionDelta;
    const playing = f.playing;
    // Splats happen per frame, so continuous forces and dye scale by frame time
    // (identical results at 30, 60 or 144 fps). Beat bursts are one-off events.
    const k = Math.min(dt, 1 / 20) * 60;
    this.emitterPhase += dt * (0.35 + a.mid * 1.1);
    this.colorPhase += dt * (0.08 + a.treble * 0.25);
    const dyeScale = this.style.id === 'minimal' ? 0.6 : 1;

    // Mid: two Lissajous emitters stirring continuously (quietly when paused).
    const drive = playing ? 0.25 + a.mid * 1.6 : 0.12;
    for (let e = 0; e < 2; e++) {
      const ph = this.emitterPhase + e * Math.PI;
      const x = 0.5 + Math.sin(ph * 1.3 + e) * 0.3;
      const y = 0.5 + Math.sin(ph * 0.9 + e * 2.1) * 0.28;
      const vx = Math.cos(ph * 1.3 + e) * 1.3;
      const vy = Math.cos(ph * 0.9 + e * 2.1) * 0.9;
      const c = this._paletteColor(this.colorPhase + e * 1.2, this._color).multiplyScalar((0.05 + a.mid * 0.09) * intensity * dyeScale * k);
      this._splat(x, y, vx * 160 * drive * intensity * k, vy * 160 * drive * intensity * k, c, 0.035 + a.mid * 0.04);
    }

    if (!playing) return;

    // Bass: outward pushes from the centre; a radial burst on every beat.
    if (a.bass > 0.3) {
      for (let k = 0; k < 3; k++) {
        this.burstAngle += 2.399;
        const ang = this.burstAngle;
        const cx = 0.5 + Math.cos(ang) * 0.05;
        const cy = 0.5 + Math.sin(ang) * 0.05;
        const c = this._paletteColor(this.colorPhase + 0.6, this._color).multiplyScalar(a.bass * 0.03 * intensity * dyeScale * k);
        this._splat(cx, cy, Math.cos(ang) * a.bass * 260 * intensity * k, Math.sin(ang) * a.bass * 260 * intensity * k, c, 0.06);
      }
    }
    if (a.beat) {
      const n = this.reducedMotion ? 4 : 8;
      const off = Math.random() * Math.PI;
      for (let i = 0; i < n; i++) {
        const ang = off + (i / n) * Math.PI * 2;
        const c = this._paletteColor(this.colorPhase + i * 0.37, this._color).multiplyScalar(0.35 * intensity * dyeScale);
        this._splat(0.5 + Math.cos(ang) * 0.06, 0.5 + Math.sin(ang) * 0.06, Math.cos(ang) * 1500 * intensity, Math.sin(ang) * 1500 * intensity, c, 0.05);
      }
    }

    // Treble: fine, bright surface detail.
    this.trebleAcc = (this.trebleAcc || 0) + a.treble * 3 * intensity * k;
    const fine = Math.min(6, Math.floor(this.trebleAcc));
    this.trebleAcc -= fine;
    for (let i = 0; i < fine; i++) {
      const c = this._color.set(this.style.id === 'minimal' ? this.palette.primary : this.palette.highlight).multiplyScalar(0.03 + a.treble * 0.05);
      this._splat(Math.random(), Math.random(), (Math.random() - 0.5) * 300, (Math.random() - 0.5) * 300, c, 0.03);
    }
  }

  _applyPointer(f) {
    if (!this.settings.interaction || !f.pointerDown || (!f.dragX && !f.dragY)) return;
    const x = (f.pointerX + 1) / 2;
    const y = 1 - (f.pointerY + 1) / 2;
    const c = this._paletteColor(this.colorPhase + 1.7, this._color).multiplyScalar(0.3 * (this.style.id === 'minimal' ? 0.6 : 1));
    this._splat(x, y, f.dragX * 9000, -f.dragY * 9000, c, 0.3);
  }

  /* ───────────── API ───────────── */

  setTheme(themeId, palette) {
    this.style = themeStyle(themeId);
    this.palette = palette;
    applyPalette(this.palUniforms, palette);
    const styleIndex = { cosmic: 0, cyberpunk: 1, minimal: 2 }[this.style.id];
    if (this.supported) {
      const d = this.mat.display;
      d.uniforms.uStyle.value = styleIndex;
      d.uniforms.uAlphaMode.value = this.style.additive ? 0 : 1;
      d.blending = this.style.additive ? THREE.AdditiveBlending : THREE.NormalBlending;
      d.needsUpdate = true;
    } else {
      this.fallback.uniforms.uStyle.value = styleIndex;
    }
  }

  setSettings(settings) {
    this.settings = { ...settings };
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
    if (this.supported) this._allocate();
    else this.fallback.uniforms.uResolution.value.set(width, height);
  }

  update(f) {
    this.time += f.motionDelta;
    if (!this.supported) {
      const u = this.fallback.uniforms;
      u.uTime.value = this.time;
      u.uBass.value = f.audio.bass;
      u.uMid.value = f.audio.mid;
      u.uTreble.value = f.audio.treble;
      return;
    }
    const a = f.audio;
    const dt = Math.min(f.motionDelta, 1 / 30);
    const m = this.mat;

    // Seed a little colour so a paused or silent stage is never blank.
    if (!this.seeded) {
      this.seeded = true;
      for (let k = 0; k < 5; k++) {
        const c = this._paletteColor(k * 0.6, this._color).multiplyScalar(0.12);
        this._splat(0.2 + Math.random() * 0.6, 0.2 + Math.random() * 0.6, (Math.random() - 0.5) * 900, (Math.random() - 0.5) * 900, c, 0.6);
      }
    }

    this._applyAudio(f);
    this._applyPointer(f);

    // Curl + vorticity confinement (swirl setting, boosted by treble).
    m.curl.uniforms.uVelocity.value = this.velocity.read.texture;
    this._run(m.curl, this.curlTarget);
    m.vorticity.uniforms.uVelocity.value = this.velocity.read.texture;
    m.vorticity.uniforms.uCurl.value = this.curlTarget.texture;
    m.vorticity.uniforms.curl.value = this.settings.swirl * (14 + a.treble * 26);
    m.vorticity.uniforms.dt.value = dt;
    this._run(m.vorticity, this.velocity.write);
    this.velocity.swap();

    // Divergence → pressure solve → projection.
    m.divergence.uniforms.uVelocity.value = this.velocity.read.texture;
    this._run(m.divergence, this.divergence);
    m.clear.uniforms.uTexture.value = this.pressure.read.texture;
    m.clear.uniforms.value.value = 0.8;
    this._run(m.clear, this.pressure.write);
    this.pressure.swap();
    m.pressure.uniforms.uDivergence.value = this.divergence.texture;
    for (let i = 0; i < this.q.iterations; i++) {
      m.pressure.uniforms.uPressure.value = this.pressure.read.texture;
      this._run(m.pressure, this.pressure.write);
      this.pressure.swap();
    }
    m.gradient.uniforms.uPressure.value = this.pressure.read.texture;
    m.gradient.uniforms.uVelocity.value = this.velocity.read.texture;
    this._run(m.gradient, this.velocity.write);
    this.velocity.swap();

    // Advection: velocity, then dye (dye fades faster when the music is quiet).
    m.advection.uniforms.dt.value = dt;
    m.advection.uniforms.uVelocity.value = this.velocity.read.texture;
    m.advection.uniforms.uSource.value = this.velocity.read.texture;
    m.advection.uniforms.dissipation.value = 1.1; // motion settles, so dye forms ribbons, not haze
    this._run(m.advection, this.velocity.write);
    this.velocity.swap();
    m.advection.uniforms.uVelocity.value = this.velocity.read.texture;
    m.advection.uniforms.uSource.value = this.dye.read.texture;
    m.advection.uniforms.dissipation.value = 0.6 + (1 - a.level) * 0.8;
    this._run(m.advection, this.dye.write, this.simTexel);
    this.dye.swap();
    this.renderer.setRenderTarget(null);

    const d = m.display.uniforms;
    d.uDye.value = this.dye.read.texture;
    d.uTreble.value = a.treble;
    d.uTransient.value = a.transient;
    d.uTime.value = this.time;
  }

  render(renderer) {
    if (!this.supported) {
      this.quad.material = this.fallback;
      renderer.setRenderTarget(null);
      renderer.render(this.scene, this.camera);
      return;
    }
    this.mat.display.uniforms.texelSize.value.copy(this.dyeTexel);
    this.quad.material = this.mat.display;
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
  }

  get notice() {
    return this.supported ? null : this.fallbackNotice;
  }

  dispose() {
    this._disposeTargets();
    this.quad.geometry.dispose();
    if (this.mat) Object.values(this.mat).forEach((m) => m.dispose());
    this.fallback?.dispose();
  }
}
