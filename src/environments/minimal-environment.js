import * as THREE from 'three';
import { createBackdrop, GLSL_NOISE, color, disposeObject, mulberry32 } from './shared.js';

/**
 * Minimal Luxury environment: hairline orbital rings at precise tilts around a
 * fresnel-lit pearl, sparse drifting dust, and a soft graphite backdrop with
 * fine film grain. Motion is slow and exact; audio adds breath, not chaos.
 */
export class MinimalEnvironment {
  constructor({ palette, particleBudget }) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
    this.camera.position.set(0, 1.4, 16);
    this.target = new THREE.Vector3(0, 0, 0);
    this.pointerX = 0;
    this.pointerY = 0;

    this.backdrop = createBackdrop(
      /* glsl */ `
      precision highp float;
      uniform float uTime, uLevel;
      uniform vec2 uResolution;
      uniform vec3 uBg, uA;
      varying vec2 vUv;
      ${GLSL_NOISE}
      void main() {
        vec2 p = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
        float r = length(p);
        vec3 col = uBg * (1.18 - r * 0.45);
        col += uA * 0.018 * smoothstep(0.6, 0.0, r) * (1.0 + uLevel);
        float grain = hash21(gl_FragCoord.xy + fract(uTime) * 91.0) - 0.5;
        col += grain * 0.018;
        gl_FragColor = vec4(col, 1.0);
      }`,
      { uBg: { value: color('#000') }, uA: { value: color('#fff') } },
    );

    // Rings: one shared unit-circle geometry, scaled per ring.
    const segments = 320;
    const circle = new Float32Array(segments * 3);
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      circle[i * 3] = Math.cos(a);
      circle[i * 3 + 2] = Math.sin(a);
    }
    const ringGeometry = new THREE.BufferGeometry();
    ringGeometry.setAttribute('position', new THREE.BufferAttribute(circle, 3));

    const specs = [
      { r: 2.3, tilt: 0.52, roll: 0.22, yaw: 0.2, speed: 0.16, op: 0.6, accent: true },
      { r: 3.1, tilt: 0.34, roll: -0.16, yaw: -0.5, speed: -0.1, op: 0.36 },
      { r: 3.9, tilt: 0.66, roll: 0.38, yaw: 0.9, speed: 0.07, op: 0.28 },
      { r: 4.8, tilt: 0.26, roll: -0.3, yaw: -1.2, speed: -0.05, op: 0.2 },
      { r: 5.9, tilt: 0.46, roll: 0.1, yaw: 0.4, speed: 0.035, op: 0.15 },
      { r: 7.2, tilt: 0.18, roll: -0.06, yaw: 1.7, speed: -0.02, op: 0.1 },
    ];
    this.rings = specs.map((spec, i) => {
      const material = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: spec.op });
      const line = new THREE.LineLoop(ringGeometry, material);
      line.scale.setScalar(spec.r);
      // Order Y·Z·X: tilt the ring, roll it, then precess it around the vertical axis.
      const pivot = new THREE.Group();
      pivot.rotation.order = 'YZX';
      pivot.rotation.set(spec.tilt, spec.yaw, spec.roll);
      pivot.add(line);
      this.scene.add(pivot);
      // A single bead travels each ring: precise, legible motion.
      const bead = new THREE.Mesh(new THREE.SphereGeometry(i === 0 ? 0.06 : 0.04, 12, 12), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      pivot.add(bead);
      return { spec, line, pivot, bead, material, phase: i * 1.7 };
    });

    // Pearl with a fresnel rim.
    this.pearlMaterial = new THREE.ShaderMaterial({
      uniforms: { uRim: { value: color('#fff') }, uCore: { value: color('#000') }, uLevel: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec3 vN; varying vec3 vV;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uRim, uCore; uniform float uLevel;
        varying vec3 vN; varying vec3 vV;
        void main() {
          float f = pow(1.0 - max(dot(vN, vV), 0.0), 2.6);
          float key = max(dot(vN, normalize(vec3(-0.5, 0.7, 0.6))), 0.0);
          vec3 col = uCore + uRim * (f * (0.85 + uLevel * 0.6) + key * 0.08);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.pearl = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 48), this.pearlMaterial);
    this.scene.add(this.pearl);

    // Dust.
    const rand = mulberry32(3);
    const count = Math.round(Math.min(900, Math.max(120, 380 * particleBudget)));
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (rand() - 0.5) * 34;
      positions[i * 3 + 1] = (rand() - 0.5) * 20;
      positions[i * 3 + 2] = (rand() - 0.5) * 20 - 4;
    }
    const dustGeometry = new THREE.BufferGeometry();
    dustGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.dustMaterial = new THREE.PointsMaterial({ size: 0.035, color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false });
    this.dust = new THREE.Points(dustGeometry, this.dustMaterial);
    this.scene.add(this.dust);

    this.setPalette(palette);
  }

  setPalette(p) {
    const b = this.backdrop.material.uniforms;
    b.uBg.value.set(p.background);
    b.uA.value.set(p.secondary);
    this.rings.forEach((r) => {
      r.material.color.set(r.spec.accent ? p.secondary : p.primary);
      r.bead.material.color.set(r.spec.accent ? p.highlight : p.primary);
    });
    this.pearlMaterial.uniforms.uRim.value.set(p.primary);
    this.pearlMaterial.uniforms.uCore.value.set(p.background).multiplyScalar(1.4);
    this.dustMaterial.color.set(p.secondary);
  }

  resize(width, height) {
    this.camera.aspect = width / height;
    this.camera.fov = width / height < 0.8 ? 62 : 40;
    this.camera.updateProjectionMatrix();
    this.backdrop.material.uniforms.uResolution.value.set(width, height);
  }

  update(f) {
    const t = f.motionTime;
    const b = this.backdrop.material.uniforms;
    b.uTime.value = t;
    b.uLevel.value = f.level;

    this.rings.forEach((r, i) => {
      r.pivot.rotation.y = r.spec.yaw + t * r.spec.speed;
      const breathe = 1 + f.level * (i === 0 ? 0.12 : 0.05 / (i * 0.5 + 1));
      r.line.scale.setScalar(r.spec.r * breathe);
      const a = r.phase + t * (0.35 / (i + 1));
      r.bead.position.set(Math.cos(a) * r.spec.r * breathe, 0, Math.sin(a) * r.spec.r * breathe);
      r.material.opacity = r.spec.op * (1 + f.level * 0.8);
    });

    this.pearl.scale.setScalar(1 + f.level * 0.14);
    this.pearlMaterial.uniforms.uLevel.value = f.level;
    this.dust.rotation.y = t * 0.01;
    this.dust.position.y = Math.sin(t * 0.05) * 0.4;

    this.pointerX += (f.pointerX - this.pointerX) * 0.03;
    this.pointerY += (f.pointerY - this.pointerY) * 0.03;
    this.camera.position.set(this.pointerX * 2, 1.4 - this.pointerY * 1.2, 16);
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
