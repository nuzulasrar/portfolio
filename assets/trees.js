// The trees: lindens, birches and spruces grown in Blender, with leaves and bark taken from Hyper3D models.
// assets/models/trees.glb holds the wood of each tree, a few kinds of twig, and the places where the twigs sit.
// Trees sway in the same wind as the grass; the leaves turn, flutter, let the sun through and cast real shadows.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { WEATHER } from "./grass.js";

const MODEL_URL = new URL("./models/trees.glb", import.meta.url).href;

const NEAR = 6.5, MID = 14; // up to these distances a tree is drawn in full, and in medium detail
const FULL = 12; // up to this distance a tree keeps all its leaves; farther away it has fewer, larger ones
const FEWEST = 0.45; // but never less than this share of them
const UNIT = 6; // the model file stores positions as a fraction of this

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const SWAY = `
${WEATHER}
// How far the wind moves a point of a tree: all of it leans in a gust, and each main branch swings at its own pace
vec3 swayAt(vec3 p, vec2 foot, float height, float reach, float phase) {
  float gust = gustAt(foot), up = clamp(p.y / height, 0.0, 1.0), beat = uTime * (1.6 + 0.9 * phase) + phase * 40.0;
  vec3 along = vec3(uWind.x, 0.0, uWind.y), across = vec3(-uWind.y, 0.0, uWind.x);
  vec3 lean = along * height * up * up * (0.006 + 0.042 * gust + 0.014 * sin(uTime * 1.2 + foot.x + foot.y) * (0.35 + gust));
  return lean + reach * (0.2 + 0.8 * gust) * (along * sin(beat) * 0.075 + across * cos(beat * 0.8) * 0.06 + vec3(0.0, sin(beat * 1.3 + 1.0) * 0.07, 0.0));
}`;

