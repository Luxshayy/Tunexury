import * as THREE from 'three';
import { createBackdrop, GLSL_NOISE, color, disposeObject, mulberry32, gaussian } from './shared.js';

/**
 * Cosmic environment: a three-armed particle nebula with differential rotation
 * (inner stars orbit faster, like a real galaxy), a distant star shell and a
 * slow fbm nebula backdrop. All motion runs in the vertex shader; the CPU only
 * updates a handful of uniforms per frame.
 */
export class CosmicEnvironment {
  constructor({ palette, particleBudget }) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 400);
    this.camera.position.set(0, 5.5, 18);
    this.target = new THREE.Vector3(0, 0, 0);

    this.backdrop = createBackdrop(
      /* glsl */ `
      precision highp float;
      uniform float uTime, uLevel;
      uniform vec2 uResolution;
      uniform vec3 uBg, uA, uB;
      varying vec2 vUv;
      ${GLSL_NOISE}
      void main() {
        vec2 p = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
        float t = uTime * 0.015;
        float n = fbm(p * 1.6 + vec2(t, -t * 0.6));
        float m = fbm(p * 2.4 - vec2(t * 0.7, t) + n);
        float glow = smoothstep(0.95, 0.0, length(p * vec2(0.8, 1.3)));
        vec3 col = uBg;
        col += uA * pow(n, 3.0) * 0.55 * glow;
        col += uB * pow(m, 4.0) * 0.45 * glow;
        col *= 1.0 + uLevel * 0.35;
        gl_FragColor = vec4(col, 1.0);
      }`,
      { uBg: { value: color('#000') }, uA: { value: color('#fff') }, uB: { value: color('#fff') } },
    );

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uLevel: { value: 0 },
        uPixelRatio: { value: 1 },
        uSize: { value: 2.2 },
        uColorA: { value: color('#fff') },
        uColorB: { value: color('#fff') },
        uColorC: { value: color('#fff') },
      },
      vertexShader: /* glsl */ `
        uniform float uTime, uLevel, uPixelRatio, uSize;
        attribute float aRadius, aAngle, aHeight, aSeed, aKind;
        varying float vMix, vAlpha;
        void main() {
          vec3 p;
          float tw = 0.6 + 0.4 * sin(uTime * 1.7 + aSeed * 40.0);
          if (aKind < 0.5) {
            float ang = aAngle + uTime * (0.55 / (aRadius * 0.32 + 1.0));
            float swell = 1.0 + uLevel * 0.16 * (1.0 - clamp(aRadius / 16.0, 0.0, 1.0));
            float r = aRadius * swell + sin(uTime * 0.5 + aSeed * 6.2831) * 0.08;
            p = vec3(cos(ang) * r, aHeight * (1.0 + uLevel * 0.7) + sin(ang * 2.0 + uTime * 0.35) * 0.12, sin(ang) * r);
            vMix = clamp(aRadius / 14.0, 0.0, 1.0);
            vAlpha = 0.3 + 0.7 * (1.0 - vMix);
          } else {
            p = vec3(cos(aAngle) * cos(aHeight), sin(aHeight), sin(aAngle) * cos(aHeight)) * aRadius;
            vMix = aSeed;
            vAlpha = 0.55 * tw;
          }
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float base = aKind < 0.5 ? (0.55 + aSeed * 1.25) : (0.5 + aSeed) * tw * 1.6;
          gl_PointSize = uSize * base * uPixelRatio * (1.0 + uLevel * 0.28 * (1.0 - aKind)) * (60.0 / -mv.z);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColorA, uColorB, uColorC;
        uniform float uLevel;
        varying float vMix, vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d);
          a *= a;
          vec3 col = mix(uColorA, uColorB, vMix);
          col = mix(uColorC, col, smoothstep(0.0, 0.22, vMix));
          gl_FragColor = vec4(col * (1.0 + uLevel * 0.25), a * vAlpha * (1.0 - uLevel * 0.15));
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.group = new THREE.Group();
    this.group.rotation.x = 0.18;
    this.scene.add(this.group);
    this._buildParticles(particleBudget);
    this.setPalette(palette);
    this.pointerX = 0;
    this.pointerY = 0;
  }

  _buildParticles(budget) {
    const count = Math.round(Math.min(18000, Math.max(1500, 7000 * budget)));
    const stars = Math.round(count * 0.18);
    const rand = mulberry32(7);
    const attrs = {
      aRadius: new Float32Array(count), aAngle: new Float32Array(count), aHeight: new Float32Array(count),
      aSeed: new Float32Array(count), aKind: new Float32Array(count),
    };
    for (let i = 0; i < count; i++) {
      attrs.aSeed[i] = rand();
      if (i < count - stars) {
        const arm = i % 3;
        const r = Math.pow(rand(), 1.5) * 14 + 0.4;
        attrs.aRadius[i] = r;
        attrs.aAngle[i] = (arm / 3) * Math.PI * 2 + r * 0.42 + gaussian(rand) * (0.18 + 0.9 / (r + 1.5));
        attrs.aHeight[i] = gaussian(rand) * 0.55 * Math.exp(-r * 0.09);
      } else {
        attrs.aKind[i] = 1;
        attrs.aRadius[i] = 60 + rand() * 80;
        attrs.aAngle[i] = rand() * Math.PI * 2;
        attrs.aHeight[i] = Math.asin(rand() * 2 - 1);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    for (const [name, arr] of Object.entries(attrs)) geometry.setAttribute(name, new THREE.BufferAttribute(arr, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 200);
    this.points = new THREE.Points(geometry, this.material);
    this.group.add(this.points);
  }

  setPalette(p) {
    const u = this.material.uniforms;
    u.uColorA.value.set(p.highlight);
    u.uColorB.value.set(p.primary);
    u.uColorC.value.set(p.secondary);
    const b = this.backdrop.material.uniforms;
    b.uBg.value.set(p.background);
    b.uA.value.set(p.primary);
    b.uB.value.set(p.secondary);
  }

  resize(width, height, pixelRatio) {
    this.camera.aspect = width / height;
    // Keep the nebula framed on tall (mobile portrait) screens.
    this.camera.fov = width / height < 0.8 ? 72 : 55;
    this.camera.updateProjectionMatrix();
    this.material.uniforms.uPixelRatio.value = pixelRatio;
    this.backdrop.material.uniforms.uResolution.value.set(width, height);
  }

  update(f) {
    const u = this.material.uniforms;
    u.uTime.value = f.motionTime;
    u.uLevel.value = f.level;
    const b = this.backdrop.material.uniforms;
    b.uTime.value = f.motionTime;
    b.uLevel.value = f.level;

    // Slow orbit + eased pointer parallax.
    this.pointerX += (f.pointerX - this.pointerX) * 0.04;
    this.pointerY += (f.pointerY - this.pointerY) * 0.04;
    const a = f.motionTime * 0.03;
    this.camera.position.set(Math.sin(a) * 18 + this.pointerX * 3, 5.5 - this.pointerY * 2.5, Math.cos(a) * 18);
    this.camera.lookAt(this.target);
  }

  /** Backdrop only: the theme's atmosphere behind an active visualizer. */
  renderBackdrop(renderer) {
    renderer.clear();
    renderer.render(this.backdrop.scene, this.backdrop.camera);
  }

  render(renderer) {
    renderer.clear();
    renderer.render(this.backdrop.scene, this.backdrop.camera);
    renderer.render(this.scene, this.camera);
  }

  dispose() {
    disposeObject(this.scene);
    disposeObject(this.backdrop.scene);
  }
}
