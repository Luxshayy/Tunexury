import * as THREE from 'three';
import { createBackdrop, GLSL_NOISE, color, disposeObject, mulberry32 } from './shared.js';

/**
 * Cyberpunk environment: an anti-aliased scrolling neon grid floor running to a
 * horizon, wireframe pylons streaming past the camera, a rotating wireframe core
 * and restrained horizontal glitch bands that fire on loud transients.
 */
export class CyberpunkEnvironment {
  constructor({ palette, particleBudget, reducedMotion }) {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x000000, 12, 70);
    this.camera = new THREE.PerspectiveCamera(62, 1, 0.1, 200);
    this.camera.position.set(0, 0.7, 7);
    this.lookTarget = new THREE.Vector3(0, 0.9, -20);
    this.reducedMotion = reducedMotion;
    this.scroll = 0;
    this.glitch = 0;
    this.pointerX = 0;
    this.pointerY = 0;

    this.backdrop = createBackdrop(
      /* glsl */ `
      precision highp float;
      uniform float uTime, uLevel, uGlitch, uStage;
      uniform vec2 uResolution;
      uniform vec3 uBg, uA, uB, uC;
      varying vec2 vUv;
      ${GLSL_NOISE}
      void main() {
        vec2 uv = vUv;
        float band = floor(uv.y * 48.0);
        float g = step(0.975, hash21(vec2(band, floor(uTime * 9.0)))) * uGlitch;
        uv.x += g * (hash21(vec2(band, 3.0)) - 0.5) * 0.08;
        vec3 col;
        if (uStage < 0.5) {
          // Ambient scene: the neon horizon the grid floor runs into.
          float horizon = 0.42;
          float dy = uv.y - horizon;
          col = mix(uBg, uBg * 0.6, smoothstep(0.0, 0.6, dy));
          col += uB * exp(-abs(dy) * 16.0) * (0.42 + uLevel * 0.5);
          col += uA * exp(-abs(dy) * 60.0) * 0.35;
          float haze = fbm(vec2(uv.x * 3.0 + uTime * 0.02, uv.y * 6.0));
          col += uB * haze * 0.05 * smoothstep(0.0, 0.25, dy);
        } else {
          // Behind a visualizer: no horizon crossing the subject. Neon light lives at the
          // frame edges (magenta floor glow, cyan ceiling spill) and the centre stays dark.
          col = uBg * 0.75;
          col += uB * exp(-uv.y * 7.0) * (0.22 + uLevel * 0.2);
          col += uA * exp(-(1.0 - uv.y) * 9.0) * 0.08;
          float haze = fbm(vec2(uv.x * 3.0 + uTime * 0.02, uv.y * 4.0));
          col += uB * haze * 0.035 * exp(-uv.y * 3.0);
          vec2 c = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
          col *= 1.0 - 0.35 * smoothstep(0.3, 1.0, length(c)); // keeps the eye on the centre
        }
        col += uC * g * 0.35;
        col *= 0.93 + 0.07 * sin(gl_FragCoord.y * 1.6);
        gl_FragColor = vec4(col, 1.0);
      }`,
      {
        uGlitch: { value: 0 },
        uStage: { value: 0 },
        uBg: { value: color('#000') }, uA: { value: color('#fff') }, uB: { value: color('#fff') }, uC: { value: color('#fff') },
      },
    );

