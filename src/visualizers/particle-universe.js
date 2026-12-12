import * as THREE from 'three';
import { gsap } from 'gsap';
import { themeStyle, blendingFor, applyPalette, paletteUniforms, GLSL_SIMPLEX } from './theme-style.js';
import { mulberry32, gaussian } from '../environments/shared.js';

const FORMATIONS = ['sphere', 'spiral', 'wave', 'scattered'];
const CAMERA_DISTANCE = { sphere: 17, spiral: 18, wave: 17, scattered: 20 };
const CAMERA_PITCH = { sphere: 0.22, spiral: 0.55, wave: 0.42, scattered: 0.15 };

/**
 * PARTICLE UNIVERSE
 * Every particle carries its position in all four formations; the vertex shader
 * blends them with a weight vector (tweened on formation change), so morphs are
 * smooth and cost nothing on the CPU. Audio mapping:
 *   bass    → whole-body expansion / contraction
 *   mid     → simplex-noise deformation (flowing, structured movement)
 *   treble  → brightness + fine shimmer of individual particles
 *   beat    → a shockwave shell that travels outward
 * Pointer: particles part around the cursor; drag to orbit the camera.
 * Trails: particles are drawn into a half-float buffer that fades each frame.
 */
export class ParticleUniverse {
  constructor({ renderer, stage, theme, palette, settings, budget, quality, reducedMotion }) {
    this.renderer = renderer;
    this.stage = stage;
    this.quality = quality;
    this.reducedMotion = reducedMotion;
    this.style = themeStyle(theme);
    this.settings = { ...settings };

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
    this.yaw = 0;
    this.pitch = CAMERA_PITCH[settings.formation] ?? 0.25;
    this.yawVel = 0;
    this.pitchVel = 0;
    this.distance = CAMERA_DISTANCE[settings.formation] ?? 17;
    this.aspect = 1;

    this.weights = new THREE.Vector4();
    this._setWeights(settings.formation, false);

    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.plane = new THREE.Plane();
    this.planeNormal = new THREE.Vector3();
    this.hit = new THREE.Vector3();
    this.mouseStrength = 0;
    this.beatRadius = 0;
    this.glitch = 0;

    this.material = this._createMaterial();
    this._buildParticles(budget);
    this._setupTrails();
    this.setTheme(theme, palette);
  }

  /* ───────────── Geometry ───────────── */

