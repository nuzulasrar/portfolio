// A lifelike avatar of Nuzul, modelled entirely in code (no model files):
// human proportions, a sculpted head with glasses, moustache and goatee, curly
// tied-back hair, a black tee, denim jeans and sneakers. A joint rig drives a
// procedural walk, jog, idle (breathing, blinking, looking around) and a wave.
// Units are metres (about 1.8 m tall); the whole figure is scaled by AVATAR_SCALE.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeVertices, mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export const AVATAR_SCALE = 1.1;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const seeded = (seed) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

// Body measurements, metres
const HIP_Y = 0.95, THIGH = 0.44, SHIN = 0.43, ANKLE_Y = 0.08, UPPER_ARM = 0.29, FOREARM = 0.26;
const LID_OPEN = -0.28, LID_SHUT = 0.38;

// Surface of revolution from [radius, y] pairs listed bottom to top (so normals face outward)
const lathe = (pts, seg = 32) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);

// Maps a unit direction to a point on a head-shaped surface
function headShape(nx, ny, nz, out) {
  let x = nx * 0.077, y = ny * 0.112, z = nz * 0.094;
  if (ny < 0) { // jaw narrows toward the chin and the back of the neck
    const s = smooth(0, 1, -ny);
    x *= 1 - 0.22 * s * s;
    z *= nz > 0 ? 1 - 0.1 * s : 1 - 0.42 * s;
  }
  if (nz > 0) z -= 0.009 * smooth(0.5, 1, nz) * (1 - 0.6 * smooth(0.1, 0.5, ny)); // flatter face
  if (nz < 0 && ny > -0.3) z *= 1 + 0.07 * smooth(0, 0.8, -nz) * smooth(-0.3, 0.2, ny); // back of the skull
  z += 0.004 * Math.exp(-(((ny - 0.3) / 0.08) ** 2)) * smooth(0.6, 0.9, nz); // brow ridge
  const cheek = nz > 0 ? Math.exp(-(((ny + 0.12) / 0.15) ** 2) - (((Math.abs(nx) - 0.55) / 0.15) ** 2)) : 0;
  x += 0.003 * cheek * Math.sign(nx);
  z += 0.003 * cheek;
  z += 0.006 * smooth(0.7, 0.92, -ny) * smooth(0.3, 0.8, nz); // chin
  return out.set(x, y, z);
}

// Where the hairline sits, as a height on the unit sphere, for a given direction
function hairline(dx, dz) {
  const c = dz / (Math.hypot(dx, dz) || 1); // 1 = front, -1 = back
  return c >= 0 ? lerp(0.22, 0.47, c) : lerp(0.22, -0.48, -c);
}

function headGeometry() {
  let g = new THREE.SphereGeometry(1, 96, 72);
  g.deleteAttribute("uv");
  g.deleteAttribute("normal");
  g = mergeVertices(g);
  const p = g.attributes.position, d = new THREE.Vector3(), o = new THREE.Vector3();
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    d.fromBufferAttribute(p, i).normalize();
    headShape(d.x, d.y, d.z, o);
    p.setXYZ(i, o.x, o.y, o.z);
    // Vertex colours: stubble shadow along the jaw and chin, warmer cheeks
    const beard = smooth(0.22, 0.5, -d.y) * smooth(0.05, 0.4, d.z);
    const cheek = d.z > 0 ? Math.exp(-(((d.y + 0.1) / 0.12) ** 2) - (((Math.abs(d.x) - 0.5) / 0.14) ** 2)) : 0;
    const k = 1 - 0.2 * beard;
    col[i * 3] = k * (1 + 0.05 * cheek);
    col[i * 3 + 1] = k * (1 - 0.02 * cheek);
    col[i * 3 + 2] = k * (1 - 0.03 * cheek);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

// Curly hair shell: follows the skull, thicker on top, collapses inside the head below the hairline
function hairGeometry() {
  let g = new THREE.IcosahedronGeometry(1, 5);
  g.deleteAttribute("uv");
  g.deleteAttribute("normal");
  g = mergeVertices(g);
  const p = g.attributes.position, d = new THREE.Vector3(), o = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    d.fromBufferAttribute(p, i).normalize();
    headShape(d.x, d.y, d.z, o);
    const line = hairline(d.x, d.z);
    const m = smooth(line - 0.07, line + 0.05, d.y);
    const curls = Math.sin(31 * d.x + 4 * Math.sin(17 * d.y)) * Math.sin(29 * d.y + 4 * Math.sin(19 * d.z)) * Math.sin(33 * d.z + 4 * Math.sin(23 * d.x));
    const fine = Math.sin(67 * d.x + 2.1) * Math.sin(71 * d.y + 0.7) * Math.sin(63 * d.z + 1.3);
    const thick = 0.011 + 0.016 * Math.max(0, d.y) + 0.007 * Math.max(0, -d.z) + 0.006 * curls + 0.0025 * fine;
    const off = m * thick - (1 - m) * 0.004;
    p.setXYZ(i, o.x + d.x * off, o.y + d.y * off, o.z + d.z * off);
  }
  g.computeVertexNormals();
  return g;
}

