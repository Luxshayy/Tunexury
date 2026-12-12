import * as THREE from 'three';
import { gsap } from 'gsap';
import { SPECTRUM_BANDS } from '../core/audio-analyzer.js';
import { themeStyle, blendingFor, applyPalette, paletteUniforms, createAudioTexture, writeAudioTexture, GLSL_SIMPLEX } from './theme-style.js';
import { mulberry32 } from '../environments/shared.js';

const SHAPES = { circle: 0, hexagon: 6, square: 4, triangle: 3 };
const SPACING = 6; // metres between ring frames
const MAX_DEPTH = 160;
const RADIUS = 3.2;

/** The tunnel's centre line, shared by GLSL and JS so the camera follows the same curve. */
const PATH_GLSL = /* glsl */ `
  vec2 pathAt(float s) {
    return vec2(sin(s * 0.021) * 6.0 + sin(s * 0.047) * 2.5, cos(s * 0.017) * 4.0 + sin(s * 0.033) * 1.5);
  }
`;
function pathAt(s, out) {
  out.x = Math.sin(s * 0.021) * 6 + Math.sin(s * 0.047) * 2.5;
  out.y = Math.cos(s * 0.017) * 4 + Math.sin(s * 0.033) * 1.5;
  return out;
}

/** Polygon radius for angle θ (circumradius 1), morphing between two shapes. */
const SHAPE_GLSL = /* glsl */ `
  uniform float uSidesA, uSidesB, uShapeMix;
  float poly(float theta, float n) {
    if (n < 2.5) return 1.0;
    float seg = 6.2831853 / n;
    return cos(3.14159265 / n) / cos(mod(theta + 3.14159265 / 2.0, seg) - seg * 0.5);
  }
  float shapeRadius(float theta) { return mix(poly(theta, uSidesA), poly(theta, uSidesB), uShapeMix); }
`;

/**
 * INFINITE TUNNEL
 * Everything is positioned camera-relative from the distance travelled (uTravel),
 * so flight is endless with fixed geometry:
 *   wall   — a tube whose cross-section is the selected polygon; walls ripple with
 *            the spectrum (frequency-driven distortion) and noise driven by mids
 *   frames — instanced polygon ring frames every 6 m, each tinted and scaled by a
 *            spectrum band; bass hits flash them
 *   pulses — light pulses launched on every beat and travelling down the tunnel
 *   streaks— warp streaks flying past, longer with speed
 * The path curves; the camera looks ahead along it and banks into turns.
 */
export class InfiniteTunnel {
  constructor({ renderer, theme, palette, settings, budget, reducedMotion }) {
    this.renderer = renderer;
    this.reducedMotion = reducedMotion;
    this.style = themeStyle(theme);
    this.settings = { ...settings };
    this.travel = 0;
    this.velocity = 0;
    this.pulseStart = [-100, -100, -100, -100];
    this.pulseIndex = 0;
    this.time = 0;
    this.roll = 0;
    this._tmpA = new THREE.Vector2();
    this._tmpB = new THREE.Vector2();
    this._look = new THREE.Vector3();

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.05, MAX_DEPTH + 20);
    this.spectrumTex = createAudioTexture(SPECTRUM_BANDS);

    const sides = SHAPES[settings.shape] ?? 6;
    this.shape = { a: sides, b: sides, mix: 0 };

    this.shared = {
      uTime: { value: 0 },
      uTravel: { value: 0 },
      uDepth: { value: settings.depth },
      uRadius: { value: RADIUS },
      uSpectrum: { value: this.spectrumTex },
      uBass: { value: 0 }, uMid: { value: 0 }, uTreble: { value: 0 }, uLevel: { value: 0 },
      uBeat: { value: 0 },
      uPulses: { value: new THREE.Vector4(-1000, -1000, -1000, -1000) },
      uStyle: { value: 0 },
      uSidesA: { value: sides }, uSidesB: { value: sides }, uShapeMix: { value: 0 },
      uTwist: { value: 0 },
      ...paletteUniforms(),
    };

