// The lawn: real blades of grass that bend in the wind, on a ground texture rendered from the same grass.
// The variants (assets/models/grass.glb) were shaped in Hyper3D and Blender. Each blade knows its own root,
// so the vertex shader can bend it, push it aside at the avatar's feet and leave it out when it is far away.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const MODEL_URL = new URL("./models/grass.glb", import.meta.url).href;
const GROUND_URL = new URL("./img/lawn.webp", import.meta.url).href;

const GROUND_SIZE = 3.2; // world units covered by the ground texture before it repeats
const STEP = 0.36; // spacing of the lawn patches within a layer
const LAYERS = 3; // layers of patches on top of each other; the upper ones only show close up
const SPARSE = 15; // the layer number of tufts, tall grass and flowers, which stay visible much farther
const FULL = 3.5; // the lawn is at its densest up to this distance from the camera
const CELL = 2.2; // the lawn is drawn in squares of this size, so whatever is off-screen can be skipped
const REACH = 2.5; // range of distances held by the field texture
const WIND = new THREE.Vector2(0.86, -0.51);

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// How much of the grass is left at a distance (the same sums are in the vertex shader)
const lawnKeep = (d, amount) => amount * LAYERS * Math.pow(FULL / Math.max(d, FULL), 1.1);
const sparseKeep = (d, amount) => clamp((amount * 14) / d, 0.3, 1);

// Shared by the blades, the ground and the trees: the wind passing over a place, and the colour of the lawn there
export const WEATHER = `
uniform float uTime;
uniform vec2 uWind;
uniform sampler2D uNoise;
float gustAt(vec2 p) { // long fronts, rolling across the island at about 3 units a second
  vec2 q = vec2(dot(p, uWind), dot(p, vec2(-uWind.y, uWind.x)));
  return smoothstep(0.38, 0.76, texture2D(uNoise, vec2(q.x * 0.045 - uTime * 0.14, q.y * 0.021)).r);
}
vec3 sheenAt(float gust, float far) { return mix(vec3(1.0), mix(vec3(0.86), vec3(1.26, 1.24, 1.4), gust), 0.3 + 0.7 * far); } // bent grass shows its paler side
vec3 toneAt(vec2 p) {
  float broad = texture2D(uNoise, p * 0.045).g, fine = texture2D(uNoise, p * 0.17 + 0.3).b;
  return mix(vec3(1.14, 1.1, 0.7), vec3(0.8, 1.04, 0.92), broad) * (0.8 + 0.42 * fine);
}`;

