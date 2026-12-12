import * as THREE from 'three';
import { gsap } from 'gsap';
import { SPECTRUM_BANDS, WAVEFORM_SIZE } from '../core/audio-analyzer.js';
import { themeStyle, blendingFor, applyPalette, paletteUniforms, createAudioTexture, writeAudioTexture } from './theme-style.js';

/**
 * Layer weights per style. Every style is a blend of the same GPU layers, so a
 * style change is just a tween of these numbers: transitions are continuous and
 * never rebuild geometry.
 *   bars / barLayout (0 linear → 1 circular) / barRadius
 *   wave / waveLayout (0 line → 1 radial) / waveRadius / waveAmp
 *   rings
 */
const STYLES = {
  circular: { bars: 1, barLayout: 1, barRadius: 2.1, wave: 0.55, waveLayout: 1, waveRadius: 1.25, waveAmp: 0.55, rings: 0.3 },
  bars: { bars: 1, barLayout: 0, barRadius: 2.1, wave: 0, waveLayout: 0, waveRadius: 1.25, waveAmp: 1, rings: 0 },
  radial: { bars: 0.3, barLayout: 1, barRadius: 3.3, wave: 1, waveLayout: 1, waveRadius: 2.2, waveAmp: 1.1, rings: 0.35 },
  scope: { bars: 0.12, barLayout: 0, barRadius: 2.1, wave: 1, waveLayout: 0, waveRadius: 2.2, waveAmp: 1.6, rings: 0 },
  rings: { bars: 0, barLayout: 1, barRadius: 2.6, wave: 0.4, waveLayout: 1, waveRadius: 0.9, waveAmp: 0.5, rings: 1 },
};

const RING_BASE = [1.5, 2.15, 2.8, 3.45, 4.1];
const RING_POOL = 8;
const WAVE_SEGMENTS = WAVEFORM_SIZE - 1;

/**
 * SPECTRUM ENGINE — circular spectrum, linear bars with reflection, radial
 * waveform, triggered oscilloscope and audio-reactive rings, all fed by the
 * shared analysis (log spectrum, peak hold, triggered waveform, bands, beats).
 * Frequency → colour: low bins take the secondary colour, highs the primary,
 * loud peaks flare toward the highlight colour.
 */
export class SpectrumEngine {
  constructor({ renderer, theme, palette, settings, budget, reducedMotion }) {
    this.renderer = renderer;
    this.reducedMotion = reducedMotion;
    this.style = themeStyle(theme);
    this.settings = { ...settings };
    this.params = { ...(STYLES[settings.style] || STYLES.circular) };

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-5, 5, 5, -5, -10, 10);
    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.aspect = 1;
    this.glitch = 0;

    this.spectrumTex = createAudioTexture(SPECTRUM_BANDS);
    this.waveTex = createAudioTexture(WAVEFORM_SIZE);
    this.barCount = 2 * Math.round(32 + 48 * Math.min(1.4, Math.max(0.3, budget)));

    this.shared = {
      uSpectrum: { value: this.spectrumTex },
      uWave: { value: this.waveTex },
      uTime: { value: 0 },
      uIntensity: { value: settings.intensity },
      uBass: { value: 0 }, uTreble: { value: 0 }, uBeat: { value: 0 },
      uSegments: { value: 0 }, uSoft: { value: 1 }, uThin: { value: 1 },
      ...paletteUniforms(),
    };

