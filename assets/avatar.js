// The avatar: Nuzul's own 3D model (assets/models/nuzul.glb), a light web version of the Blender
// original with baked textures. The joints are moved in code: a walk that blends into a jog, an idle
// (breathing, looking around) and a wave. The model faces +z, stands on y = 0 and is about 1.98 units tall.
// Every joint's axes line up with the figure at rest, so rotation.x always means "swing forwards/backwards".
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const MODEL_URL = new URL("./models/nuzul.glb", import.meta.url).href;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const seeded = (seed) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

// The textures hold the true colours; these lift them to suit the island's film-like tone curve
const TINT = { skin: [1.7, 1.78, 1.92], shirt: [1.42, 1.8, 1.8], trousers: [1.42, 1.4, 1.38], shoes: [1.05, 1.05, 1.05] };

// The island's light is strongly coloured (blue sky, green grass, teal rim) and comes from behind in the greeting.
// So the avatar takes little of its colour (HUE) and gets part of its light evenly from the camera's side (EVEN),
// like a portrait. That part follows the hemisphere light, so it dims at night (but never to nothing).
const PORTRAIT = `{
  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
  vec3 own = max(diffuseColor.rgb, vec3(0.001)), light = totalDiffuse / own;
  float around = dot(hemisphereLights[0].skyColor + hemisphereLights[0].groundColor, LUMA);
  float even = (0.1 + 0.465 * around) * (0.55 + 0.45 * saturate(dot(normal, normalize(vViewPosition))));
  light = mix(mix(vec3(dot(light, LUMA)), light, HUE), vec3(even), EVEN);
  outgoingLight = own * light + mix(vec3(dot(totalSpecular, LUMA)), totalSpecular, HUE);
}
#include <opaque_fragment>`;
const portrait = (shader) => { shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", PORTRAIT); };

const REST = new THREE.Quaternion();
const FINGERS = ["thumb", "index", "middle", "ring", "pinky"];

// Leg angles for a point p (0..1) in the gait cycle; g blends walk (0) to jog (1).
// t = thigh, k = knee, f = absolute foot pitch (positive = toes down). Negative thigh = forward.
function legPose(p, g) {
  const A = lerp(0.4, 0.58, g), stance = lerp(0.6, 0.42, g);
  if (p < stance) {
    const u = p / stance;
    return {
      t: -A * Math.cos(Math.PI * u),
      k: lerp(0.05, 0.42, g) * Math.sin(Math.PI * u),
      f: u < 0.15 ? lerp(-0.2, 0, u / 0.15) : smooth(0.62, 1, u) * 0.55,
    };
  }
  const u = (p - stance) / (1 - stance);
  return {
    t: A * Math.cos(Math.PI * u),
    k: lerp(1.05, 1.7, g) * Math.sin(Math.PI * Math.pow(u, 0.7)),
    f: lerp(0.55, -0.2, smooth(0, 1, u)),
  };
}

export function createAvatar({ reduceMotion = false, manager } = {}) {
  const root = new THREE.Group(); // feet on the ground at y = 0, facing +z
  let rig = null;

  // Resolves once the model is in place, or has failed to load (the island works without it)
  const ready = new GLTFLoader(manager).loadAsync(MODEL_URL)
    .then((gltf) => { rig = buildRig(gltf); root.add(gltf.scene); update(0, 0, 0, 0); })
    .catch((err) => console.error("The avatar could not be loaded.", err));

  function buildRig(gltf) {
    const j = {};
    let data = null;
    gltf.scene.traverse((o) => {
      if (o.isBone) j[o.name] = o;
      if (o.userData.poses) data = o.userData;
      if (o.isMesh) {
        const { name } = o.material, lens = name === "lens", hair = name === "hair", tint = TINT[name];
        if (tint) o.material.color.setRGB(...tint);
        if (tint || hair) {
          Object.assign(o.material.defines, hair ? { HUE: "0.0", EVEN: "0.0" } : { HUE: "0.2", EVEN: "0.6" }); // black hair takes no colour at all
          o.material.onBeforeCompile = portrait;
        }
        o.frustumCulled = false; // the bounds don't follow the pose
        o.castShadow = !lens;
        if (lens) { o.material.depthWrite = false; o.renderOrder = 1; }
        for (const map of [o.material.map, o.material.normalMap]) if (map) map.anisotropy = 4;
      }
    });
    const poses = {};
    for (const [name, joints] of Object.entries(data.poses)) {
      poses[name] = Object.entries(joints).map(([b, q]) => [j[b.replace(".", "_")], new THREE.Quaternion().fromArray(q)]).filter(([b]) => b);
    }
    // Which way the raised forearm swings when waving: sideways, seen from the front
    const waveOf = (name) => poses.wave.find(([b]) => b === j[name])[1];
    const waveAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(waveOf("clavicle_R").clone().multiply(waveOf("upper_arm_R")).invert());

    const sides = [["L", 1], ["R", -1]].map(([s, side]) => {
      const n = (b) => j[`${b}_${s}`], sole = data.sole[s].map((p) => new THREE.Vector3().fromArray(p));
      const foot = n("foot"), toe = n("toe"), at = new THREE.Vector3(), toeAt = new THREE.Vector3();
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.worldToLocal(foot.getWorldPosition(at));
      gltf.scene.worldToLocal(toe.getWorldPosition(toeAt));
      return {
        side, thigh: n("thigh"), shin: n("shin"), foot, toe, clavicle: n("clavicle"), arm: n("upper_arm"), forearm: n("forearm"), hand: n("hand"),
        halves: [["hip_h", "thigh"], ["knee_h", "shin"], ["shoulder_h", "upper_arm"], ["elbow_h", "forearm"]].map(([h, b]) => [n(h), n(b)]),
        heel: sole[0].sub(at), ball: sole[1].sub(at), tip: sole[2].sub(toeAt), swing: 0,
      };
    });
    const fingers = FINGERS.flatMap((f) => [1, 2, 3].flatMap((i) => [j[`${f}${i}_L`], j[`${f}${i}_R`]]));
    return { j, poses, sides, fingers, waveAxis, hipY: j.pelvis.position.y, tail: { x: 0, vx: 0, z: 0, vz: 0 } };
  }

  // Height of a leg's lowest contact point relative to the hip joint, for the given angles
  function legReach(s, t, k, f, toeBend) {
    const drop = (v, a) => v.y * Math.cos(a) - v.z * Math.sin(a);
    const ankle = drop(s.shin.position, t) + drop(s.foot.position, t + k);
    return ankle + Math.min(drop(s.heel, f), drop(s.ball, f), drop(s.toe.position, f) + drop(s.tip, f + toeBend));
  }

  /* ---------- Animation ---------- */
  const rnd = seeded(23), q = new THREE.Quaternion(), wag = new THREE.Quaternion();
  let phase = 0, look = 0, lookTarget = 0, lookIn = 2, bob = null;

  // speed: ground speed in world units per second. wave: 0..1 weight of the right-hand wave.
  function update(dt, t, speed, wave = 0) {
    if (!rig) return;
    const { j, poses, sides, tail } = rig;
    const g = smooth(1.4, 3.8, speed); // walk → jog
    const w = smooth(0.05, 0.7, speed); // idle → moving
    const stride = lerp(1.4, 2.55, g); // world units per full gait cycle (two steps)
    if (speed > 0.01) phase = (phase + (speed * dt) / stride) % 1;
    const cyc = Math.PI * 2 * phase, calm = reduceMotion ? 0 : 1 - w;
    const breath = Math.sin(t * 1.7) * calm;

    // Legs: pose each leg, then sit the hips so the lower shoe touches the ground
    let reach = Infinity;
    sides.forEach((s, i) => {
      const p = legPose((phase + i * 0.5) % 1, g);
      const th = p.t * w, k = p.k * w, f = p.f * w, toeBend = -Math.max(0, f) * 0.75;
      s.swing = th;
      s.thigh.rotation.set(th, 0, 0);
      s.shin.rotation.set(k, 0, 0);
      s.foot.rotation.set(f - th - k, 0, 0);
      s.toe.rotation.set(toeBend, 0, 0);
      reach = Math.min(reach, s.thigh.position.y + legReach(s, th, k, f, toeBend));
    });
    const sit = -reach;
    bob = bob === null || dt === 0 ? sit : lerp(sit, lerp(bob, sit, 1 - Math.exp(-dt * 55)), g); // soften the landing when jogging
    j.pelvis.position.y = bob;
    j.pelvis.position.x = w * (1 - g) * 0.014 * Math.sin(cyc) + calm * 0.006 * Math.sin(t * 0.6);
    j.pelvis.rotation.set(0, -w * lerp(0.09, 0.13, g) * Math.cos(cyc), w * 0.035 * Math.sin(cyc));

    // Torso leans into a jog and counter-rotates against the hips, spread along the spine
    const lean = lerp(0, lerp(0.03, 0.15, g), w) + breath * 0.004;
    const twist = w * lerp(0.17, 0.26, g) * Math.cos(cyc), level = -w * 0.035 * Math.sin(cyc);
    for (const b of [j.spine1, j.spine2, j.spine3, j.chest]) b.rotation.set(lean / 4, twist / 4, level / 4);

    // Arms swing opposite the legs; elbows bend more when jogging
    sides.forEach((s) => {
      const x = -s.swing * lerp(0.62, 0.95, g);
      s.clavicle.rotation.set(0, 0, s.side * breath * 0.008);
      s.arm.rotation.set(x + 0.06 * g * w, -s.side * 0.35 * g * w, s.side * lerp(0, 0.07, g * w));
      s.forearm.rotation.set(-w * (lerp(0.1, 1.12, g) + 0.35 * Math.max(0, -x)), 0, 0);
      s.hand.rotation.set(0, 0, 0);
    });
    for (const b of rig.fingers) b.quaternion.copy(REST);
    for (const [b, to] of poses.relaxed) b.quaternion.slerp(to, 0.8);
    if (g * w > 0.001) for (const [b, to] of poses.jogHands) b.quaternion.slerp(to, g * w);

    // Wave with the right hand
    const right = sides[1];
    for (const b of [j.twist1_R, j.twist2_R, j.twist3_R]) b.quaternion.copy(REST);
    if (wave > 0.001) {
      for (const [b, to] of poses.wave) b.quaternion.slerp(to, wave);
      const swing = Math.sin(t * 8.5);
      right.forearm.quaternion.premultiply(wag.setFromAxisAngle(rig.waveAxis, swing * 0.26 * wave));
      right.hand.quaternion.premultiply(q.setFromAxisAngle(rig.waveAxis, Math.sin(t * 8.5 - 0.6) * 0.16 * wave));
    }
    // Helper joints turn half as far, which keeps shoulders, elbows, hips and knees round
    for (const s of sides) for (const [half, b] of s.halves) half.quaternion.copy(REST).slerp(b.quaternion, 0.5);

    // Head: steadies against the torso and looks around when idle
    lookIn -= dt;
    if (lookIn <= 0) {
      lookTarget = (rnd() - 0.5) * 0.8;
      lookIn = 2.5 + rnd() * 3;
    }
    const before = look;
    look += (lookTarget * calm * (1 - wave) - look) * (1 - Math.exp(-dt * 2.5));
    const turn = (look - twist - j.pelvis.rotation.y) / 3, nod = (-lean * 0.85 + 0.02 * calm * Math.sin(t * 0.8)) / 3;
    j.neck1.rotation.set(nod, turn * 0.7, 0);
    j.neck2.rotation.set(nod, turn * 0.9, 0);
    j.head.rotation.set(nod, turn * 1.4, -0.07 * wave);

    // The ponytail is a small pendulum: it streams back at speed, bounces with each step and lags behind turns
    const step = Math.min(dt, 0.033), pull = (to, v, pos) => v + ((to - pos) * 90 - v * 9) * step;
    tail.vx = pull(w * lerp(0.08, 0.34, g) * (1 + 0.5 * Math.sin(cyc * 2)), tail.vx, tail.x);
    tail.x += tail.vx * step;
    tail.vz = pull(w * 0.14 * Math.sin(cyc) - (dt > 0 ? clamp((look - before) / dt, -1, 1) * 0.2 : 0), tail.vz, tail.z);
    tail.z += tail.vz * step;
    if (!reduceMotion) j.ponytail.rotation.set(Math.max(-0.05, tail.x), 0, tail.z);
  }

  return { group: root, update, ready };
}