const VERTEX = `
#include <common>
#include <packing>
#include <fog_pars_vertex>
#include <lights_pars_begin>
#if NUM_DIR_LIGHT_SHADOWS > 0
  uniform mat4 directionalShadowMatrix[NUM_DIR_LIGHT_SHADOWS];
  uniform sampler2D directionalShadowMap[NUM_DIR_LIGHT_SHADOWS];
#endif
${WEATHER}
uniform float uPixel, uAmount, uRadius;
uniform vec3 uFeet, uTint;
uniform sampler2D uField;
attribute vec4 spot;   // of the piece: x, z, then its turn and size as cos and sin times size
attribute vec4 look;   // of the piece: height, layer, whether it is a flower
attribute vec4 petal;  // of the piece: the colour of its petals
attribute vec4 color;  // colour (as a square root) and kind: leaf 0, stem and seeds 0.5, eye of a flower 0.75, petal 1
attribute vec4 _side;  // direction across the blade, and which edge this is (-1, 0 or 1)
attribute vec2 _root;  // where the blade leaves the ground
attribute vec4 _blade; // place along the blade, rank (high ones go first with distance), a random number, half width
varying vec3 vShade, vGloss;
varying vec2 vLeaf;

vec3 turnBy(vec3 v, vec3 axis, float a) {
  float c = cos(a);
  return v * c + cross(axis, v) * sin(a) + axis * dot(axis, v) * (1.0 - c);
}

float sunlight(vec3 p, float d) { // 1 in the sun, 0 in the shadow of a tree or the avatar
  #if NUM_DIR_LIGHT_SHADOWS > 0
    vec4 s = directionalShadowMatrix[0] * vec4(p, 1.0);
    vec3 q = s.xyz / s.w - vec3(0.0, 0.0, 0.0008);
    if (q.z >= 1.0) return 1.0;
    #define TAP(x, y) step(q.z, unpackRGBAToDepth(texture2D(directionalShadowMap[0], q.xy + vec2(x, y))))
    float lit = TAP(-0.0006, -0.0003) + TAP(0.0006, 0.0003);
    if (d > 14.0) return lit * 0.5;
    return (lit + TAP(0.0003, -0.0006) + TAP(-0.0003, 0.0006)) * 0.25;
  #else
    return 1.0;
  #endif
}

void main() {
  float along = _blade.x, luck = _blade.z, kind = color.a;
  float bloom = 1.0 + look.z * 0.8 * smoothstep(7.0, 24.0, distance(cameraPosition, vec3(spot.x, 0.2, spot.y))); // flowers grow a little with distance, or they'd vanish
  mat2 turn = mat2(spot.z, -spot.w, spot.w, spot.z) * bloom;
  float size = length(spot.zw) * bloom;
  vec2 root = spot.xy + turn * _root;
  float d = distance(cameraPosition, vec3(root.x, 0.1, root.y));

  // Thin out with distance: each blade shrinks away smoothly once its turn has come
  float layer = floor(look.y * 255.0 + 0.5);
  bool sparse = layer > 8.0;
  float keep = sparse ? clamp(uAmount * 14.0 / d, 0.3, 1.0) : uAmount * LAYERS * pow(FULL / max(d, FULL), 1.1) - layer;
  float grow = smoothstep(0.0, 0.15, keep * 1.15 - _blade.y);
  float edge = texture2D(uField, root / (2.0 * uRadius) + 0.5).r * REACH - 0.5; // room up to the nearest paving or obstacle
  if (grow <= 0.0 || (edge < 0.0 && !sparse)) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }

  float tall = size * look.x * 2.0 * (sparse ? 1.0 : mix(0.6, 1.0, smoothstep(0.0, 0.6, edge))) * mix(0.5, 1.0, grow);
  vec2 flatOffset = turn * (position.xz - _root), flatSide = turn * _side.xz, flatNormal = turn * normal.xz;
  vec3 offset = vec3(flatOffset.x, position.y * tall, flatOffset.y);
  vec3 side = normalize(vec3(flatSide.x, _side.y * tall, flatSide.y));
  vec3 n = normalize(vec3(flatNormal.x, normal.y * size, flatNormal.y));

  // Wind: gusts roll over the lawn, and every blade trembles at its own pace while one passes
  float gust = gustAt(root);
  float ripple = texture2D(uNoise, root * 0.12 - uWind * uTime * 0.3).r - 0.5;
  float beat = uTime * (3.4 + 2.8 * luck) + luck * 40.0 + dot(root, uWind) * 1.3;
  vec2 bend = uWind * (0.08 + 0.62 * gust + 0.5 * ripple * (0.35 + gust));
  bend += (uWind * sin(beat) + vec2(-uWind.y, uWind.x) * cos(beat * 0.83)) * (0.03 + 0.11 * gust);
  bend *= 1.0 - 0.5 * look.z; // flower stems are stiffer
  // The avatar's feet push the blades aside
  vec2 away = root - uFeet.xy;
  float near = length(away);
  bend += away / max(near, 0.01) * uFeet.z * (1.0 - smoothstep(0.1, 0.55, near));
  float strength = length(bend);
  vec3 axis = vec3(bend.y, 0.0, -bend.x) / max(strength, 1e-4);
  offset = turnBy(offset, axis, strength * along * (0.45 + 0.55 * along));
  side = turnBy(side, axis, strength * along);
  n = turnBy(n, axis, strength * along);

  // Far away a blade is drawn at least about a pixel wide, or it would flicker
  float width = max(_blade.w * 0.05 * size, uPixel * d * 0.55) * grow;
  vec3 p = vec3(root.x, 0.0, root.y) + offset + side * _side.w * width;
  p.y = max(p.y, 0.004);
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  // Light, worked out per corner. Thin leaves let part of the sun through, which makes them glow against it
  vec3 view = normalize(-mvPosition.xyz), up = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  vec3 leaf = (viewMatrix * vec4(n, 0.0)).xyz;
  leaf *= dot(leaf, view) < 0.0 ? -1.0 : 1.0;
  float far = smoothstep(6.0, 22.0, d);
  vec3 soft = normalize(mix(leaf, up, kind > 0.9 ? 0.2 : mix(0.35, 0.7, far)));
  float canopy = sparse ? 0.26 : 0.075 + 0.09 * look.x;
  float open = kind > 0.6 ? 1.0 : clamp(p.y / canopy, 0.0, 1.0); // 0 deep in the grass, 1 at the top
  float shade = sunlight(p, d) * mix(0.12, 1.0, open * open);
  vec3 through = kind > 0.6 ? vec3(0.75) : vec3(1.15, 1.0, 0.35);
  vec3 light = vec3(0.0), gloss = vec3(0.0);
  #if NUM_HEMI_LIGHTS > 0
    light += mix(hemisphereLights[0].groundColor, hemisphereLights[0].skyColor, 0.5 + 0.5 * dot(soft, hemisphereLights[0].direction)) * mix(0.28, 1.0, open);
  #endif
  #if NUM_DIR_LIGHTS > 0
    for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
      vec3 toward = directionalLights[i].direction, strengthOf = directionalLights[i].color * (i == 0 ? shade : mix(0.3, 1.0, open));
      float facing = dot(soft, toward);
      light += strengthOf * (max(facing, 0.0) + max(-facing, 0.0) * through);
      if (i == 0) gloss += strengthOf * pow(max(dot(leaf, normalize(toward + view)), 0.0), 22.0) * (kind > 0.4 ? 0.0 : 0.05) * (1.0 - 0.6 * far);
    }
  #endif
  #if NUM_POINT_LIGHTS > 0
    IncidentLight lamp;
    for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
      getPointLightInfo(pointLights[i], mvPosition.xyz, lamp);
      light += lamp.color * (0.35 + 0.65 * abs(dot(soft, lamp.direction))) * mix(0.35, 1.0, open);
    }
  #endif

  vec3 own = color.rgb * color.rgb;
  if (kind > 0.9) own *= petal.rgb;
  else if (kind < 0.6) own *= uTint * toneAt(root) * (1.0 + (0.36 - 0.2 * far) * (fract(luck * 7.3) - 0.5)) * sheenAt(gust, far);
  vShade = own * light * RECIPROCAL_PI;
  vGloss = gloss;
  vLeaf = vec2(_side.w, kind < 0.4 ? 1.0 : 0.0);
  #include <fog_vertex>
}`;