    // Neon grid floor — lines are computed per-pixel with fwidth anti-aliasing.
    this.gridMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uScroll: { value: 0 }, uLevel: { value: 0 },
        uA: { value: color('#fff') }, uB: { value: color('#fff') }, uFogColor: { value: color('#000') },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }
      `,
      fragmentShader: /* glsl */ `
        uniform float uScroll, uLevel;
        uniform vec3 uA, uB, uFogColor;
        varying vec3 vWorld;
        float gridLine(vec2 coord, float width) {
          vec2 g = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
          return 1.0 - min(min(g.x, g.y) / width, 1.0);
        }
        void main() {
          vec2 coord = vec2(vWorld.x, vWorld.z + uScroll);
          float minor = gridLine(coord / 1.5, 1.0);
          float major = gridLine(coord / 7.5, 1.4);
          float dist = length(vWorld.xz - vec2(0.0, 4.0));
          float fade = exp(-dist * 0.045);
          float pulse = 0.55 + uLevel * 1.4;
          vec3 col = uA * minor * 0.55 * pulse + uB * major * 0.9 * pulse;
          float alpha = clamp((minor * 0.55 + major) * fade, 0.0, 1.0);
          gl_FragColor = vec4(col * fade, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(160, 160, 1, 1), this.gridMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, -1.6, -40);
    this.scene.add(floor);

    // Wireframe pylons that stream past both sides of the camera.
    this.pylonMaterialA = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75 });
    this.pylonMaterialB = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 });
    const pylonGeometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.6, 1, 0.6));
    this.pylons = [];
    this.pylonSpan = 84;
    const rand = mulberry32(11);
    for (let i = 0; i < 14; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const mesh = new THREE.LineSegments(pylonGeometry, side < 0 ? this.pylonMaterialA : this.pylonMaterialB);
      const h = 1.5 + rand() * 5;
      mesh.scale.set(1, h, 1);
      mesh.userData = { base: (i / 14) * this.pylonSpan, x: side * (5 + rand() * 4), h };
      this.scene.add(mesh);
      this.pylons.push(mesh);
    }

    // Wireframe core.
    this.core = new THREE.Group();
    this.coreOuter = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(2.1, 1)),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, fog: false }),
    );
    this.coreInner = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.OctahedronGeometry(1.0, 0)),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, fog: false }),
    );
    this.core.add(this.coreOuter, this.coreInner);
    this.core.position.set(0, 1.6, -10);
    this.scene.add(this.core);

    // Data motes rising off the grid.
    const motes = Math.round(Math.min(900, Math.max(120, 360 * particleBudget)));
    const positions = new Float32Array(motes * 3);
    for (let i = 0; i < motes; i++) {
      positions[i * 3] = (rand() - 0.5) * 40;
      positions[i * 3 + 1] = rand() * 10 - 1.5;
      positions[i * 3 + 2] = -rand() * 60 + 4;
    }
    const moteGeometry = new THREE.BufferGeometry();
    moteGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.moteMaterial = new THREE.PointsMaterial({
      size: 0.07, color: 0xffffff, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.motes = new THREE.Points(moteGeometry, this.moteMaterial);
    this.scene.add(this.motes);

    this.setPalette(palette);
  }

  setPalette(p) {
    const b = this.backdrop.material.uniforms;
    b.uBg.value.set(p.background);
    b.uA.value.set(p.primary);
    b.uB.value.set(p.secondary);
    b.uC.value.set(p.highlight);
    this.gridMaterial.uniforms.uA.value.set(p.primary);
    this.gridMaterial.uniforms.uB.value.set(p.secondary);
    this.scene.fog.color.set(p.background);
    this.pylonMaterialA.color.set(p.primary);
    this.pylonMaterialB.color.set(p.secondary);
    this.coreOuter.material.color.set(p.primary);
    this.coreInner.material.color.set(p.secondary);
    this.moteMaterial.color.set(p.primary);
  }

  resize(width, height) {
    this.camera.aspect = width / height;
    this.camera.fov = width / height < 0.8 ? 80 : 62;
    this.camera.updateProjectionMatrix();
    this.backdrop.material.uniforms.uResolution.value.set(width, height);
  }

  update(f) {
    const dt = f.motionDelta;
    this.scroll += dt * (3.2 + f.level * 9);
    this.gridMaterial.uniforms.uScroll.value = this.scroll;
    this.gridMaterial.uniforms.uLevel.value = f.level;

    // Glitch fires on sudden jumps in level, then decays quickly.
    if (!this.reducedMotion && f.levelRise > 0.16) this.glitch = Math.min(0.8, this.glitch + f.levelRise * 2);
    this.glitch *= Math.exp(-dt * 6);
    const b = this.backdrop.material.uniforms;
    b.uTime.value = f.motionTime;
    b.uLevel.value = f.level;
    b.uGlitch.value = this.glitch;

    for (const p of this.pylons) {
      const z = ((p.userData.base + this.scroll) % this.pylonSpan) - this.pylonSpan + 8;
      p.position.set(p.userData.x, -1.6 + p.userData.h / 2, z);
    }

    const s = 1 + f.level * 0.35;
    this.core.scale.setScalar(s);
    this.coreOuter.rotation.set(f.motionTime * 0.21, f.motionTime * 0.33, 0);
    this.coreInner.rotation.set(-f.motionTime * 0.5, f.motionTime * 0.17, f.motionTime * 0.3);

    const pos = this.motes.geometry.attributes.position;
    const arr = pos.array;
    const rise = dt * (0.4 + f.level * 2.0);
    for (let i = 1; i < arr.length; i += 3) {
      arr[i] += rise;
      if (arr[i] > 8.5) arr[i] = -1.5;
    }
    pos.needsUpdate = true;

    this.pointerX += (f.pointerX - this.pointerX) * 0.05;
    this.pointerY += (f.pointerY - this.pointerY) * 0.05;
    this.camera.position.set(this.pointerX * 1.4, 0.7 - this.pointerY * 0.6, 7);
    this.camera.lookAt(this.lookTarget);
  }

  /** Backdrop only: the theme's atmosphere behind an active visualizer. */
  renderBackdrop(renderer) {
    this.backdrop.material.uniforms.uStage.value = 1;
    renderer.clear();
    renderer.render(this.backdrop.scene, this.backdrop.camera);
  }

  render(renderer) {
    this.backdrop.material.uniforms.uStage.value = 0;
    renderer.clear();
    renderer.render(this.backdrop.scene, this.backdrop.camera);
    renderer.render(this.scene, this.camera);
  }

  dispose() {
    disposeObject(this.scene);
    disposeObject(this.backdrop.scene);
  }
}