    this._buildBars();
    this._buildWave();
    this._buildRings();
    this.setTheme(theme, palette);
  }

  /* ───────────── Bars (instanced quads) ───────────── */

  _buildBars() {
    const n = this.barCount;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const index = new Float32Array(n * 2);
    const mirror = new Float32Array(n * 2);
    for (let i = 0; i < n * 2; i++) {
      index[i] = i % n;
      mirror[i] = i >= n ? 1 : 0;
    }
    geo.setAttribute('aIndex', new THREE.InstancedBufferAttribute(index, 1));
    geo.setAttribute('aMirror', new THREE.InstancedBufferAttribute(mirror, 1));
    geo.instanceCount = n * 2;
    this.barGeometry = geo;

    const make = (cap) => new THREE.ShaderMaterial({
      uniforms: {
        ...this.shared,
        uCount: { value: n },
        uLayout: { value: 1 },
        uOpacity: { value: 1 },
        uWidth: { value: 14 },
        uRadius: { value: 2.1 },
        uCap: { value: cap },
      },
      vertexShader: /* glsl */ `
        uniform sampler2D uSpectrum;
        uniform float uCount, uLayout, uWidth, uRadius, uIntensity, uCap, uThin, uBass;
        attribute float aIndex, aMirror;
        varying float vY, vX, vValue, vFreq, vMirror, vH;
        void main() {
          float k = (aIndex + 0.5) / uCount;
          float uLin = k;
          float uCirc = k < 0.5 ? k * 2.0 : (1.0 - k) * 2.0;    // mirrored: bass at the top
          float sLin = texture2D(uSpectrum, vec2(uLin, 0.5)).r;
          float sCirc = texture2D(uSpectrum, vec2(uCirc, 0.5)).r;
          float pLin = texture2D(uSpectrum, vec2(uLin, 0.5)).g;
          float pCirc = texture2D(uSpectrum, vec2(uCirc, 0.5)).g;
          float v = mix(sLin, sCirc, uLayout);
          float peak = mix(pLin, pCirc, uLayout);
          float freq = mix(uLin, uCirc, uLayout);

          float H = 6.2 * uIntensity;               // linear max height
          float L = 2.6 * uIntensity;                // circular max length
          float h = mix(0.04 + v * H, 0.04 + v * L, uLayout);
          float y = position.y;
          if (uCap > 0.5) {
            float ph = mix(peak * H, peak * L, uLayout) + 0.06;
            h = 0.05;
            y = y + ph / h;                          // lift the cap to the peak
          }
          float mirrorScale = aMirror > 0.5 ? mix(-0.32, -0.22, uLayout) : 1.0;

          // Linear layout
          float barWLin = uWidth / uCount * 0.62 * uThin;
          vec2 pLinPos = vec2((uLin - 0.5) * uWidth + position.x * barWLin, -1.6 + y * h * mirrorScale);
          // Circular layout
          float ang = k * 6.2831853;
          vec2 dir = vec2(sin(ang), cos(ang));
          vec2 perp = vec2(cos(ang), -sin(ang));
          float R = uRadius * (1.0 + uBass * 0.08);
          float barWCirc = 6.2831853 * R / uCount * 0.55 * uThin;
          vec2 pCircPos = dir * (R + y * h * mirrorScale) + perp * position.x * barWCirc;

          vec2 p = mix(pLinPos, pCircPos, uLayout);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
          vY = position.y; vX = position.x; vValue = v; vFreq = freq; vMirror = aMirror; vH = h;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uPrimary, uSecondary, uHighlight;
        uniform float uOpacity, uSegments, uSoft, uCap, uLayout;
        varying float vY, vX, vValue, vFreq, vMirror, vH;
        void main() {
          vec3 col = mix(uSecondary, uPrimary, smoothstep(0.0, 1.0, vFreq));
          col = mix(col, uHighlight, smoothstep(0.55, 1.0, vValue) * vY * 0.9);
          float a = 1.0;
          if (uSoft > 0.5) a *= smoothstep(0.5, 0.15, abs(vX)) * (0.55 + 0.45 * vY);
          if (uSegments > 0.5 && uCap < 0.5) {
            float seg = fract(vY * vH * 7.0);
            a *= step(0.28, seg);
          }
          if (uCap > 0.5) { col = uHighlight; a *= 0.95; }
          if (vMirror > 0.5) a *= mix(0.22 * (1.0 - vY), 0.4, uLayout);
          gl_FragColor = vec4(col, a * uOpacity);
        }`,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });

    this.barMaterial = make(0);
    this.capMaterial = make(1);
    this.bars = new THREE.Mesh(geo, this.barMaterial);
    this.caps = new THREE.Mesh(geo, this.capMaterial);
    this.bars.frustumCulled = false;
    this.caps.frustumCulled = false;
    this.group.add(this.bars, this.caps);
  }

  /* ───────────── Waveform ribbon (GPU-thickened line) ───────────── */

  _buildWave() {
    const verts = (WAVE_SEGMENTS + 1) * 2;
    const t = new Float32Array(verts);
    const side = new Float32Array(verts);
    const pos = new Float32Array(verts * 3);
    for (let i = 0; i <= WAVE_SEGMENTS; i++) {
      t[i * 2] = t[i * 2 + 1] = i / WAVE_SEGMENTS;
      side[i * 2] = -1;
      side[i * 2 + 1] = 1;
    }
    const index = [];
    for (let i = 0; i < WAVE_SEGMENTS; i++) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aT', new THREE.BufferAttribute(t, 1));
    geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    geo.setIndex(index);
    this.waveGeometry = geo;

    const make = (echo) => new THREE.ShaderMaterial({
      uniforms: {
        ...this.shared,
        uLayout: { value: 0 }, uRadius: { value: 2 }, uAmp: { value: 1 }, uWidth: { value: 14 },
        uOpacity: { value: 1 }, uThickness: { value: 0.035 }, uShift: { value: 0 }, uEcho: { value: echo },
      },
      vertexShader: /* glsl */ `
        uniform sampler2D uWave;
        uniform float uLayout, uRadius, uAmp, uWidth, uThickness, uShift, uIntensity, uBass;
        attribute float aT, aSide;
        varying float vSide, vT, vV;
        float sampleWave(float t) {
          float taper = smoothstep(0.0, 0.05, t) * smoothstep(1.0, 0.95, t);
          return texture2D(uWave, vec2(t, 0.5)).r * taper;
        }
        vec2 pointAt(float t) {
          float v = sampleWave(t) * uAmp * uIntensity;
          vec2 lin = vec2((t - 0.5) * uWidth, v * 1.8);
          float ang = t * 6.2831853;
          float r = uRadius * (1.0 + uBass * 0.1) + v * 0.9;
          vec2 rad = vec2(sin(ang), cos(ang)) * r;
          return mix(lin, rad, uLayout);
        }
        void main() {
          float dt = 1.0 / ${WAVE_SEGMENTS.toFixed(1)};
          vec2 p = pointAt(aT);
          vec2 tangent = normalize(pointAt(min(1.0, aT + dt)) - pointAt(max(0.0, aT - dt)) + 1e-5);
          vec2 normal = vec2(-tangent.y, tangent.x);
          p += normal * aSide * uThickness + vec2(uShift, 0.0);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
          vSide = aSide; vT = aT; vV = abs(sampleWave(aT));
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uPrimary, uSecondary, uHighlight;
        uniform float uOpacity, uSoft, uEcho;
        varying float vSide, vT, vV;
        void main() {
          float edge = 1.0 - abs(vSide);
          float a = uSoft > 0.5 ? edge * edge : smoothstep(0.0, 0.35, edge);
          vec3 col = mix(uPrimary, uHighlight, smoothstep(0.2, 0.9, vV));
          if (uEcho > 0.5) col = uSecondary;
          gl_FragColor = vec4(col, a * uOpacity);
        }`,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    });

    this.waveMaterial = make(0);
    this.echoMaterial = make(1);
    this.wave = new THREE.Mesh(geo, this.waveMaterial);
    this.echo = new THREE.Mesh(geo, this.echoMaterial);
    this.wave.frustumCulled = false;
    this.echo.frustumCulled = false;
    this.group.add(this.echo, this.wave);
  }

  /* ───────────── Rings ───────────── */

  _buildRings() {
    this.ringGeometry = new THREE.RingGeometry(0.985, 1, 192);
    this.ringGeometryThin = new THREE.RingGeometry(0.994, 1, 192);
    this.bandRings = RING_BASE.map((r, i) => {
      const m = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, depthTest: false });
      const mesh = new THREE.Mesh(this.ringGeometry, m);
      mesh.scale.setScalar(r);
      mesh.userData = { base: r, band: i, value: 0 };
      this.group.add(mesh);
      return mesh;
    });
    this.beatRings = [];
    for (let i = 0; i < RING_POOL; i++) {
      const m = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, depthTest: false, opacity: 0 });
      const mesh = new THREE.Mesh(this.ringGeometry, m);
      mesh.visible = false;
      mesh.userData = { age: 99 };
      this.group.add(mesh);
      this.beatRings.push(mesh);
    }
    this.nextRing = 0;
  }

  /* ───────────── API ───────────── */

  setTheme(themeId, palette) {
    this.style = themeStyle(themeId);
    applyPalette(this.shared, palette);
    const sh = this.shared;
    sh.uSegments.value = this.style.segments;
    sh.uSoft.value = this.style.sprite === 0 ? 1 : 0;
    sh.uThin.value = this.style.id === 'minimal' ? 0.35 : this.style.id === 'cyberpunk' ? 0.85 : 1;
    const blending = blendingFor(this.style);
    for (const m of [this.barMaterial, this.capMaterial, this.waveMaterial, this.echoMaterial]) {
      m.blending = blending;
      m.needsUpdate = true;
    }
    const thin = this.style.id === 'minimal';
    this.bandRings.forEach((ring, i) => {
      ring.geometry = thin ? this.ringGeometryThin : this.ringGeometry;
      ring.material.blending = blending;
      ring.material.color.set(i % 2 ? palette.secondary : palette.primary);
      ring.material.needsUpdate = true;
    });
    this.beatRings.forEach((ring) => {
      ring.geometry = thin ? this.ringGeometryThin : this.ringGeometry;
      ring.material.blending = blending;
      ring.material.color.set(palette.highlight);
      ring.material.needsUpdate = true;
    });
    this.waveMaterial.uniforms.uThickness.value = this.style.id === 'minimal' ? 0.014 : this.style.id === 'cyberpunk' ? 0.03 : 0.045;
    this.echoMaterial.uniforms.uThickness.value = this.waveMaterial.uniforms.uThickness.value;
  }

  setSettings(settings) {
    const prev = this.settings;
    this.settings = { ...settings };
    this.shared.uIntensity.value = settings.intensity;
    if (settings.style !== prev.style) {
      const target = STYLES[settings.style] || STYLES.circular;
      gsap.killTweensOf(this.params);
      if (this.reducedMotion) Object.assign(this.params, target);
      else gsap.to(this.params, { ...target, duration: 1.1, ease: 'power3.inOut' });
    }
  }

  resize(width, height) {
    this.aspect = width / height;
    const h = 5;
    this.camera.left = -h * this.aspect;
    this.camera.right = h * this.aspect;
    this.camera.top = h;
    this.camera.bottom = -h;
    this.camera.updateProjectionMatrix();
    // Keep circular layouts inside narrow (portrait) screens.
    this.fit = Math.min(1, this.aspect * 1.05);
    const lineWidth = Math.min(h * 2 * this.aspect * 0.88, 20);
    this.barMaterial.uniforms.uWidth.value = lineWidth;
    this.capMaterial.uniforms.uWidth.value = lineWidth;
    this.waveMaterial.uniforms.uWidth.value = lineWidth;
    this.echoMaterial.uniforms.uWidth.value = lineWidth;
  }

  update(f) {
    const a = f.audio;
    const p = this.params;
    const sh = this.shared;
    writeAudioTexture(this.spectrumTex, a.spectrum, a.peaks);
    writeAudioTexture(this.waveTex, a.waveform);
    sh.uTime.value = f.motionTime;
    sh.uBass.value = a.bass;
    sh.uTreble.value = a.treble;
    sh.uBeat.value = a.beatPulse;

    const intensity = this.settings.intensity;
    for (const m of [this.barMaterial, this.capMaterial]) {
      m.uniforms.uLayout.value = p.barLayout;
      m.uniforms.uRadius.value = p.barRadius;
    }
    this.barMaterial.uniforms.uOpacity.value = p.bars;
    this.capMaterial.uniforms.uOpacity.value = p.bars * (this.style.id === 'cosmic' ? 0.6 : 0.9);
    this.bars.visible = this.caps.visible = p.bars > 0.01;

    const w = this.waveMaterial.uniforms;
    w.uLayout.value = p.waveLayout;
    w.uRadius.value = p.waveRadius;
    w.uAmp.value = p.waveAmp;
    w.uOpacity.value = p.wave;
    this.wave.visible = p.wave > 0.01;

    // Cyberpunk: a chromatic echo of the waveform that splits on transients.
    const e = this.echoMaterial.uniforms;
    e.uLayout.value = p.waveLayout;
    e.uRadius.value = p.waveRadius;
    e.uAmp.value = p.waveAmp;
    this.glitch = Math.max(this.glitch * Math.exp(-f.delta * 8), a.beat ? 1 : 0, a.transient * 0.6);
    e.uShift.value = this.style.glitch * (0.03 + this.glitch * 0.12) * (f.reducedMotion ? 0.3 : 1);
    e.uOpacity.value = this.style.glitch * p.wave * 0.55;
    this.echo.visible = this.style.glitch > 0 && p.wave > 0.01;

    // Band rings: five slices of the spectrum, breathing with their band.
    const slice = SPECTRUM_BANDS / RING_BASE.length;
    for (const ring of this.bandRings) {
      const b = ring.userData.band;
      let sum = 0;
      for (let i = b * slice; i < (b + 1) * slice; i++) sum += a.spectrum[i];
      const v = sum / slice;
      ring.userData.value += (v - ring.userData.value) * 0.3;
      ring.scale.setScalar(ring.userData.base * (1 + ring.userData.value * 0.28 * intensity));
      ring.material.opacity = p.rings * (0.18 + ring.userData.value * 0.8) * (this.style.id === 'minimal' ? 0.8 : 1);
      ring.visible = p.rings > 0.01;
    }

    // Beat ripples.
    if (a.beat && (p.rings > 0.05 || p.barLayout > 0.5)) {
      const ring = this.beatRings[this.nextRing];
      this.nextRing = (this.nextRing + 1) % RING_POOL;
      ring.userData.age = 0;
      ring.userData.start = p.barLayout > 0.5 ? p.barRadius * 0.9 : 1.2;
    }
    const rippleWeight = Math.max(p.rings, p.barLayout * 0.6);
    for (const ring of this.beatRings) {
      const d = ring.userData;
      d.age += f.delta;
      const life = 1.6;
      ring.visible = d.age < life && rippleWeight > 0.01;
      if (!ring.visible) continue;
      const k = d.age / life;
      ring.scale.setScalar(d.start + k * 4.2 * (f.reducedMotion ? 0.5 : 1));
      ring.material.opacity = (1 - k) * (1 - k) * 0.7 * rippleWeight * intensity;
    }

    // Composition: slow rotation for radial layouts, a gentle beat zoom, fit to screen.
    this.group.rotation.z = -f.motionTime * 0.04 * p.barLayout * (this.style.id === 'minimal' ? 0.5 : 1);
    const zoom = 1 + a.beatPulse * 0.035 * intensity * (f.reducedMotion ? 0 : 1);
    const radialFit = 1 + (this.fit - 1) * Math.max(p.barLayout, p.waveLayout, p.rings);
    this.group.scale.setScalar(zoom * radialFit);
    this.group.position.x = this.style.glitch && !f.reducedMotion ? (Math.random() - 0.5) * 0.06 * this.glitch : 0;
  }

  render(renderer) {
    renderer.render(this.scene, this.camera);
  }

  dispose() {
    gsap.killTweensOf(this.params);
    this.barGeometry.dispose();
    this.waveGeometry.dispose();
    this.ringGeometry.dispose();
    this.ringGeometryThin.dispose();
    this.spectrumTex.dispose();
    this.waveTex.dispose();
    for (const m of [this.barMaterial, this.capMaterial, this.waveMaterial, this.echoMaterial]) m.dispose();
    for (const r of [...this.bandRings, ...this.beatRings]) r.material.dispose();
  }
}