  _buildParticles(budget) {
    const count = Math.round(Math.min(70000, Math.max(3000, 26000 * budget * this.style.densityMul)));
    this.count = count;
    const rand = mulberry32(42);
    const sphere = new Float32Array(count * 3);
    const spiral = new Float32Array(count * 3);
    const wave = new Float32Array(count * 3);
    const scatter = new Float32Array(count * 3);
    const rnd = new Float32Array(count * 4);

    const golden = Math.PI * (3 - Math.sqrt(5));
    const grid = Math.ceil(Math.sqrt(count));
    for (let i = 0; i < count; i++) {
      const j = i * 3;
      // Sphere: Fibonacci shell plus a sparse inner core.
      if (i % 7 === 0) {
        const r = Math.cbrt(rand()) * 3.2;
        const u = rand() * 2 - 1;
        const th = rand() * Math.PI * 2;
        const s = Math.sqrt(1 - u * u);
        sphere[j] = r * s * Math.cos(th);
        sphere[j + 1] = r * u;
        sphere[j + 2] = r * s * Math.sin(th);
      } else {
        const y = 1 - (i / (count - 1)) * 2;
        const r = Math.sqrt(1 - y * y);
        const th = golden * i;
        const R = 5 + gaussian(rand) * 0.08;
        sphere[j] = Math.cos(th) * r * R;
        sphere[j + 1] = y * R;
        sphere[j + 2] = Math.sin(th) * r * R;
      }
      // Spiral: four logarithmic arms in a thin disc.
      const arm = i % 4;
      const t = Math.pow(rand(), 0.7);
      const rr = 0.4 + t * 7.5;
      const ang = (arm / 4) * Math.PI * 2 + Math.log(1 + rr) * 2.4 + gaussian(rand) * 0.12 * (1 + rr * 0.05);
      spiral[j] = Math.cos(ang) * rr + gaussian(rand) * 0.12;
      spiral[j + 1] = gaussian(rand) * 0.25 * Math.exp(-rr * 0.15);
      spiral[j + 2] = Math.sin(ang) * rr + gaussian(rand) * 0.12;
      // Wave: a square grid field (y animated in the shader).
      const gx = i % grid;
      const gz = Math.floor(i / grid);
      wave[j] = (gx / (grid - 1) - 0.5) * 16;
      wave[j + 1] = 0;
      wave[j + 2] = (gz / (grid - 1) - 0.5) * 16;
      // Scattered: uniform volume ball.
      const sr = Math.cbrt(rand()) * 9;
      const su = rand() * 2 - 1;
      const sth = rand() * Math.PI * 2;
      const ss = Math.sqrt(1 - su * su);
      scatter[j] = sr * ss * Math.cos(sth);
      scatter[j + 1] = sr * su * 0.75;
      scatter[j + 2] = sr * ss * Math.sin(sth);

      rnd[i * 4] = rand();
      rnd[i * 4 + 1] = rand();
      rnd[i * 4 + 2] = rand();
      rnd[i * 4 + 3] = rand();
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(sphere, 3)); // required by three; same as aSphere
    g.setAttribute('aSpiral', new THREE.BufferAttribute(spiral, 3));
    g.setAttribute('aWave', new THREE.BufferAttribute(wave, 3));
    g.setAttribute('aScatter', new THREE.BufferAttribute(scatter, 3));
    g.setAttribute('aRand', new THREE.BufferAttribute(rnd, 4));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 30);
    this.points = new THREE.Points(g, this.material);
    this.scene.add(this.points);
  }

  _createMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uWeights: { value: this.weights },
        uBass: { value: 0 }, uMid: { value: 0 }, uTreble: { value: 0 },
        uBeat: { value: 0 }, uBeatRadius: { value: 0 },
        uMouse: { value: new THREE.Vector3(999, 999, 999) }, uMouseStrength: { value: 0 },
        uScale: { value: 1 }, uSize: { value: 1 },
        uSprite: { value: 0 }, uGlow: { value: 1 }, uGlitch: { value: 0 }, uAlpha: { value: 1 },
        ...paletteUniforms(),
      },
      vertexShader: /* glsl */ `
        uniform float uTime, uBass, uMid, uTreble, uBeat, uBeatRadius, uMouseStrength, uScale, uSize, uGlitch;
        uniform vec4 uWeights;
        uniform vec3 uMouse, uPrimary, uSecondary, uHighlight;
        attribute vec3 aSpiral, aWave, aScatter;
        attribute vec4 aRand;
        varying vec3 vColor;
        varying float vAlpha;
        ${GLSL_SIMPLEX}
        vec3 rotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
        float hash(float n) { return fract(sin(n) * 43758.5453); }
        void main() {
          float t = uTime;
          vec3 sp = rotY(position, t * 0.08);
          float sr = length(aSpiral.xz);
          vec3 spi = rotY(aSpiral, t * 0.35 / (sr * 0.25 + 1.0));
          vec3 wv = aWave;
          wv.y = sin(wv.x * 0.55 + t * 1.2) * cos(wv.z * 0.45 + t * 0.8) * (0.6 + uMid * 1.8)
               + sin(length(wv.xz) * 0.9 - t * 2.4) * uBass * 0.9;
          vec3 sc = rotY(aScatter, t * 0.04);

          vec3 p = sp * uWeights.x + spi * uWeights.y + wv * uWeights.z + sc * uWeights.w;

          // Bass: expansion (the wave field stays planar and swells instead).
          p.xz *= 1.0 + uBass * 0.34;
          p.y *= 1.0 + uBass * 0.34 * (1.0 - uWeights.z);

          // Mid: coherent noise deformation.
          vec3 q = p * 0.22 + vec3(0.0, t * 0.15, 0.0);
          vec3 n = vec3(snoise(q), snoise(q + 31.7), snoise(q - 17.3));
          p += n * (0.22 + uMid * 1.25);

          // Treble: fine per-particle shimmer.
          p += (aRand.xyz - 0.5) * uTreble * 0.35 * sin(t * 18.0 + aRand.w * 60.0);

          // Beat: shockwave shell travelling outward.
          float d = length(p);
          float shell = exp(-pow((d - uBeatRadius) * 0.9, 2.0)) * uBeat;
          p += (d > 0.001 ? p / d : vec3(0.0)) * shell * 1.1;

          // Pointer: particles part around the cursor.
          vec3 toM = p - uMouse;
          float md = length(toM);
          p += (md > 0.001 ? toM / md : vec3(0.0)) * uMouseStrength * exp(-md * md * 0.3) * 1.8;

          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;

          // Cyberpunk: horizontal slice displacement on transients.
          if (uGlitch > 0.01) {
            float band = floor((gl_Position.y / gl_Position.w) * 24.0);
            float g = step(0.86, hash(band + floor(t * 14.0)));
            gl_Position.x += (hash(band * 3.1) - 0.5) * 0.25 * g * uGlitch * gl_Position.w;
          }

          float size = uSize * (0.55 + aRand.x * 0.9) * (1.0 + uTreble * 0.7 * aRand.y) * (1.0 + shell * 1.4);
          gl_PointSize = max(1.0, size * uScale * (34.0 / -mv.z));

          float radial = clamp(d / 8.0, 0.0, 1.0);
          vec3 col = mix(uSecondary, uPrimary, smoothstep(0.1, 0.9, radial + (aRand.z - 0.5) * 0.4));
          col = mix(col, uHighlight, step(0.93, aRand.z) * 0.85 + shell * 0.6);
          vColor = col;
          vAlpha = (0.5 + 0.5 * aRand.y) * (0.6 + uTreble * 0.9 * aRand.w + uBass * 0.2);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uSprite, uGlow, uAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float a;
          if (uSprite < 0.5) {            // cosmic: soft glow
            float d = length(c);
            a = smoothstep(0.5, 0.0, d);
            a *= a;
          } else if (uSprite < 1.5) {     // cyberpunk: crisp pixel with a bright core
            vec2 q = abs(c);
            a = step(max(q.x, q.y), 0.36) * (0.65 + 0.35 * step(max(q.x, q.y), 0.18));
          } else {                         // minimal: clean anti-aliased dot
            float d = length(c);
            a = 1.0 - smoothstep(0.32, 0.5, d);
          }
          if (a < 0.01) discard;
          gl_FragColor = vec4(vColor * (0.75 + uGlow * 0.5), a * vAlpha * uAlpha);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
  }

  /* ───────────── Trails ───────────── */

  _setupTrails() {
    this.trailTarget = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false });
    this.fadeScene = new THREE.Scene();
    this.fadeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.fadeMaterial = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.2, depthTest: false, depthWrite: false });
    this.fadeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fadeMaterial));
    this.compositeMaterial = new THREE.MeshBasicMaterial({
      map: this.trailTarget.texture, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
    });
    this.compositeScene = new THREE.Scene();
    this.compositeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.compositeMaterial));
    this.trailsReady = false;
  }

  get trailsOn() {
    return this.settings.trails && this.quality !== 'performance' && !this.reducedMotion;
  }

  /* ───────────── API ───────────── */

  setTheme(themeId, palette) {
    this.style = themeStyle(themeId);
    const u = this.material.uniforms;
    applyPalette(u, palette);
    u.uSprite.value = this.style.sprite;
    u.uGlow.value = this.style.glow;
    u.uSize.value = this.style.sizeMul * (this.style.sprite === 0 ? 2.4 : this.style.sprite === 1 ? 1.7 : 1.25);
    u.uAlpha.value = this.style.additive ? 0.9 : 0.85;
    this.material.blending = blendingFor(this.style);
    this.material.needsUpdate = true;
    // Trails composite additively, so minimal (normal blending) keeps them shorter.
    this.trailDecay = this.style.id === 'minimal' ? 0.32 : this.style.id === 'cyberpunk' ? 0.22 : 0.14;
  }

  setSettings(settings) {
    const prev = this.settings;
    this.settings = { ...settings };
    if (settings.formation !== prev.formation) this._setWeights(settings.formation, true);
    if (settings.trails !== prev.trails) this.trailsReady = false;
  }

  _setWeights(formation, animate) {
    const i = Math.max(0, FORMATIONS.indexOf(formation));
    const target = { x: +(i === 0), y: +(i === 1), z: +(i === 2), w: +(i === 3) };
    this.targetDistance = CAMERA_DISTANCE[formation] ?? 17;
    this.targetPitch = CAMERA_PITCH[formation] ?? 0.25;
    gsap.killTweensOf(this.weights);
    if (animate && !this.reducedMotion) gsap.to(this.weights, { ...target, duration: 1.8, ease: 'power2.inOut' });
    else this.weights.set(target.x, target.y, target.z, target.w);
  }

  resize(width, height, pixelRatio) {
    this.aspect = width / height;
    this.camera.aspect = this.aspect;
    this.camera.updateProjectionMatrix();
    // Points scale with the formation (which spans the canvas's short side), not with the
    // device pixel ratio: the same density and exposure at every screen size, and an export
    // renders exactly like the preview. Reference: a 1000 px short side.
    this.material.uniforms.uScale.value = (Math.min(width, height) * pixelRatio) / 1000;
    this.trailTarget.setSize(Math.round(width * pixelRatio), Math.round(height * pixelRatio));
    this.trailsReady = false;
  }

  update(f) {
    const a = f.audio;
    const u = this.material.uniforms;
    const dt = f.motionDelta;
    u.uTime.value = f.motionTime;
    u.uBass.value = a.bass;
    u.uMid.value = a.mid;
    u.uTreble.value = a.treble;

    if (a.beat) this.beatRadius = 0;
    this.beatRadius += f.delta * 14;
    u.uBeat.value = a.beatPulse * (f.reducedMotion ? 0.3 : 1);
    u.uBeatRadius.value = this.beatRadius;

    this.glitch = Math.max(this.glitch * Math.exp(-f.delta * 9), this.style.glitch * (a.beat ? 0.8 : 0) + this.style.glitch * a.transient * 0.3);
    u.uGlitch.value = f.reducedMotion ? 0 : this.glitch;

    // Camera: auto-orbit + drag with inertia, eased framing per formation.
    if (f.dragX || f.dragY) {
      this.yawVel = -f.dragX * 4;
      this.pitchVel = f.dragY * 2.5;
    }
    this.yaw += this.yawVel + dt * 0.08;
    this.pitch = Math.min(1.25, Math.max(-0.6, this.pitch + this.pitchVel));
    this.yawVel *= 0.9;
    this.pitchVel *= 0.9;
    if (!f.pointerDown) this.pitch += (this.targetPitch - this.pitch) * 0.01;
    const portrait = this.aspect < 1 ? 1 / this.aspect : 1;
    this.distance += (this.targetDistance * Math.min(1.9, portrait) - this.distance) * 0.04;
    const px = f.pointerActive && !f.pointerDown ? f.pointerX * 0.06 : 0;
    const cy = Math.cos(this.pitch);
    this.camera.position.set(
      Math.sin(this.yaw + px) * cy * this.distance,
      Math.sin(this.pitch) * this.distance,
      Math.cos(this.yaw + px) * cy * this.distance,
    );
    this.camera.lookAt(0, 0, 0);

    // Pointer → world point on the plane through the origin facing the camera.
    const want = this.settings.interaction && f.pointerActive ? 1 : 0;
    this.mouseStrength += (want - this.mouseStrength) * 0.08;
    u.uMouseStrength.value = this.mouseStrength;
    if (f.pointerActive) {
      this.ndc.set(f.pointerX, -f.pointerY);
      this.raycaster.setFromCamera(this.ndc, this.camera);
      this.camera.getWorldDirection(this.planeNormal);
      this.plane.setFromNormalAndCoplanarPoint(this.planeNormal, this.points.position);
      if (this.raycaster.ray.intersectPlane(this.plane, this.hit)) u.uMouse.value.copy(this.hit);
    }
  }

  render(renderer) {
    if (!this.trailsOn) {
      renderer.render(this.scene, this.camera);
      return;
    }
    renderer.setRenderTarget(this.trailTarget);
    if (!this.trailsReady) {
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.setClearColor(0x000000, 1);
      this.trailsReady = true;
    }
    this.fadeMaterial.opacity = this.trailDecay;
    renderer.render(this.fadeScene, this.fadeCamera);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(null);
    renderer.render(this.compositeScene, this.fadeCamera);
  }

  dispose() {
    gsap.killTweensOf(this.weights);
    this.points.geometry.dispose();
    this.material.dispose();
    this.trailTarget.dispose();
    this.fadeMaterial.dispose();
    this.compositeMaterial.dispose();
    this.fadeScene.children[0].geometry.dispose();
    this.compositeScene.children[0].geometry.dispose();
  }
}