const LEAF_VERTEX = `
#include <common>
#ifndef DEPTH
  #include <packing>
  #include <fog_pars_vertex>
  #include <lights_pars_begin>
  #if NUM_DIR_LIGHT_SHADOWS > 0
    uniform mat4 directionalShadowMatrix[NUM_DIR_LIGHT_SHADOWS];
    uniform sampler2D directionalShadowMap[NUM_DIR_LIGHT_SHADOWS];
  #endif
  uniform vec3 uTint;
  varying vec3 vShade, vGloss;
#endif
${SWAY}
uniform float uAmount;
uniform vec3 uWatch;   // the avatar, who must not disappear behind leaves
attribute vec4 spot;   // of the twig: position and size
attribute vec4 turn;   // of the twig: rotation
attribute vec4 tree;   // of its tree: x, z, height, height of the crown's middle
attribute vec4 look;   // of the twig: how open it lies (0 deep in the crown), reach and phase of its branch, a random number
attribute vec4 color;  // colour as a square root
attribute vec4 _root;  // where the leaf meets the twig
attribute vec4 _leaf;  // place along the leaf, rank (high ones go first with distance), a random number, kind: leaf 0, needles 0.3, wood 1
varying vec3 vMap;     // place in the leaf texture, and whether there is a texture at all

vec3 spin(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec3 turnBy(vec3 v, vec3 axis, float a) {
  float c = cos(a);
  return v * c + cross(axis, v) * sin(a) + axis * dot(axis, v) * (1.0 - c);
}

void main() {
  vec3 middle = vec3(tree.x, tree.w, tree.y);
  float kind = _leaf.w, luck = _leaf.z, far = distance(cameraPosition, middle);

  // Farther away there are fewer leaves, but larger ones, so the crown stays as full
  #ifdef DEPTH
    float keep = 0.45;
  #else
    float keep = clamp(FULL / far, FEWEST, 1.0) * (0.55 + 0.45 * uAmount);
  #endif
  float grow = kind > 0.2 ? 1.0 : smoothstep(0.0, 0.12, keep * 1.12 - _leaf.y) / sqrt(keep);
  #ifndef DEPTH
    // Make way for the view of the avatar, and for the camera itself: one leaf after the other goes, then the twigs
    vec3 sight = uWatch - cameraPosition;
    float t = clamp(dot(spot.xyz - cameraPosition, sight) / dot(sight, sight), 0.0, 0.93);
    grow *= smoothstep(0.0, 0.1, smoothstep(0.45, 1.35, distance(spot.xyz, cameraPosition + sight * t)) * 1.1 - luck * (kind > 0.9 ? 0.3 : 1.0));
  #endif
  if (grow <= 0.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }

  // Leaves flutter on their stalks, twigs bend and tremble, branches and tree sway
  float gust = gustAt(tree.xy), beat = uTime * (5.0 + 4.0 * luck) + luck * 50.0;
  vec3 hinge = normalize(vec3(sin(luck * 43.0), 0.35, cos(luck * 43.0)));
  float flutter = kind > 0.2 ? 0.0 : sin(beat) * (0.08 + 0.42 * gust);
  vec3 offset = spin(turn, _root.xyz + turnBy((position - _root.xyz) * grow, hinge, flutter)) * spot.w;
  vec3 n = spin(turn, turnBy(normal, hinge, flutter));
  float pace = uTime * (2.4 + 1.8 * look.w) + look.w * 60.0;
  vec2 bend = uWind * (0.04 + 0.34 * gust) + (uWind * sin(pace) + vec2(-uWind.y, uWind.x) * cos(pace * 0.83)) * (0.03 + 0.13 * gust);
  float strength = length(bend) * clamp(length(offset) / 0.4, 0.0, 1.2) * (kind > 0.2 && kind < 0.9 ? 0.6 : 1.0);
  vec3 axis = vec3(bend.y, 0.0, -bend.x) / max(length(bend), 1e-4);
  offset = turnBy(offset, axis, strength);
  n = normalize(turnBy(n, axis, strength));
  vec3 p = spot.xyz + swayAt(spot.xyz, tree.xy, tree.z, look.y, look.z) + offset;
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  vMap = vec3(uv, kind > 0.9 ? 0.0 : 1.0);

  #ifndef DEPTH
    // Light, worked out per corner: each leaf for itself, softened by its place in the round crown
    vec3 view = normalize(-mvPosition.xyz), out3 = normalize((p - middle) * vec3(1.0, 0.7, 1.0) + vec3(0.0, 0.35, 0.0));
    vec3 leaf = (viewMatrix * vec4(n, 0.0)).xyz, crown = (viewMatrix * vec4(out3, 0.0)).xyz;
    leaf *= dot(leaf, view) < 0.0 ? -1.0 : 1.0;
    vec3 soft = normalize(mix(leaf, crown, mix(0.4, 0.6, smoothstep(6.0, 22.0, far))));
    float open = mix(0.25, 1.0, look.x), sun = 1.0;
    #if NUM_DIR_LIGHT_SHADOWS > 0
      vec3 toSun = (vec4(directionalLights[0].direction, 0.0) * viewMatrix).xyz;
      vec4 s = directionalShadowMatrix[0] * vec4(p + toSun * 0.09, 1.0);
      vec3 q = s.xyz / s.w - vec3(0.0, 0.0, 0.0006);
      if (q.z < 1.0) {
        #define TAP(x, y) step(q.z, unpackRGBAToDepth(texture2D(directionalShadowMap[0], q.xy + vec2(x, y))))
        sun = (TAP(-0.0009, -0.0004) + TAP(0.0004, -0.0009) + TAP(0.0009, 0.0004) + TAP(-0.0004, 0.0009)) * 0.25;
      }
    #endif
    bool needles = kind > 0.2 && kind < 0.9;
    vec3 through = needles ? vec3(0.35, 0.4, 0.15) : vec3(1.05, 1.0, 0.3);
    vec3 light = vec3(0.0), gloss = vec3(0.0);
    #if NUM_HEMI_LIGHTS > 0
      light += mix(hemisphereLights[0].groundColor, hemisphereLights[0].skyColor, 0.5 + 0.5 * dot(soft, hemisphereLights[0].direction)) * open;
    #endif
    #if NUM_DIR_LIGHTS > 0
      for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
        vec3 toward = directionalLights[i].direction, strengthOf = directionalLights[i].color * (i == 0 ? sun * (0.35 + 0.65 * open) : open);
        float facing = dot(soft, toward);
        light += strengthOf * (max(facing, 0.0) + max(-facing, 0.0) * through);
        if (i == 0) gloss += strengthOf * pow(max(dot(leaf, normalize(toward + view)), 0.0), 26.0) * (kind > 0.2 ? 0.015 : 0.06);
      }
    #endif
    #if NUM_POINT_LIGHTS > 0
      IncidentLight lamp;
      for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
        getPointLightInfo(pointLights[i], mvPosition.xyz, lamp);
        light += lamp.color * (0.35 + 0.65 * abs(dot(soft, lamp.direction))) * open;
      }
    #endif
    vec3 own = color.rgb * color.rgb * 1.25 * mix(vec3(1.0), mix(vec3(1.18, 1.08, 0.75), vec3(0.84, 0.98, 1.0), fract(tree.x * 3.7 + tree.y)), 0.7);
    vShade = own * uTint * (0.84 + 0.32 * fract(luck * 7.3 + look.w)) * light * RECIPROCAL_PI;
    vGloss = gloss;
    #include <fog_vertex>
  #endif
}`;

