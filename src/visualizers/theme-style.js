import * as THREE from 'three';

/**
 * Per-theme rendering personality shared by all visualizers. Visualizers read
 * these numbers instead of branching on theme names everywhere.
 *
 *  sprite      0 = soft glow (cosmic), 1 = hard square pixel (cyberpunk), 2 = crisp dot (minimal)
 *  additive    additive light vs. normal alpha compositing
 *  glow        overall bloom-ish brightness multiplier
 *  glitch      strength of digital artefacts on transients
 *  densityMul  particle density multiplier (minimal is deliberately sparse)
 *  segments    LED-style segmentation for bars (0 = solid)
 *  thinness    line / bar thickness multiplier
 */
const STYLES = {
  cosmic: { id: 'cosmic', sprite: 0, additive: true, glow: 1.0, glitch: 0, densityMul: 1, segments: 0, thinness: 1, sizeMul: 1 },
  cyberpunk: { id: 'cyberpunk', sprite: 1, additive: true, glow: 0.9, glitch: 1, densityMul: 0.85, segments: 1, thinness: 0.9, sizeMul: 0.9 },
  minimal: { id: 'minimal', sprite: 2, additive: false, glow: 0.0, glitch: 0, densityMul: 0.45, segments: 0, thinness: 0.45, sizeMul: 0.75 },
};

export function themeStyle(themeId) {
  return STYLES[themeId] || STYLES.cosmic;
}

export function blendingFor(style) {
  return style.additive ? THREE.AdditiveBlending : THREE.NormalBlending;
}

/** Writes palette colours into existing THREE.Color uniforms (no allocation). */
export function applyPalette(uniforms, palette) {
  if (uniforms.uPrimary) uniforms.uPrimary.value.set(palette.primary);
  if (uniforms.uSecondary) uniforms.uSecondary.value.set(palette.secondary);
  if (uniforms.uHighlight) uniforms.uHighlight.value.set(palette.highlight);
  if (uniforms.uBackground) uniforms.uBackground.value.set(palette.background);
}

export function paletteUniforms() {
  return {
    uPrimary: { value: new THREE.Color() },
    uSecondary: { value: new THREE.Color() },
    uHighlight: { value: new THREE.Color() },
    uBackground: { value: new THREE.Color() },
  };
}

/** Ashima 3D simplex noise (MIT), for vertex/fragment shaders. */
export const GLSL_SIMPLEX = /* glsl */ `
  vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
  vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
  float snoise(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
    vec3 i = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;
    i = mod289(i);
    vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
    float n_ = 0.142857142857;
    vec3 ns = n_ * D.wyz - D.xzx;
    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);
    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);
    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);
    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));
    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);
    vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
    vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
  }
`;

/** Float data texture (width × 1, RED channel) for streaming audio arrays to shaders. */
export function createAudioTexture(width) {
  const data = new Float32Array(width * 4);
  const tex = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Copy up to 4 parallel arrays into an RGBA float texture (r, g, b, a channels). */
export function writeAudioTexture(tex, r, g, b, a) {
  const data = tex.image.data;
  const n = tex.image.width;
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    data[j] = r ? r[i] : 0;
    data[j + 1] = g ? g[i] : 0;
    data[j + 2] = b ? b[i] : 0;
    data[j + 3] = a ? a[i] : 0;
  }
  tex.needsUpdate = true;
}