const FRAGMENT = `
#include <common>
#include <fog_pars_fragment>
varying vec3 vShade, vGloss;
varying vec2 vLeaf;
void main() {
  // The fold down the middle and the fine veins, once a blade is wide enough on screen to show them
  float close = (1.0 - smoothstep(0.12, 0.45, fwidth(vLeaf.x))) * vLeaf.y;
  float detail = 1.0 + close * (0.09 * cos(vLeaf.x * 21.0) - 0.22 * exp(-vLeaf.x * vLeaf.x * 70.0));
  gl_FragColor = vec4(vShade * detail + vGloss, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

// The ground: the texture is laid twice with different shifts and mixed by a slow noise, so its repeats don't show
const GROUND_MAP = `
{
  vec2 at = vec2(vLawn.x, -vLawn.y) / ${GROUND_SIZE.toFixed(1)}, dx = dFdx(at), dy = dFdy(at);
  float which = texture2D(uNoise, vLawn * 0.021).b * 9.0, whole = floor(which), part = fract(which);
  vec3 a = textureGrad(map, at + sin(vec2(3.0, 7.0) * whole), dx, dy).rgb;
  vec3 b = textureGrad(map, at + sin(vec2(3.0, 7.0) * (whole + 1.0)), dx, dy).rgb;
  vec3 lawn = mix(a, b, smoothstep(0.2, 0.8, part - 0.3 * dot(a - b, vec3(1.0))));
  float d = distance(cameraPosition, vec3(vLawn.x, 0.0, vLawn.y)), shaded = mix(0.5, 1.0, smoothstep(2.0, 13.0, d)); // under the dense grass close by
  diffuseColor.rgb *= lawn * toneAt(vLawn) * sheenAt(gustAt(vLawn), smoothstep(6.0, 22.0, d)) * shaded;
}`;

// Soft random hills that repeat without seams: r = gusts, g = colour patches, b = shifts of the ground texture
function noiseTexture(size = 128) {
  let seed = 41;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const data = new Uint8Array(size * size * 4).fill(255);
  [[4, 8, 16], [5, 10, 20], [3, 6]].forEach((cells, channel) => {
    const sum = new Float32Array(size * size);
    cells.forEach((n, octave) => {
      const knots = Float32Array.from({ length: n * n }, rand), at = (x, y) => knots[(y % n) * n + (x % n)];
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const u = (x / size) * n, v = (y / size) * n, i = Math.floor(u), j = Math.floor(v), f = smooth(0, 1, u - i), g = smooth(0, 1, v - j);
        sum[y * size + x] += lerp(lerp(at(i, j), at(i + 1, j), f), lerp(at(i, j + 1), at(i + 1, j + 1), f), g) / 2 ** octave;
      }
    });
    const low = sum.reduce((a, b) => Math.min(a, b)), high = sum.reduce((a, b) => Math.max(a, b));
    sum.forEach((s, i) => { data[i * 4 + channel] = Math.round(((s - low) / (high - low)) * 255); });
  });
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// radius: of the island. gap(x, z): room up to the nearest paving (negative on it). obstacles: [x, z, radius, wild],
// where taller grass gathers around the wild ones. flowers: [x, z, colour].
export function createGrass({ manager, reduceMotion = false, coarse = false, radius, gap, obstacles, flowers = [] }) {
  const group = new THREE.Group(), AMOUNT = coarse ? 0.45 : 1; // half as dense on phones and tablets
  let seed = 23;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

  const noise = noiseTexture();
  // The room up to the nearest paving or obstacle, sampled once over the island: for planting, and for the shader
  const F = 256, rooms = new Float32Array(F * F), toWorld = (i) => ((i + 0.5) / F - 0.5) * 2 * radius, toCell = (v) => (v / (2 * radius) + 0.5) * F - 0.5;
  for (let j = 0; j < F; j++) for (let i = 0; i < F; i++) rooms[j * F + i] = Math.min(gap(toWorld(i), toWorld(j)), REACH);
  for (const [x, z, r] of obstacles) {
    const reach = r + REACH, i1 = Math.min(F - 1, toCell(x + reach)), j1 = Math.min(F - 1, toCell(z + reach));
    for (let j = Math.max(0, Math.ceil(toCell(z - reach))); j <= j1; j++) for (let i = Math.max(0, Math.ceil(toCell(x - reach))); i <= i1; i++) {
      const dx = toWorld(i) - x, dz = toWorld(j) - z, k = j * F + i;
      rooms[k] = Math.min(rooms[k], Math.sqrt(dx * dx + dz * dz) - r);
    }
  }
  const clearance = (x, z) => rooms[clamp(Math.round(toCell(z)), 0, F - 1) * F + clamp(Math.round(toCell(x)), 0, F - 1)];
  const packed = new Uint8Array(F * F * 4), field = new THREE.DataTexture(packed, F, F);
  rooms.forEach((room, i) => { packed[i * 4] = clamp((room + 0.5) / REACH, 0, 1) * 255; });
  field.magFilter = field.minFilter = THREE.LinearFilter;
  field.needsUpdate = true;

  const shared = { uTime: { value: 0 }, uWind: { value: WIND.clone().normalize() }, uNoise: { value: noise } };
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT, lights: true, fog: true, side: THREE.DoubleSide,
    defines: { LAYERS: LAYERS.toFixed(1), FULL: FULL.toFixed(1), REACH: REACH.toFixed(1) },
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.lights, THREE.UniformsLib.fog, {
      uPixel: { value: 0.001 }, uAmount: { value: AMOUNT }, uRadius: { value: radius },
      uFeet: { value: new THREE.Vector3(0, 0, 0) }, uTint: { value: new THREE.Color(1.5, 1.5, 1.5) },
    }]),
  });
  Object.assign(material.uniforms, shared, { uField: { value: field } });
  const U = material.uniforms;

  // Until the ground texture arrives, and if it never does, the lawn is plain green
  const ground = new THREE.MeshStandardMaterial({ color: 0x4d6b2c, roughness: 1 });
  ground.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vLawn;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLawn = (modelMatrix * vec4(position, 1.0)).xz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vLawn;" + WEATHER)
      .replace("#include <map_fragment>", `#ifdef USE_MAP\n${GROUND_MAP}\n#endif`);
  };
  new THREE.TextureLoader(manager).load(GROUND_URL, (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    ground.map = t;
    ground.color.set(0xffffff);
    ground.needsUpdate = true;
  });

  /* ---------- Planting ---------- */
  const cells = new Map(), planted = {}, PER_PIECE = ["spot", "look", "petal"];
  function plant(kind, x, z, size, height, layer, tint = null) {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL), key = cx * 1000 + cz;
    if (!cells.has(key)) cells.set(key, { sphere: new THREE.Sphere(new THREE.Vector3((cx + 0.5) * CELL, 0.2, (cz + 0.5) * CELL), CELL * 0.71 + 0.5), sets: new Map() });
    const { sets } = cells.get(key), id = kind + layer, a = rand() * Math.PI * 2;
    if (!sets.has(id)) sets.set(id, { kind, layer, spot: [], look: [], petal: [] });
    const s = sets.get(id);
    planted[kind] = (planted[kind] || 0) + 1;
    s.spot.push(x, z, Math.cos(a) * size, Math.sin(a) * size);
    s.look.push(clamp(height / 2, 0, 1) * 255, layer, tint ? 255 : 0, 0);
    s.petal.push(...(tint ? [tint.r * 255, tint.g * 255, tint.b * 255, 255] : [255, 255, 255, 255]));
  }
  const n = Math.ceil(radius / STEP);
  for (let layer = 0; layer < Math.ceil(AMOUNT * LAYERS); layer++) {
    for (let j = -n; j < n; j++) for (let i = -n; i < n; i++) {
      const x = (i + rand()) * STEP, z = (j + rand()) * STEP;
      if (x * x + z * z > (radius - 0.12) ** 2 || clearance(x, z) < -0.28) continue;
      plant(`lawn-${1 + ((rand() * 3) | 0)}`, x, z, 0.85 + rand() * 0.35, 0.8 + rand() * 0.45, layer);
    }
  }
  const either = (kind) => `${kind}-${1 + ((rand() * 2) | 0)}`;
  const patchy = (x, z) => { const at = (v) => Math.floor((v / 26 + 4) * 128) % 128; return noise.image.data[(at(z) * 128 + at(x)) * 4] / 255; };
  for (let i = 0; i < 4200; i++) { // tufts and tall grass: a few on the open lawn, more towards the rim of the island
    const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * (radius - 0.25), x = Math.cos(a) * r, z = Math.sin(a) * r, room = clearance(x, z);
    const wildness = 0.75 * smooth(15.5, 21.5, r) + 0.5 * smooth(0.45, 0.8, patchy(x, z));
    if (room < 0.25 || rand() > wildness * smooth(0.2, 1.1, room)) continue;
    plant(either(rand() < 0.15 + 0.35 * smooth(18, 21.5, r) ? "tall" : "tuft"), x, z, 0.65 + rand() * 0.5, 0.85 + rand() * 0.3, SPARSE);
  }
  for (const [cx, cz, r, wild] of obstacles) { // and around trees and rocks, where a mower wouldn't reach
    if (!wild) continue;
    for (let i = 0, count = Math.round(8 + r * 12); i < count; i++) {
      const a = rand() * Math.PI * 2, out = r + rand() * rand() * 0.9, x = cx + Math.cos(a) * out, z = cz + Math.sin(a) * out;
      if (Math.hypot(x, z) > radius - 0.2 || clearance(x, z) < 0.04) continue;
      plant(either(rand() < 0.3 ? "tall" : "tuft"), x, z, 0.7 + rand() * 0.45, 0.85 + rand() * 0.35, SPARSE);
    }
  }
  for (const [x, z, tint] of flowers) plant(`flower-${1 + ((rand() * 3) | 0)}`, x, z, 0.85 + rand() * 0.4, 0.85 + rand() * 0.4, SPARSE, tint);
  for (const c of cells.values()) c.sets = [...c.sets.values()].map((s) => ({ ...s, spot: new Float32Array(s.spot), look: new Uint8Array(s.look), petal: new Uint8Array(s.petal), count: s.look.length / 4 }));

  /* ---------- Drawing ---------- */
  // One batch per variant and level of detail, refilled with the pieces in sight whenever the view has moved a little.
  // SLACK and TURN are how far the camera may move and turn before that; the squares around the view cover for it.
  const batches = new Map(), shapes = new Map();
  function batch(kind, level) {
    const id = `${kind}|${level}`;
    if (batches.has(id)) return batches.get(id);
    const source = shapes.get(kind)[level === 0 ? 0 : 1], geo = new THREE.InstancedBufferGeometry(), data = {};
    for (const [name, attr] of Object.entries(source.attributes)) geo.setAttribute(name, attr);
    geo.setIndex(source.index);
    for (const name of PER_PIECE) {
      data[name] = new (name === "spot" ? Float32Array : Uint8Array)(planted[kind] * 4);
      geo.setAttribute(name, new THREE.InstancedBufferAttribute(data[name], 4, name !== "spot").setUsage(THREE.DynamicDrawUsage));
    }
    const mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    group.add(mesh);
    const b = { geo, mesh, data, steps: source.userData.steps, count: 0, keep: 0 };
    batches.set(id, b);
    return b;
  }
  const SLACK = 0.35, TURN = 0.015, frustum = new THREE.Frustum(), view = new THREE.Matrix4(), around = new THREE.Sphere();
  const seen = { position: new THREE.Vector3(), turn: new THREE.Quaternion(), lens: new THREE.Matrix4(), amount: -1 };
  function plan(camera) {
    const amount = U.uAmount.value;
    if (amount === seen.amount && camera.position.distanceTo(seen.position) < SLACK && camera.quaternion.angleTo(seen.turn) < TURN && camera.projectionMatrix.equals(seen.lens)) return;
    seen.position.copy(camera.position);
    seen.turn.copy(camera.quaternion);
    seen.lens.copy(camera.projectionMatrix);
    seen.amount = amount;
    camera.updateMatrixWorld(); // it has just been moved
    frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const b of batches.values()) { b.count = 0; b.keep = 0; }
    for (const { sphere, sets } of cells.values()) {
      const reach = camera.position.distanceTo(sphere.center), d = Math.max(0, reach - sphere.radius - SLACK);
      around.set(sphere.center, sphere.radius + SLACK + reach * TURN);
      if (!frustum.intersectsSphere(around)) continue;
      for (const s of sets) {
        const sparse = s.layer === SPARSE, keep = sparse ? sparseKeep(d, amount) : Math.min(1, lawnKeep(d, amount) - s.layer);
        if (keep <= 0) continue;
        const b = batch(s.kind, d < (sparse ? 9 : 6) ? 0 : keep > 0.5 ? 1 : keep > 0.25 ? 2 : 3);
        for (const name of PER_PIECE) b.data[name].set(s[name], b.count * 4);
        b.count += s.count;
        b.keep = Math.max(b.keep, keep);
      }
    }
    for (const b of batches.values()) {
      b.mesh.visible = b.count > 0;
      if (!b.count) continue;
      b.geo.instanceCount = b.count;
      b.geo.setDrawRange(0, b.steps[Math.min(16, Math.ceil(Math.min(1, b.keep * 1.15) * 16))]);
      for (const name of PER_PIECE) {
        const attr = b.geo.attributes[name];
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, b.count * 4);
        attr.needsUpdate = true;
      }
    }
  }

  // The island works without the grass, should it fail to load
  new GLTFLoader(manager).loadAsync(MODEL_URL)
    .then((gltf) => { for (const o of gltf.scene.children) shapes.set(o.name, o.children.map((m) => m.geometry)); })
    .catch((err) => console.error("The grass could not be loaded.", err));

  // If the pictures come too slowly (under about 25 a second), thin the grass out step by step. If that
  // doesn't help, something else is the cause (a battery saver, say), and the grass comes back for good.
  const pace = { ms: 16, wait: 8, start: 0, done: coarse ? 0.2 : 0.35 };
  function keepPace(dt) {
    if (pace.done === null || dt > 0.12) return; // long gaps are pauses, not slow drawing
    pace.ms += (dt * 1000 - pace.ms) * 0.04;
    if ((pace.wait -= dt) > 0 || pace.ms < 40) return;
    pace.wait = 1.5;
    pace.start ||= pace.ms;
    U.uAmount.value *= 0.8;
    if (U.uAmount.value > pace.done) return;
    if (pace.ms > pace.start * 0.85) U.uAmount.value = AMOUNT;
    pace.done = null;
  }

  // dt: seconds since the last picture. height: of the picture in pixels. feet: where the avatar stands
  function update(time, dt, camera, height, feet) {
    if (!shapes.size) return;
    keepPace(dt);
    if (!reduceMotion) shared.uTime.value = time;
    U.uPixel.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / height;
    U.uFeet.value.set(feet.x, feet.z, 1.25);
    plan(camera);
  }
  return { group, ground, update, wind: { ...shared, uAmount: U.uAmount } };
}