const LEAF_FRAGMENT = `
#include <common>
#ifdef DEPTH
  #include <packing>
#else
  #include <fog_pars_fragment>
  varying vec3 vShade, vGloss;
#endif
uniform sampler2D uLeaves;
varying vec3 vMap;
void main() {
  vec4 leaf = vMap.z > 0.5 ? texture2D(uLeaves, vMap.xy) : vec4(1.0);
  // Needles are see-through between; keep them as thick from afar, where the texture blurs
  vec2 size = vMap.xy * vec2(512.0, 768.0), dx = dFdx(size), dy = dFdy(size);
  leaf.a *= 1.0 + 0.2 * max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
  #ifdef DEPTH
    if (leaf.a < 0.5) discard;
    gl_FragColor = packDepthToRGBA(gl_FragCoord.z);
  #else
    float edge = clamp((leaf.a - 0.5) / max(fwidth(leaf.a), 0.0001) + 0.5, 0.0, 1.0);
    if (edge < 0.05) discard;
    gl_FragColor = vec4(leaf.rgb * vShade + vGloss, edge);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  #endif
}`;

// trees: [x, z, height, turn, kind]. wind: the uniforms shared with the grass
export function createTrees({ manager, wind, trees }) {
  const group = new THREE.Group(), batches = new Map(), PER_TWIG = ["spot", "turn", "tree", "look"];
  const U = { uWatch: { value: new THREE.Vector3() }, uLeaves: { value: null }, uTint: { value: new THREE.Color(1.5, 1.5, 1.5) } };
  let stand = null, twigs = null;

  const defines = { FULL: FULL.toFixed(1), FEWEST: FEWEST.toFixed(2) };
  const material = new THREE.ShaderMaterial({
    vertexShader: LEAF_VERTEX, fragmentShader: LEAF_FRAGMENT, defines, lights: true, fog: true, side: THREE.DoubleSide,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.lights, THREE.UniformsLib.fog]),
  });
  material.alphaToCoverage = true;
  Object.assign(material.uniforms, wind, U);
  const shadow = new THREE.ShaderMaterial({ vertexShader: LEAF_VERTEX, fragmentShader: LEAF_FRAGMENT, defines: { ...defines, DEPTH: 1 }, side: THREE.DoubleSide, uniforms: { ...wind, ...U } });

  // Bark keeps three.js's own shading; it only learns to sway
  function bark(m) {
    m.vertexColors = false;
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, wind);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\nattribute vec4 color;\nattribute vec4 _phase;\nattribute float tall;\nvarying vec3 vOwn;\n${SWAY}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vOwn = color.rgb * color.rgb;
          mat3 grown = mat3(instanceMatrix);
          vec3 at = (instanceMatrix * vec4(position, 1.0)).xyz;
          transformed += transpose(grown) * swayAt(at, instanceMatrix[3].xz, tall, color.a, _phase.x) / dot(grown[0], grown[0]);`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vOwn;")
        .replace("#include <map_fragment>", "#include <map_fragment>\ndiffuseColor.rgb *= vOwn * 1.5;");
    };
    return m;
  }

  function build(gltf) {
    const node = (name) => gltf.scene.getObjectByName(name), totals = {};
    twigs = {};
    stand = trees.map(([x, z, height, turn, kind]) => {
      const wood = node(kind), places = node(`places_${kind}`), { position, _turn, _look } = places.geometry.attributes, scale = height / wood.userData.height;
      const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), turn), p = new THREE.Vector3(), q = new THREE.Quaternion(), middle = wood.userData.middle * scale, sets = {};
      for (const [type, [first, count]] of Object.entries(places.userData.runs)) {
        const s = (sets[type] = { count, spot: new Float32Array(count * 4), turn: new Float32Array(count * 4), tree: new Float32Array(count * 4), look: new Uint8Array(count * 4) });
        totals[type] = (totals[type] || 0) + count;
        for (let i = 0; i < count; i++) {
          const k = first + i;
          p.fromBufferAttribute(position, k).multiplyScalar(UNIT * scale).applyQuaternion(yaw);
          q.fromBufferAttribute(_turn, k).normalize().premultiply(yaw);
          s.spot.set([p.x + x, p.y, p.z + z, _look.getW(k) * 2 * scale], i * 4);
          s.turn.set([q.x, q.y, q.z, q.w], i * 4);
          s.tree.set([x, z, height, middle], i * 4);
          s.look.set([_look.getX(k) * 255, _look.getY(k) * 255, _look.getZ(k) * 255, ((k * 97) % 256)], i * 4);
        }
      }
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), yaw, new THREE.Vector3().setScalar(UNIT * scale));
      return { kind, sets, matrix, height, centre: new THREE.Vector3(x, middle, z), sphere: new THREE.Sphere(new THREE.Vector3(x, height * 0.55, z), height * 0.62) };
    });
    for (const [type, total] of Object.entries(totals)) {
      const levels = node(`twig_${type}`).children.map((m) => m.geometry);
      if (!U.uLeaves.value) {
        U.uLeaves.value = node(`twig_${type}`).children[0].material.map;
        U.uLeaves.value.anisotropy = 4;
      }
      twigs[type] = { levels, total };
    }
    for (const kind of new Set(trees.map((t) => t[4]))) {
      node(kind).children.forEach((m, level) => {
        const wood = new THREE.InstancedMesh(m.geometry, bark(m.material), trees.length);
        m.geometry.setAttribute("tall", new THREE.InstancedBufferAttribute(new Float32Array(trees.length), 1));
        wood.castShadow = wood.receiveShadow = true;
        wood.frustumCulled = false;
        group.add(wood);
        batches.set(`wood ${kind}|${level}`, { mesh: wood, count: 0 });
      });
    }
  }

  // One batch of twigs per kind and level of detail; level 3 is only seen by the sun, for the shadows
  function batch(type, level) {
    const id = `${type}|${level}`;
    if (batches.has(id)) return batches.get(id);
    const { levels, total } = twigs[type], source = levels[Math.min(level, 2)], geo = new THREE.InstancedBufferGeometry(), data = {};
    for (const [name, attr] of Object.entries(source.attributes)) geo.setAttribute(name, attr);
    geo.setIndex(source.index);
    for (const name of PER_TWIG) {
      data[name] = new (name === "look" ? Uint8Array : Float32Array)(total * 4);
      geo.setAttribute(name, new THREE.InstancedBufferAttribute(data[name], 4, name === "look").setUsage(THREE.DynamicDrawUsage));
    }
    const mesh = new THREE.Mesh(geo, material), b = { geo, mesh, data, steps: source.userData.steps, count: 0, keep: 0 };
    mesh.frustumCulled = false;
    if (level === 3) {
      mesh.castShadow = true;
      mesh.customDepthMaterial = shadow;
      mesh.onBeforeShadow = () => { geo.instanceCount = b.count; };
      mesh.onBeforeRender = () => { geo.instanceCount = 0; };
    }
    group.add(mesh);
    batches.set(id, b);
    return b;
  }

  // Refilled with the trees in sight whenever the view has moved a little (as for the grass)
  const SLACK = 0.35, TURN = 0.015, frustum = new THREE.Frustum(), view = new THREE.Matrix4(), around = new THREE.Sphere();
  const seen = { position: new THREE.Vector3(Infinity), turn: new THREE.Quaternion(), lens: new THREE.Matrix4() };
  function plan(camera) {
    if (camera.position.distanceTo(seen.position) < SLACK && camera.quaternion.angleTo(seen.turn) < TURN && camera.projectionMatrix.equals(seen.lens)) return;
    seen.position.copy(camera.position);
    seen.turn.copy(camera.quaternion);
    seen.lens.copy(camera.projectionMatrix);
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const b of batches.values()) { b.count = 0; b.keep = 0; }
    for (const { kind, sets, matrix, height, centre, sphere } of stand) {
      const reach = camera.position.distanceTo(sphere.center), d = Math.max(0, camera.position.distanceTo(centre) - SLACK), margin = SLACK + reach * TURN;
      const visible = frustum.intersectsSphere(around.set(sphere.center, sphere.radius + margin));
      if (!visible && !frustum.intersectsSphere(around.set(sphere.center, sphere.radius * 2.4 + margin))) continue; // not even its shadow is in sight
      const wood = batches.get(`wood ${kind}|${d < MID ? 0 : 1}`);
      wood.mesh.geometry.attributes.tall.setX(wood.count, height);
      wood.mesh.setMatrixAt(wood.count++, matrix);
      for (const [type, s] of Object.entries(sets)) {
        for (const level of visible ? [d < NEAR ? 0 : d < MID ? 1 : 2, 3] : [3]) {
          const b = batch(type, level);
          for (const name of PER_TWIG) b.data[name].set(s[name], b.count * 4);
          b.count += s.count;
          b.keep = Math.max(b.keep, level === 3 ? 0.45 : clamp(FULL / Math.max(d, 0.1), FEWEST, 1));
        }
      }
    }
    for (const b of batches.values()) {
      b.mesh.visible = b.count > 0;
      if (b.mesh.isInstancedMesh) { b.mesh.count = b.count; b.mesh.instanceMatrix.needsUpdate = b.mesh.geometry.attributes.tall.needsUpdate = true; continue; }
      if (!b.count) continue;
      b.geo.instanceCount = b.count;
      b.geo.setDrawRange(0, b.steps[Math.min(16, Math.ceil(Math.min(1, b.keep * 1.12) * 16))]);
      for (const name of PER_TWIG) {
        const attr = b.geo.attributes[name];
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, b.count * 4);
        attr.needsUpdate = true;
      }
    }
  }

  // The island works without the trees, should they fail to load
  new GLTFLoader(manager).loadAsync(MODEL_URL).then(build).catch((err) => console.error("The trees could not be loaded.", err));

  function update(camera, avatar) {
    if (!stand) return;
    U.uWatch.value.set(avatar.x, 1.15, avatar.z);
    plan(camera);
  }
  return { group, update };
}