// A lumpy blob used for loose curls and the bun
function curlGeometry(detail = 2) {
  let g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute("uv");
  g.deleteAttribute("normal");
  g = mergeVertices(g);
  const p = g.attributes.position, d = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    d.fromBufferAttribute(p, i);
    const n = 1 + 0.16 * Math.sin(5 * d.x + 1) * Math.sin(6 * d.y + 2) * Math.sin(5 * d.z) + 0.06 * Math.sin(13 * d.x + 13 * d.y);
    p.setXYZ(i, d.x * n, d.y * n, d.z * n);
  }
  g.computeVertexNormals();
  return g;
}

function denimTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d"), rnd = seeded(11);
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 128, 128);
  for (let i = -128; i < 128; i += 3) {
    g.strokeStyle = `rgba(20, 30, 60, ${0.05 + rnd() * 0.07})`;
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i + 128, 128);
    g.stroke();
  }
  for (let i = 0; i < 700; i++) {
    g.fillStyle = `rgba(255, 255, 255, ${rnd() * 0.3})`;
    g.fillRect(rnd() * 128, rnd() * 128, 1, 1);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 6);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function roundedRect(w, h, r) {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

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

// How far below the hip the lowest point of the shoe is, for given leg angles
function legDrop(t, k, f) {
  const toe = 0.08 * Math.cos(f) + 0.195 * Math.sin(f), heel = 0.08 * Math.cos(f) - 0.055 * Math.sin(f);
  return THIGH * Math.cos(t) + SHIN * Math.cos(t + k) + Math.max(toe, heel);
}

export function createAvatar({ reduceMotion = false } = {}) {
  const root = new THREE.Group(); // feet on the ground at y = 0, facing +z
  const body = new THREE.Group();
  body.scale.setScalar(AVATAR_SCALE);
  root.add(body);

  /* ---------- Materials ---------- */
  const skin = new THREE.MeshPhysicalMaterial({ color: 0xc48862, roughness: 0.5, sheen: 0.5, sheenRoughness: 0.45, sheenColor: new THREE.Color(0xffa38c) });
  const faceSkin = skin.clone();
  faceSkin.vertexColors = true;
  const lipMat = new THREE.MeshStandardMaterial({ color: 0x9a5848, roughness: 0.42 });
  const hairMat = new THREE.MeshPhysicalMaterial({ color: 0x15100d, roughness: 0.55, sheen: 1, sheenRoughness: 0.3, sheenColor: new THREE.Color(0x5c4334) });
  const shirt = new THREE.MeshPhysicalMaterial({ color: 0x151518, roughness: 0.92, sheen: 0.7, sheenRoughness: 0.75, sheenColor: new THREE.Color(0x454b58) });
  const sleeveMat = shirt.clone();
  sleeveMat.side = THREE.DoubleSide;
  const denim = new THREE.MeshStandardMaterial({ color: 0x3a4d72, roughness: 0.88, map: denimTexture() });
  const shoeUpper = new THREE.MeshStandardMaterial({ color: 0xe8eaee, roughness: 0.6 });
  const shoeAccent = new THREE.MeshStandardMaterial({ color: 0x8b93a3, roughness: 0.6 });
  const soleMat = new THREE.MeshStandardMaterial({ color: 0xf7f7f5, roughness: 0.75 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x0b0b0d, roughness: 0.28, metalness: 0.2 });
  const lensMat = new THREE.MeshPhysicalMaterial({ color: 0xdfe8ff, roughness: 0.04, transparent: true, opacity: 0.14, clearcoat: 1, depthWrite: false });
  const eyeWhite = new THREE.MeshStandardMaterial({ color: 0xefeae2, roughness: 0.22 });
  const irisMat = new THREE.MeshStandardMaterial({ color: 0x3a2416, roughness: 0.3 });
  const pupilMat = new THREE.MeshBasicMaterial({ color: 0x050505 });
  const tieMat = new THREE.MeshStandardMaterial({ color: 0x2a2a30, roughness: 0.6 });

  const add = (parent, geo, mat, x = 0, y = 0, z = 0, cast = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    parent.add(m);
    return m;
  };
  const joint = (parent, x = 0, y = 0, z = 0) => {
    const j = new THREE.Group();
    j.position.set(x, y, z);
    parent.add(j);
    return j;
  };
  const Z = new THREE.Vector3(0, 0, 1);

  /* ---------- Hips and legs (jeans, sneakers) ---------- */
  const pelvis = joint(body, 0, HIP_Y, 0);
  const hips = add(pelvis, lathe([[0, -0.15], [0.085, -0.14], [0.145, -0.1], [0.161, -0.04], [0.162, 0], [0.156, 0.06]], 40), denim);
  hips.scale.z = 0.62; // stays inside the shirt hem, which is deeper

  const legs = [1, -1].map((side) => { // side +1 = left (+x)
    const hip = joint(pelvis, 0.088 * side, 0, 0);
    add(hip, lathe([[0, -0.475], [0.045, -0.465], [0.055, -0.44], [0.062, -0.4], [0.075, -0.26], [0.083, -0.12], [0.085, -0.03], [0.07, 0.02], [0, 0.04]], 28), denim);
    const knee = joint(hip, 0, -THIGH, 0);
    add(knee, lathe([[0, -0.44], [0.047, -0.43], [0.048, -0.38], [0.052, -0.25], [0.056, -0.1], [0.057, 0], [0.05, 0.025], [0, 0.035]], 28), denim);
    const ankle = joint(knee, 0, -SHIN, 0);
    add(ankle, new RoundedBoxGeometry(0.1, 0.026, 0.275, 3, 0.012), soleMat, 0, -ANKLE_Y + 0.013, 0.075);
    add(ankle, new RoundedBoxGeometry(0.09, 0.075, 0.25, 4, 0.034), shoeUpper, 0, -ANKLE_Y + 0.06, 0.07);
    add(ankle, new RoundedBoxGeometry(0.093, 0.022, 0.11, 2, 0.008), shoeAccent, 0, -ANKLE_Y + 0.042, -0.005, false);
    return { hip, knee, ankle, side };
  });

  /* ---------- Torso (black tee) ---------- */
  const spine = joint(pelvis, 0, 0.02, 0);
  const torso = add(spine, lathe([[0.168, -0.04], [0.17, 0], [0.162, 0.08], [0.152, 0.18], [0.156, 0.26], [0.166, 0.35], [0.17, 0.41], [0.164, 0.46], [0.146, 0.51], [0.11, 0.545], [0.07, 0.56], [0.06, 0.565]], 48), shirt);
  torso.scale.z = 0.68;
  const collar = add(spine, new THREE.TorusGeometry(0.064, 0.007, 8, 32), shirt, 0, 0.562, 0.004, false);
  collar.rotation.x = Math.PI / 2;
  collar.scale.set(1, 0.74, 1);

  /* ---------- Arms and hands ---------- */
  function buildHand(wrist, side) {
    const h = joint(wrist, 0, -0.004, 0);
    add(h, new RoundedBoxGeometry(0.028, 0.09, 0.078, 3, 0.012), skin, 0, -0.048, 0.003);
    for (const [fz, len] of [[0.026, 0.052], [0.009, 0.058], [-0.009, 0.055], [-0.026, 0.045]]) { // index to little finger
      const f = joint(h, 0, -0.09, fz);
      f.rotation.set(-0.05, 0, -0.32 * side); // curl toward the palm, which faces the body
      add(f, new THREE.CapsuleGeometry(0.0082, len - 0.0164, 3, 8), skin, 0, -len / 2, 0, false);
    }
    const thumb = joint(h, -0.006 * side, -0.03, 0.038);
    thumb.rotation.set(-0.55, 0, -0.45 * side);
    add(thumb, new THREE.CapsuleGeometry(0.0095, 0.03, 3, 8), skin, 0, -0.024, 0, false);
  }
  const arms = [1, -1].map((side) => {
    const shoulder = joint(spine, 0.182 * side, 0.465, -0.005);
    add(shoulder, lathe([[0.049, -0.13], [0.054, -0.125], [0.056, -0.09], [0.057, -0.02], [0.053, 0.025], [0.036, 0.05], [0, 0.056]], 24), sleeveMat);
    add(shoulder, lathe([[0, -0.305], [0.03, -0.3], [0.036, -0.28], [0.04, -0.22], [0.045, -0.12], [0.046, -0.03], [0.04, 0.012], [0, 0.02]], 20), skin);
    const elbow = joint(shoulder, 0, -UPPER_ARM, 0);
    add(elbow, lathe([[0, -0.27], [0.026, -0.26], [0.028, -0.24], [0.036, -0.15], [0.04, -0.04], [0.036, 0.01], [0, 0.02]], 20), skin);
    const wrist = joint(elbow, 0, -FOREARM, 0);
    buildHand(wrist, side);
    return { shoulder, elbow, wrist, side };
  });

  /* ---------- Neck and head ---------- */
  const neck = joint(spine, 0, 0.545, 0.005);
  add(neck, lathe([[0.063, -0.03], [0.059, 0.03], [0.055, 0.09], [0.056, 0.12]], 24), skin);
  const head = joint(neck, 0, 0.1, 0.008);
  const face = joint(head, 0, 0.088, 0.014); // centre of the skull

  // The head mesh stays detached until the features are placed, so raycasts use its own space
  const headMesh = new THREE.Mesh(headGeometry(), faceSkin);
  headMesh.castShadow = true;
  headMesh.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(), from = new THREE.Vector3(), back = new THREE.Vector3(0, 0, -1);
  const faceZ = (x, y) => {
    from.set(x, y, 0.3);
    ray.set(from, back);
    const hit = ray.intersectObject(headMesh, false)[0];
    return hit ? hit.point.z : 0.06;
  };

  // Eyes with upper and lower lids
  const lids = [];
  for (const s of [1, -1]) {
    const ex = 0.031 * s, ey = 0.012;
    const eye = joint(face, ex, ey, faceZ(ex, ey) - 0.0088);
    add(eye, new THREE.SphereGeometry(0.0115, 20, 16), eyeWhite, 0, 0, 0, false);
    add(eye, new THREE.CircleGeometry(0.0056, 24), irisMat, 0, 0, 0.0113, false);
    add(eye, new THREE.CircleGeometry(0.0026, 16), pupilMat, 0, 0, 0.0115, false);
    const lid = add(eye, new THREE.SphereGeometry(0.0124, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.45), skin, 0, 0, 0, false);
    lid.rotation.x = LID_OPEN;
    lids.push(lid);
    const lower = add(eye, new THREE.SphereGeometry(0.0122, 20, 6, 0, Math.PI * 2, Math.PI * 0.72, Math.PI * 0.28), skin, 0, 0, 0, false);
    lower.rotation.x = -0.15;
  }

  // Eyebrows follow the brow ridge
  for (const s of [1, -1]) {
    const pts = [[0.012, 0.03], [0.03, 0.036], [0.05, 0.031]].map(([x, y]) => new THREE.Vector3(x * s, y, faceZ(x * s, y) + 0.0015));
    const brow = add(face, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, 0.0032, 6), hairMat, 0, 0, 0, false);
    brow.scale.y = 1.3;
  }

  // Nose: bridge, tip and nostril wings
  const tipY = -0.026, tipZ = faceZ(0, tipY) + 0.021, bridgeZ = faceZ(0, 0.018);
  add(face, new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.02, bridgeZ - 0.001),
    new THREE.Vector3(0, -0.004, (bridgeZ + tipZ) / 2 + 0.002),
    new THREE.Vector3(0, tipY + 0.006, tipZ - 0.004),
  ]), 10, 0.0068, 10), skin, 0, 0, 0, false);
  add(face, new THREE.SphereGeometry(0.0105, 16, 12), skin, 0, tipY, tipZ - 0.006, false);
  for (const s of [1, -1]) add(face, new THREE.SphereGeometry(0.0078, 12, 10), skin, 0.0115 * s, tipY - 0.003, faceZ(0.0115 * s, tipY - 0.003) + 0.006, false);

  // Lips, moustache and goatee
  const upperLip = add(face, new THREE.CapsuleGeometry(0.0042, 0.026, 4, 10), lipMat, 0, -0.0495, faceZ(0, -0.0495) - 0.0005, false);
  upperLip.rotation.z = Math.PI / 2;
  const lowerLip = add(face, new THREE.CapsuleGeometry(0.005, 0.022, 4, 10), lipMat, 0, -0.0565, faceZ(0, -0.0565) - 0.001, false);
  lowerLip.rotation.z = Math.PI / 2;
  const tash = [-0.026, -0.014, 0, 0.014, 0.026].map((x) => {
    const y = -0.043 - Math.abs(x) * 0.28;
    return new THREE.Vector3(x, y, faceZ(x, y) + 0.004);
  });
  add(face, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(tash), 16, 0.0036, 6), hairMat, 0, 0, 0, false);
  const goatee = add(face, new THREE.SphereGeometry(1, 16, 12), hairMat, 0, -0.088, faceZ(0, -0.088) - 0.004, false);
  goatee.scale.set(0.017, 0.021, 0.012);
  const soulPatch = add(face, new THREE.SphereGeometry(1, 12, 10), hairMat, 0, -0.068, faceZ(0, -0.068) - 0.001, false);
  soulPatch.scale.set(0.006, 0.012, 0.005);

  // Ears
  for (const s of [1, -1]) {
    const ear = add(face, new THREE.SphereGeometry(1, 16, 12), skin, 0.074 * s, -0.002, -0.006, false);
    ear.scale.set(0.011, 0.03, 0.019);
    ear.rotation.y = 0.35 * s;
  }

  // Glasses: dark rectangular frames, faint lenses, temples back to the ears
  const gz = faceZ(0, 0.013) + 0.0075;
  const rim = roundedRect(0.05, 0.039, 0.012);
  rim.holes.push(roundedRect(0.041, 0.03, 0.009));
  const rimGeo = new THREE.ExtrudeGeometry(rim, { depth: 0.0045, bevelEnabled: false, curveSegments: 6 });
  rimGeo.translate(0, 0, -0.00225);
  const lensGeo = new THREE.ShapeGeometry(roundedRect(0.042, 0.031, 0.009));
  for (const s of [1, -1]) {
    const lens = add(face, rimGeo, frameMat, 0.0315 * s, 0.013, gz, false);
    lens.rotation.y = 0.12 * s;
    add(lens, lensGeo, lensMat, 0, 0, 0, false);
    const a = new THREE.Vector3(0.0565 * s, 0.017, gz - 0.004), b = new THREE.Vector3(0.0735 * s, 0.012, -0.012);
    const len = a.distanceTo(b);
    const temple = add(face, new THREE.BoxGeometry(0.003, 0.004, len), frameMat, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, false);
    temple.quaternion.setFromUnitVectors(Z, b.clone().sub(a).normalize());
  }
  add(face, new THREE.BoxGeometry(0.014, 0.0035, 0.004), frameMat, 0, 0.019, gz + 0.001, false);

  // Hair: curly shell, loose curls on top, and a bun at the back
  add(face, hairGeometry(), hairMat);
  {
    const rnd = seeded(5), d = new THREE.Vector3(), o = new THREE.Vector3(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = new THREE.Vector3();
    const curl = curlGeometry(2), parts = [];
    for (let i = 0; i < 90 && parts.length < 26; i++) {
      const y = lerp(-0.15, 0.95, rnd()), th = rnd() * Math.PI * 2, r = Math.sqrt(1 - y * y);
      d.set(Math.cos(th) * r, y, Math.sin(th) * r);
      if (d.y < hairline(d.x, d.z) + 0.1) continue;
      headShape(d.x, d.y, d.z, o);
      o.addScaledVector(d, 0.018);
      m.compose(o, q.setFromEuler(e.set(rnd() * 3, rnd() * 3, rnd() * 3)), sc.setScalar(lerp(0.011, 0.018, rnd())));
      parts.push(curl.clone().applyMatrix4(m));
    }
    add(face, mergeGeometries(parts), hairMat);
    d.set(0, 0.32, -1).normalize();
    headShape(d.x, d.y, d.z, o);
    const bun = add(face, curlGeometry(3), hairMat, o.x + d.x * 0.045, o.y + d.y * 0.045, o.z + d.z * 0.045);
    bun.scale.set(0.042, 0.038, 0.036);
    const tie = add(face, new THREE.TorusGeometry(0.026, 0.005, 8, 24), tieMat, o.x + d.x * 0.02, o.y + d.y * 0.02, o.z + d.z * 0.02, false);
    tie.quaternion.setFromUnitVectors(Z, d);
  }
  face.add(headMesh);

  /* ---------- Animation ---------- */
  const rnd = seeded(23);
  let phase = 0, blinkIn = 1.2, blinkT = -1, look = 0, lookTarget = 0, lookIn = 2;
  const pose = { t: 0, k: 0, f: 0 };
  const mixPose = (idle, gait, w) => {
    pose.t = lerp(idle.t, gait.t, w);
    pose.k = lerp(idle.k, gait.k, w);
    pose.f = lerp(idle.f, gait.f, w);
    return pose;
  };
  const idleL = { t: -0.02, k: 0.04, f: 0 }, idleR = { t: 0.02, k: 0.04, f: 0 };

  // speed: ground speed in world units per second. wave: 0..1 weight of the right-hand wave.
  function update(dt, t, speed, wave = 0) {
    const g = smooth(1.4, 3.8, speed); // walk → jog
    const w = smooth(0.05, 0.7, speed); // idle → moving
    const stride = lerp(1.35, 2.5, g); // world units per full gait cycle (two steps)
    if (speed > 0.01) phase = (phase + (speed * dt) / stride) % 1;

    // Legs: pose each leg, then sit the hips so the lower shoe touches the ground
    const drops = [];
    legs.forEach((leg, i) => {
      const p = mixPose(i === 0 ? idleL : idleR, legPose((phase + i * 0.5) % 1, g), w);
      leg.hip.rotation.x = p.t;
      leg.knee.rotation.x = p.k;
      leg.ankle.rotation.x = p.f - p.t - p.k;
      leg.thigh = p.t;
      drops.push(legDrop(p.t, p.k, p.f));
    });
    const cyc = Math.PI * 2 * phase;
    const calm = reduceMotion ? 0 : 1 - w;
    const breath = Math.sin(t * 1.7) * 0.01 * calm;
    pelvis.position.y = Math.max(drops[0], drops[1]);
    pelvis.position.x = w * (1 - g) * 0.012 * Math.sin(cyc) + calm * 0.006 * Math.sin(t * 0.6);
    pelvis.rotation.y = -w * 0.09 * Math.cos(cyc);

    // Torso leans into a jog and counter-rotates against the hips
    spine.rotation.x = lerp(0.015, lerp(0.04, 0.14, g), w) + breath * 0.5;
    spine.rotation.y = w * 0.16 * Math.cos(cyc);
    torso.scale.x = 1 + breath * 0.6;

    // Arms swing opposite the legs; elbows bend more when jogging
    arms.forEach((arm, i) => {
      const legThigh = legs[i].thigh;
      arm.shoulder.rotation.x = lerp(0.04, -legThigh * lerp(0.7, 0.9, g), w);
      arm.shoulder.rotation.z = arm.side * lerp(0.07, 0.12, g * w) + arm.side * breath * 0.3;
      arm.elbow.rotation.x = -(lerp(0.12, lerp(0.22, 1.35, g), w) + 0.3 * w * Math.max(0, -arm.shoulder.rotation.x));
      arm.elbow.rotation.z = 0;
      arm.wrist.rotation.y = 0;
    });

    // Wave with the right hand
    if (wave > 0.001) {
      const a = arms[1], wv = Math.sin(t * 9) * 0.38;
      a.shoulder.rotation.x = lerp(a.shoulder.rotation.x, -0.3, wave);
      a.shoulder.rotation.z = lerp(a.shoulder.rotation.z, -1.2, wave);
      a.elbow.rotation.x = lerp(a.elbow.rotation.x, -0.1, wave);
      a.elbow.rotation.z = wave * (-1.5 + wv);
      a.wrist.rotation.y = wave * (Math.PI / 2) * a.side;
    }

    // Head: steadies against the torso and looks around when idle
    lookIn -= dt;
    if (lookIn <= 0) {
      lookTarget = (rnd() - 0.5) * 0.7;
      lookIn = 2.5 + rnd() * 3;
    }
    look += (lookTarget * calm - look) * (1 - Math.exp(-dt * 2.5));
    head.rotation.y = -(spine.rotation.y + pelvis.rotation.y) + look;
    head.rotation.x = -spine.rotation.x * 0.8 + 0.03;

    // Blink every few seconds
    blinkIn -= dt;
    if (blinkIn <= 0 && blinkT < 0) blinkT = 0;
    let lid = LID_OPEN;
    if (blinkT >= 0) {
      blinkT += dt;
      lid = blinkT < 0.06 ? lerp(LID_OPEN, LID_SHUT, blinkT / 0.06) : lerp(LID_SHUT, LID_OPEN, Math.min(1, (blinkT - 0.06) / 0.1));
      if (blinkT >= 0.16) { blinkT = -1; blinkIn = 2 + rnd() * 3.5; }
    }
    for (const l of lids) l.rotation.x = lid;
  }

  return { group: root, update };
}