    this._buildWall();
    this._buildFrames();
    this._buildStreaks(budget);
    this.setTheme(theme, palette);
  }

  /* ───────────── Wall ───────────── */

  _buildWall() {
    const U = 120;
    const V = 200;
    const geo = new THREE.PlaneGeometry(1, 1, U, V);
    // PlaneGeometry uv: (u around, v along). Position is unused; the shader builds it.
    this.wallGeometry = geo;
    this.wallMaterial = new THREE.ShaderMaterial({
      uniforms: this.shared,
      vertexShader: /* glsl */ `
        uniform float uTime, uTravel, uDepth, uRadius, uBass, uMid, uTwist;
        uniform vec4 uPulses;
        uniform sampler2D uSpectrum;
        varying float vS, vZ, vTheta, vSpec, vPulse;
        ${PATH_GLSL}
        ${SHAPE_GLSL}
        ${GLSL_SIMPLEX}
        void main() {
          float z = uv.y * uDepth;
          float s = uTravel + z;
          float theta = uv.x * 6.2831853;
          float rot = s * 0.012 + uTwist;
          // Spectrum mirrored around the tube: bass at the floor, treble at the ceiling.
          float fx = abs(fract(uv.x + 0.25) - 0.5) * 2.0;
          float spec = texture2D(uSpectrum, vec2(fx * 0.85 + 0.02, 0.5)).r;
          float n = snoise(vec3(cos(theta) * 1.4, sin(theta) * 1.4, s * 0.06 + uTime * 0.25));
          float r = uRadius * shapeRadius(theta + rot)
                  * (1.0 + spec * 0.16 * smoothstep(0.0, 6.0, z) + n * (0.03 + uMid * 0.07));
          float pulse = 0.0;
          for (int i = 0; i < 4; i++) pulse += exp(-pow((z - uPulses[i]) * 0.35, 2.0));
          r *= 1.0 + pulse * uBass * 0.12;
          vec2 c = pathAt(s) - pathAt(uTravel);
          vec3 p = vec3(c + vec2(cos(theta + rot), sin(theta + rot)) * r, -z);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          vS = s; vZ = z; vTheta = theta + rot; vSpec = spec; vPulse = pulse;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uDepth, uLevel, uTreble, uBass, uStyle;
        uniform vec3 uPrimary, uSecondary, uHighlight, uBackground;
        uniform float uSidesA, uSidesB, uShapeMix;
        varying float vS, vZ, vTheta, vSpec, vPulse;
        float line(float coord, float width) {
          float d = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
          return 1.0 - min(d / width, 1.0);
        }
        float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
        void main() {
          float fogFar = exp(-vZ / (uDepth * 0.42));
          float fogNear = smoothstep(0.0, 2.5, vZ);
          float fade = fogFar * fogNear;
          vec3 col;
          float a = 1.0;
          float around = vTheta / 6.2831853;
          // Light along polygon corners, where flat faces meet.
          float sides = mix(uSidesA, uSidesB, step(0.5, uShapeMix));
          float seg = 6.2831853 / max(sides, 3.0);
          float m = mod(vTheta + 3.14159265 / 2.0, seg);
          float vEdge = sides < 2.5 ? 0.0 : 1.0 - smoothstep(0.0, 0.045, min(m, seg - m));
          // Pulses fade in once they leave the camera, so a beat never floods the near walls.
          float pulse = vPulse * smoothstep(1.5, 9.0, vZ);
          // Soft overhead light so the tunnel's shape reads in every theme.
          float shade = 0.72 + 0.38 * cos(vTheta - 1.5707963);
          if (uStyle < 0.5) {
            // COSMIC: flowing nebula on the walls, soft rings of light.
            float flow = sin(vS * 0.35 - uTime * 1.2 + sin(around * 12.566) * 1.5) * 0.5 + 0.5;
            float cloud = hash(floor(vec2(around * 60.0, vS * 2.0))) * 0.25;
            col = mix(uSecondary, uPrimary, flow) * (0.18 + flow * 0.35 + cloud * uTreble);
            col += uHighlight * line(vS / 6.0, 3.0) * (0.35 + vSpec * 1.2);
            col += uPrimary * pulse * (0.4 + uBass * 0.8);
            col *= shade;
          } else if (uStyle < 1.5) {
            // CYBERPUNK: neon grid, magenta major rings, data flicker.
            float g = max(line(vS / 1.5, 1.0) * 0.55, line(around * 24.0, 1.0) * 0.55);
            float major = line(vS / 6.0, 1.6);
            float flicker = step(0.985, hash(floor(vec2(around * 24.0, vS / 1.5)) + floor(uTime * 6.0))) * uTreble;
            col = uPrimary * g * (0.6 + vSpec * 1.6) + uSecondary * major * (0.8 + uBass);
            col += uHighlight * flicker * 1.5 + uSecondary * pulse * (0.35 + uBass * 0.55);
            col += uPrimary * vEdge * 0.6;
            col += uBackground * 0.6 * shade;
          } else {
            // MINIMAL: graphite walls, hairline rings, light along the corners.
            float hair = line(vS / 6.0, 0.9) * 0.8 + line(vS / 1.5, 0.7) * 0.15;
            col = uBackground * (1.15 + vSpec * 0.5) * (0.55 + shade * 0.75);
            col += uPrimary * (hair * (0.6 + vSpec * 1.1) + vEdge * 0.45);
            col += uSecondary * pulse * (0.2 + uBass * 0.4);
          }
          col *= 0.7 + uLevel * 0.6;
          gl_FragColor = vec4(mix(uBackground, col, fade), 1.0);
        }`,
      side: THREE.DoubleSide,
      depthWrite: true,
    });
    this.wall = new THREE.Mesh(geo, this.wallMaterial);
    this.wall.frustumCulled = false;
    this.scene.add(this.wall);
  }

  /* ───────────── Ring frames (instanced polygon outlines) ───────────── */

  _buildFrames() {
    const SEG = 180;
    const geo = new THREE.InstancedBufferGeometry();
    const pos = new Float32Array((SEG + 1) * 2 * 3);
    const along = new Float32Array((SEG + 1) * 2);
    const side = new Float32Array((SEG + 1) * 2);
    for (let i = 0; i <= SEG; i++) {
      along[i * 2] = along[i * 2 + 1] = i / SEG;
      side[i * 2] = 0;
      side[i * 2 + 1] = 1;
    }
    const index = [];
    for (let i = 0; i < SEG; i++) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    geo.setIndex(index);
    const maxRings = Math.ceil(MAX_DEPTH / SPACING) + 2;
    const ringIndex = new Float32Array(maxRings);
    for (let i = 0; i < maxRings; i++) ringIndex[i] = i;
    geo.setAttribute('aRing', new THREE.InstancedBufferAttribute(ringIndex, 1));
    geo.instanceCount = maxRings;
    this.frameGeometry = geo;

    this.frameMaterial = new THREE.ShaderMaterial({
      uniforms: { ...this.shared, uWidth: { value: 0.06 }, uSpacing: { value: SPACING } },
      vertexShader: /* glsl */ `
        uniform float uTravel, uDepth, uRadius, uSpacing, uWidth, uBass, uTwist;
        uniform vec4 uPulses;
        uniform sampler2D uSpectrum;
        attribute float aAlong, aSide, aRing;
        varying float vZ, vSpec, vPulse, vAlong;
        ${PATH_GLSL}
        ${SHAPE_GLSL}
        void main() {
          float first = ceil(uTravel / uSpacing) * uSpacing;
          float s = first + aRing * uSpacing;
          float z = s - uTravel;
          float spec = texture2D(uSpectrum, vec2(clamp(z / uDepth, 0.0, 1.0) * 0.9 + 0.02, 0.5)).r;
          float pulse = 0.0;
          for (int i = 0; i < 4; i++) pulse += exp(-pow((z - uPulses[i]) * 0.4, 2.0));
          float theta = aAlong * 6.2831853;
          float rot = s * 0.012 + uTwist;
          float r = uRadius * 0.93 * shapeRadius(theta + rot) * (1.0 - spec * 0.12 - pulse * uBass * 0.06);
          r -= aSide * uWidth * (1.0 + spec * 2.0);
          vec2 c = pathAt(s) - pathAt(uTravel);
          vec3 p = vec3(c + vec2(cos(theta + rot), sin(theta + rot)) * r, -z);
          if (z > uDepth) p = vec3(0.0, 0.0, 1.0);  // collapse rings beyond the configured depth
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          vZ = z; vSpec = spec; vPulse = pulse; vAlong = aAlong;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uDepth, uStyle, uLevel;
        uniform vec3 uPrimary, uSecondary, uHighlight;
        varying float vZ, vSpec, vPulse, vAlong;
        void main() {
          float fade = exp(-vZ / (uDepth * 0.4)) * smoothstep(0.0, 3.0, vZ);
          vec3 col = mix(uSecondary, uPrimary, smoothstep(0.0, 0.6, vSpec));
          col = mix(col, uHighlight, smoothstep(0.6, 1.0, vSpec) + vPulse * 0.5);
          float strength = uStyle > 1.5 ? 0.55 : 1.0;
          gl_FragColor = vec4(col * (0.5 + vSpec * 1.4 + vPulse) * strength * (0.75 + uLevel * 0.5), fade);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.frames = new THREE.Mesh(geo, this.frameMaterial);
    this.frames.frustumCulled = false;
    this.scene.add(this.frames);
  }

  /* ───────────── Warp streaks ───────────── */

  _buildStreaks(budget) {
    const count = Math.round(Math.min(4000, Math.max(300, 1600 * budget * this.style.densityMul)));
    const rand = mulberry32(9);
    const verts = count * 2;
    const pos = new Float32Array(verts * 3);
    const data = new Float32Array(verts * 4);
    for (let i = 0; i < count; i++) {
      const angle = rand() * Math.PI * 2;
      const radial = 0.35 + rand() * 0.55;
      const offset = rand();
      const hue = rand();
      for (let e = 0; e < 2; e++) {
        const j = (i * 2 + e) * 4;
        data[j] = angle;
        data[j + 1] = radial;
        data[j + 2] = offset;
        data[j + 3] = e + hue * 0.5; // integer part: tail flag, fraction: colour
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aData', new THREE.BufferAttribute(data, 4));
    this.streakGeometry = geo;
    this.streakMaterial = new THREE.ShaderMaterial({
      uniforms: { ...this.shared, uStreak: { value: 1 } },
      vertexShader: /* glsl */ `
        uniform float uTravel, uDepth, uRadius, uStreak, uTwist;
        attribute vec4 aData;
        varying float vZ, vTail, vHue;
        ${PATH_GLSL}
        void main() {
          float tail = floor(aData.w);
          float z = mod(aData.z * uDepth - uTravel, uDepth) + tail * uStreak;
          float s = uTravel + z;
          float theta = aData.x + s * 0.012 + uTwist;
          vec2 c = pathAt(s) - pathAt(uTravel);
          vec3 p = vec3(c + vec2(cos(theta), sin(theta)) * uRadius * aData.y, -z);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          vZ = z; vTail = tail; vHue = fract(aData.w);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uDepth, uTreble, uStyle;
        uniform vec3 uPrimary, uHighlight, uSecondary;
        varying float vZ, vTail, vHue;
        void main() {
          float fade = exp(-vZ / (uDepth * 0.35)) * smoothstep(0.0, 1.5, vZ) * (1.0 - vTail * 0.9);
          vec3 col = uStyle > 1.5 ? uSecondary : mix(uHighlight, uPrimary, vHue * 2.0);
          gl_FragColor = vec4(col * (0.6 + uTreble * 1.4), fade * (uStyle > 1.5 ? 0.5 : 0.9));
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.streaks = new THREE.LineSegments(geo, this.streakMaterial);
    this.streaks.frustumCulled = false;
    this.scene.add(this.streaks);
  }

  /* ───────────── API ───────────── */

  setTheme(themeId, palette) {
    this.style = themeStyle(themeId);
    applyPalette(this.shared, palette);
    this.shared.uStyle.value = { cosmic: 0, cyberpunk: 1, minimal: 2 }[this.style.id];
    this.frameMaterial.uniforms.uWidth.value = this.style.id === 'minimal' ? 0.018 : this.style.id === 'cyberpunk' ? 0.05 : 0.07;
    const blending = blendingFor(this.style);
    this.streakMaterial.blending = blending;
    this.frameMaterial.blending = this.style.additive ? THREE.AdditiveBlending : THREE.NormalBlending;
    this.streakMaterial.needsUpdate = true;
    this.frameMaterial.needsUpdate = true;
  }

  setSettings(settings) {
    const prev = this.settings;
    this.settings = { ...settings };
    if (settings.shape !== prev.shape) {
      const next = SHAPES[settings.shape] ?? 6;
      gsap.killTweensOf(this.shape);
      this.shape.a = this.shape.mix > 0.5 ? this.shape.b : this.shape.a;
      this.shape.b = next;
      this.shape.mix = 0;
      if (this.reducedMotion) this.shape.mix = 1;
      else gsap.to(this.shape, { mix: 1, duration: 1.2, ease: 'power2.inOut' });
    }
  }

  resize(width, height) {
    const aspect = width / height;
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 0.8 ? 92 : 72;
    this.camera.updateProjectionMatrix();
  }

  update(f) {
    const a = f.audio;
    const u = this.shared;
    const dt = f.motionDelta;
    writeAudioTexture(this.spectrumTex, a.spectrum);

    // Forward flight: base speed × flight setting, with a bass surge.
    const target = 11 * this.settings.flight * (1 + a.bass * 0.9);
    this.velocity += (target - this.velocity) * Math.min(1, f.delta * 3);
    this.travel += this.velocity * dt;
    this.time += dt;

    if (a.beat) {
      this.pulseStart[this.pulseIndex] = this.time;
      this.pulseIndex = (this.pulseIndex + 1) % 4;
    }
    const pv = u.uPulses.value;
    const pulseZ = (i) => (this.time - this.pulseStart[i]) * 34;
    pv.set(pulseZ(0), pulseZ(1), pulseZ(2), pulseZ(3));

    u.uTime.value = this.time;
    u.uTravel.value = this.travel;
    u.uDepth.value = this.settings.depth;
    u.uBass.value = a.bass;
    u.uMid.value = a.mid;
    u.uTreble.value = a.treble;
    u.uLevel.value = a.level;
    u.uBeat.value = a.beatPulse;
    u.uTwist.value += dt * (0.05 + a.mid * 0.25);
    u.uSidesA.value = this.shape.a;
    u.uSidesB.value = this.shape.b;
    u.uShapeMix.value = this.shape.mix;
    this.streakMaterial.uniforms.uStreak.value = 0.4 + this.velocity * 0.12;
    this.frameGeometry.instanceCount = Math.ceil(this.settings.depth / SPACING) + 2;

    // Camera looks ahead along the curve and banks into the turn.
    const here = pathAt(this.travel, this._tmpA);
    const ahead = pathAt(this.travel + 14, this._tmpB);
    const lx = ahead.x - here.x;
    const ly = ahead.y - here.y;
    const px = f.pointerActive ? f.pointerX * 1.1 : 0;
    const py = f.pointerActive ? -f.pointerY * 0.8 : 0;
    this.camera.position.set(px * 0.6, py * 0.6, 0);
    this._look.set(lx + px, ly + py, -14);
    this.camera.lookAt(this._look);
    const bank = -lx * 0.035 * (f.reducedMotion ? 0.3 : 1);
    this.roll += (bank - this.roll) * 0.05;
    this.camera.rotateZ(this.roll);
    // A small bass shake for impact (skipped with reduced motion).
    if (!f.reducedMotion && a.beatPulse > 0.5) {
      this.camera.position.x += (Math.random() - 0.5) * 0.04 * a.beatPulse;
      this.camera.position.y += (Math.random() - 0.5) * 0.04 * a.beatPulse;
    }
  }

  render(renderer) {
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
  }

  dispose() {
    gsap.killTweensOf(this.shape);
    this.wallGeometry.dispose();
    this.frameGeometry.dispose();
    this.streakGeometry.dispose();
    this.wallMaterial.dispose();
    this.frameMaterial.dispose();
    this.streakMaterial.dispose();
    this.spectrumTex.dispose();
  }
}
