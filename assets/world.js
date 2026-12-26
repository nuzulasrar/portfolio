// 3D island portfolio.
// A small avatar walks between landmarks; each landmark opens a panel filled with
// the matching content from the classic page, so the two views never drift apart.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { createAvatar } from "./avatar.js";

const C = {
  accent: 0x5eead4, live: 0xc6f36b, bezel: 0x05070d, frame: 0x18223a, stone: 0x46536b,
  tree: 0x2f7d3a, treeDark: 0x24632e, trunk: 0x6b4a32, rock: 0x7b7f86, gold: 0xf5c451,
};
const ISLAND_R = 22, ZONE_R = 14, CHAR_R = 0.35, PLAZA_R = 4.6, PATH_W = 1.8;
const JOG = 4.0, ACCEL = 8, DECEL = 11; // world units per second (squared)
const ZOOM_MIN = 0.14, ZOOM_MAX = 1.25, ZOOM_INTRO = 0.085;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const coarse = matchMedia("(pointer: coarse)").matches;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth01 = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const HASH_TO_ZONE = {
  "#top": "about", "#work": "work", "#web": "web", "#skills": "skills", "#contact": "contact",
  "#education": "education", "#achievements": "achievements", "#experience": "experience", "#now": "now",
};
// The "Now building" construction site sits on the lawn between About me and Experience
const NOW_AT = { r: 8.6, deg: -112.5 };
const ZONE_HASH = Object.fromEntries(Object.entries(HASH_TO_ZONE).map(([h, z]) => [z, h]));

let world = null;
export function start() { if (!world) world = createWorld(); world.resume(); }
export function stop() { if (world) world.pause(); }
export function openHash(hash) { const key = HASH_TO_ZONE[hash]; if (key && world) world.openZone(key); }
export function currentHash() { return world ? world.currentHash() : ""; }

/* ---------- DOM helpers: panel content is cloned from the classic page ---------- */
function cloneOf(el) {
  if (!el) return null;
  const c = el.cloneNode(true);
  c.removeAttribute("id");
  c.querySelectorAll("[id]").forEach((n) => n.removeAttribute("id"));
  return c;
}
function box(className, ...nodes) {
  const d = document.createElement("div");
  d.className = className;
  d.append(...nodes.filter(Boolean));
  return d;
}
function aboutContent() {
  const grid = box("w-about");
  for (const s of [".t-intro", ".t-portrait", ".s1", ".s2", ".s3", ".t-clients"]) {
    const n = cloneOf(document.querySelector(".bento " + s));
    if (n) grid.append(n);
  }
  return box("wrap", grid);
}

function createWorld() {
  const $ = (id) => document.getElementById(id);
  const canvas = $("world-canvas"), labelsEl = $("w-labels"), promptBtn = $("w-prompt"), tooltip = $("w-tooltip"),
    loadingEl = $("w-loading"), progressEl = $("w-progress"), helpEl = $("w-help"), panel = $("w-panel"),
    panelTitle = $("w-panel-title"), panelBody = $("w-panel-body"), panelClose = $("w-panel-close"),
    lightbox = $("lightbox"), brand = $("w-brand"), worldEl = $("world");
  const hasNow = !!$("now"); // no section on the page, no construction site on the island

  helpEl.innerHTML = coarse
    ? "Tap the ground to walk. Tap a landmark or its name to open it. Pinch to zoom."
    : "Walk with <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or the arrow keys. Click a landmark to open it, or press <kbd>E</kbd> when you're next to one. Scroll to zoom.";

  /* ---------- Renderer, scene, camera, lights ---------- */
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xc9e4fb, 40, 85); // colours are set by the day/night system

  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 220);
  const lookAt = new THREE.Vector3(0, 0, 0);

  const hemi = new THREE.HemisphereLight(0xd6ecff, 0x5d8a45, 1.25);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.3);
  sun.position.set(14, 24, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(coarse ? 1024 : 2048); // lighter on phones and tablets
  Object.assign(sun.shadow.camera, { left: -26, right: 26, top: 26, bottom: -26, near: 1, far: 70 });
  sun.shadow.bias = -0.0005;
  scene.add(sun);
  const rim = new THREE.DirectionalLight(C.accent, 0.7);
  rim.position.set(-14, 8, -16);
  scene.add(rim);
  // Soft warm fill from the camera's side, so faces aren't lost when the sun is behind them
  const fill = new THREE.DirectionalLight(0xffe2cc, 0.6);
  scene.add(fill, fill.target);

  /* ---------- Loading ---------- */
  const manager = new THREE.LoadingManager();
  manager.onProgress = (_url, done, total) => { progressEl.style.width = `${Math.round((done / total) * 100)}%`; };
  const begin = () => { loadingEl.classList.add("done"); beginIntro(); };
  manager.onLoad = begin;
  // On a slow connection, begin after 9 seconds if the avatar is here to say hello, and after 25 regardless
  setTimeout(() => avatar.ready.then(begin), 9000);
  setTimeout(begin, 25000);
  const texLoader = new THREE.TextureLoader(manager);
  const loadTex = (url) => {
    const t = texLoader.load(url);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    return t;
  };

  /* ---------- Building helpers ---------- */
  const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true, ...o });
  const smooth = (color, o = {}) => mat(color, { flatShading: false, roughness: 0.55, ...o });
  const screenMat = (map) => new THREE.MeshBasicMaterial({ map, toneMapped: false });
  function add(parent, geo, material, x = 0, y = 0, z = 0, { cast = true, receive = false } = {}) {
    const m = new THREE.Mesh(geo, material);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = receive;
    parent.add(m);
    return m;
  }

  const pickables = [], roots = new Set(), colliders = [], animators = [];
  function pick(obj, target) {
    target.root = obj;
    obj.userData.baseScale = obj.scale.x;
    roots.add(obj);
    obj.traverse((o) => { if (o.isMesh) { o.userData.target = target; pickables.push(o); } });
  }
  const animate = (fn) => { if (!reduceMotion) animators.push(fn); };

  function logoTexture(src) {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#eef1f7";
    g.fillRect(0, 0, 256, 256);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    manager.itemStart(src);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 200, h = img.naturalHeight || 200, s = Math.min(170 / w, 170 / h);
      g.drawImage(img, 128 - (w * s) / 2, 128 - (h * s) / 2, w * s, h * s);
      t.needsUpdate = true;
      manager.itemEnd(src);
    };
    img.onerror = () => { manager.itemError(src); manager.itemEnd(src); };
    img.src = src;
    return t;
  }

  function aboutTexture() {
    const c = document.createElement("canvas");
    c.width = 1024; c.height = 512;
    const g = c.getContext("2d");
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    const draw = (img) => {
      g.fillStyle = "#121a2e";
      g.fillRect(0, 0, 1024, 512);
      if (img) {
        const s = Math.max(512 / img.naturalWidth, 512 / img.naturalHeight);
        const w = img.naturalWidth * s, h = img.naturalHeight * s;
        g.drawImage(img, (512 - w) / 2, (512 - h) * 0.22, w, h);
      }
      g.fillStyle = "#e8ecf6";
      let size = 76;
      g.font = `600 ${size}px Geist, system-ui, sans-serif`;
      while (size > 40 && g.measureText("Ahmad Nuzul").width > 430) { size -= 2; g.font = `600 ${size}px Geist, system-ui, sans-serif`; }
      g.fillText("Ahmad Nuzul", 560, 160);
      g.fillText("Asrar", 560, 160 + size * 1.08);
      g.fillStyle = "#8b95ad";
      g.font = "400 32px Geist, system-ui, sans-serif";
      g.fillText("React Native developer", 562, 306);
      g.fillText("Kuala Lumpur, Malaysia", 562, 350);
      g.fillStyle = "#5eead4";
      g.beginPath();
      if (g.roundRect) g.roundRect(560, 396, 268, 60, 30); else g.rect(560, 396, 268, 60);
      g.fill();
      g.fillStyle = "#04241f";
      g.font = "500 28px Geist, system-ui, sans-serif";
      g.fillText(coarse ? "Tap to open" : "Click to open", 596, 436);
      t.needsUpdate = true;
    };
    draw(null);
    const src = document.querySelector(".t-portrait img")?.getAttribute("src") || "assets/img/profile.webp";
    manager.itemStart("about-board");
    const img = new Image();
    img.src = src;
    Promise.all([img.decode().catch(() => null), document.fonts ? document.fonts.load("600 76px Geist").catch(() => null) : null])
      .then(() => { draw(img.naturalWidth ? img : null); manager.itemEnd("about-board"); });
    return t;
  }

  /* ---------- Island ground ---------- */
  // Seeded randomness so the island looks the same on every visit
  let seed = 7;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const hash = (a, b, c) => { const s = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453; return s - Math.floor(s); };

  // Ground textures are painted on canvases at load, so there are no image files to fetch
  function canvasTexture(size, draw, repeat = 1) {
    const c = document.createElement("canvas");
    c.width = c.height = size;
    draw(c.getContext("2d"), size);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return t;
  }
  function stone(g, x, y, w, h, r) {
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
    g.fill();
  }
  function drawGrass(g, s) {
    g.fillStyle = "#5c9a46";
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 26; i++) { // soft light and dark patches, drawn wrapped so the tile repeats seamlessly
      const x = rand() * s, y = rand() * s, r = 30 + rand() * 70, light = rand() < 0.5;
      for (const ox of [-s, 0, s]) for (const oy of [-s, 0, s]) {
        const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        gr.addColorStop(0, light ? "rgba(150, 200, 95, 0.35)" : "rgba(35, 85, 30, 0.35)");
        gr.addColorStop(1, "rgba(0, 0, 0, 0)");
        g.fillStyle = gr;
        g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
    const blades = ["#4a8a3a", "#6aa951", "#3c7530", "#7fba5e", "#558f3f"];
    g.lineWidth = 1;
    for (let i = 0; i < 14000; i++) {
      const x = rand() * s, y = rand() * s, len = 3 + rand() * 6, ang = -Math.PI / 2 + (rand() - 0.5) * 0.9;
      g.strokeStyle = blades[(rand() * blades.length) | 0];
      g.globalAlpha = 0.45 + rand() * 0.55;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      g.stroke();
    }
    g.globalAlpha = 0.6;
    for (let i = 0; i < 160; i++) {
      g.fillStyle = rand() < 0.5 ? "#ece6a4" : "#ffffff";
      g.fillRect(rand() * s, rand() * s, 1.5, 1.5);
    }
    g.globalAlpha = 1;
  }
  // Running-bond pavers; one tile spans the walkway's width, and repeats along its length
  function drawPavers(g, s) {
    g.fillStyle = "#8b8478";
    g.fillRect(0, 0, s, s);
    const cols = 5, pw = s / cols, ph = s / 8;
    for (let row = 0; row < 8; row++) {
      const y = row * ph, off = row % 2 ? pw / 2 : 0;
      for (let i = -1; i <= cols; i++) {
        const x = i * pw + off;
        g.fillStyle = `hsl(${34 + (rand() - 0.5) * 12}, 12%, ${72 + (rand() - 0.5) * 12}%)`;
        stone(g, x + 3, y + 3, pw - 6, ph - 6, 6);
        g.fillStyle = "rgba(255, 255, 255, 0.18)";
        g.fillRect(x + 6, y + 4, pw - 12, 2);
        g.fillStyle = "rgba(0, 0, 0, 0.12)";
        g.fillRect(x + 6, y + ph - 6, pw - 12, 2);
      }
    }
    for (let i = 0; i < 2500; i++) {
      g.fillStyle = rand() < 0.5 ? "rgba(0, 0, 0, 0.08)" : "rgba(255, 255, 255, 0.08)";
      g.fillRect(rand() * s, rand() * s, 1.5, 1.5);
    }
  }
  // Rings of cobbles with a darker border; the plaza also gets a compass rose (north is up)
  function drawCobbles(g, s, compass) {
    const c = s / 2, ringW = s * 0.03, inner = compass ? s * 0.15 : s * 0.05;
    g.fillStyle = "#8b8478";
    g.fillRect(0, 0, s, s);
    for (let r0 = inner; r0 < c - 1; r0 += ringW) {
      const r1 = Math.min(c, r0 + ringW), rm = (r0 + r1) / 2, border = r1 > c - ringW * 2.2;
      const n = Math.max(6, Math.round((2 * Math.PI * rm) / (ringW * 1.6))), off = rand() * Math.PI, gap = (ringW * 0.08) / rm;
      for (let i = 0; i < n; i++) {
        const a0 = off + (i / n) * Math.PI * 2 + gap, a1 = off + ((i + 1) / n) * Math.PI * 2 - gap;
        g.beginPath();
        g.arc(c, c, r1 - ringW * 0.08, a0, a1);
        g.arc(c, c, r0 + ringW * 0.08, a1, a0, true);
        g.closePath();
        g.fillStyle = border
          ? `hsl(${214 + (rand() - 0.5) * 8}, 9%, ${52 + (rand() - 0.5) * 8}%)`
          : `hsl(${34 + (rand() - 0.5) * 12}, 12%, ${72 + (rand() - 0.5) * 12}%)`;
        g.fill();
      }
    }
    if (!compass) {
      g.fillStyle = "hsl(214, 9%, 55%)";
      g.beginPath();
      g.arc(c, c, inner - ringW * 0.1, 0, Math.PI * 2);
      g.fill();
      return;
    }
    const R = inner - ringW * 0.15;
    g.fillStyle = "#4b5568";
    g.beginPath();
    g.arc(c, c, R, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "#5eead4";
    g.lineWidth = s * 0.006;
    g.beginPath();
    g.arc(c, c, R * 0.93, 0, Math.PI * 2);
    g.stroke();
    // Eight-point star: long points on the compass directions, short ones between
    for (let k = 0; k < 8; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 4, len = k % 2 ? R * 0.55 : R * 0.86, w = k % 2 ? R * 0.12 : R * 0.16;
      for (const side of [-1, 1]) {
        g.fillStyle = side < 0 ? "#e2c48f" : "#b8935c";
        g.beginPath();
        g.moveTo(c, c);
        g.lineTo(c + Math.cos(a) * len, c + Math.sin(a) * len);
        g.lineTo(c + Math.cos(a + (side * Math.PI) / 2) * w, c + Math.sin(a + (side * Math.PI) / 2) * w);
        g.closePath();
        g.fill();
      }
    }
    g.fillStyle = "#5eead4";
    g.beginPath();
    g.arc(c, c, R * 0.08, 0, Math.PI * 2);
    g.fill();
  }

  const grassMat = new THREE.MeshStandardMaterial({ map: canvasTexture(512, drawGrass, 9), roughness: 0.95 });
  const paverMat = new THREE.MeshStandardMaterial({ map: canvasTexture(512, drawPavers), roughness: 0.85 });
  const plazaMat = new THREE.MeshStandardMaterial({ map: canvasTexture(1024, (g, s) => drawCobbles(g, s, true)), roughness: 0.8 });
  const padMat = new THREE.MeshStandardMaterial({ map: canvasTexture(512, (g, s) => drawCobbles(g, s, false)), roughness: 0.8 });
  const curbMat = new THREE.MeshStandardMaterial({ color: 0xbcb6aa, roughness: 0.8 });
  const glowMat = new THREE.MeshBasicMaterial({ color: C.accent, transparent: true }); // night-only outlines

  const flat = (mesh) => { mesh.rotation.x = -Math.PI / 2; return mesh; };
  flat(add(scene, new THREE.CircleGeometry(ISLAND_R, 96), grassMat, 0, 0, 0, { cast: false, receive: true }));
  const lip = add(scene, new THREE.TorusGeometry(ISLAND_R - 0.08, 0.16, 6, 128), mat(0x4f8a3c), 0, -0.02, 0, { cast: false, receive: true });
  lip.rotation.x = Math.PI / 2;
  lip.scale.set(1, 1, 0.55);
  add(scene, new THREE.CylinderGeometry(ISLAND_R, ISLAND_R + 0.6, 1.2, 64, 1, true), mat(0x6e4f36), 0, -0.6, 0, { cast: false });
  { // Rocky underside: jagged cone with soil-to-stone colour bands
    const geo = new THREE.ConeGeometry(ISLAND_R + 0.6, 16, 48, 8);
    const p = geo.attributes.position, cols = [], soil = new THREE.Color(0x6e4f36), rockA = new THREE.Color(0x8a8076), rockB = new THREE.Color(0x544c45), tint = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = (y + 8) / 16; // 0 at the top edge, 1 at the tip
      const n = hash(Math.round(x * 10), Math.round(y * 10), Math.round(z * 10));
      if (k > 0.02 && k < 0.98) {
        const sc = 1 + (n - 0.5) * 0.18;
        p.setXYZ(i, x * sc, y + (n - 0.5) * 0.6, z * sc);
      }
      tint.copy(k < 0.1 ? soil : rockA).lerp(rockB, clamp(k * 1.1 + (n - 0.5) * 0.35, 0, 1));
      cols.push(tint.r, tint.g, tint.b);
    }
    geo.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    const cliff = add(scene, geo, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 }), 0, -9.2, 0, { cast: false });
    cliff.rotation.x = Math.PI;
  }
  const edgeGlow = add(scene, new THREE.TorusGeometry(ISLAND_R + 0.02, 0.06, 6, 128), glowMat, 0, 0.04, 0, { cast: false });
  edgeGlow.rotation.x = Math.PI / 2;

  // Cobbled plaza with a compass rose, ringed by a low curb that opens onto each walkway
  flat(add(scene, new THREE.CircleGeometry(PLAZA_R, 96), plazaMat, 0, 0.018, 0, { cast: false, receive: true }));
  const plazaGlow = add(scene, new THREE.TorusGeometry(PLAZA_R + 0.08, 0.04, 6, 96), glowMat, 0, 0.1, 0, { cast: false });
  plazaGlow.rotation.x = Math.PI / 2;
  function curbArc(cx, cz, r, a0, a1) {
    const n = Math.max(8, Math.ceil((a1 - a0) * r * 3)), pts = [];
    for (let i = 0; i <= n; i++) {
      const t = a0 + ((a1 - a0) * i) / n;
      pts.push(new THREE.Vector3(cx + Math.cos(t) * r, 0.035, cz + Math.sin(t) * r));
    }
    add(scene, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), n, 0.065, 6), curbMat, 0, 0, 0, { cast: false, receive: true });
  }
  {
    const gap = Math.asin((PATH_W / 2 + 0.12) / PLAZA_R);
    for (let k = 0; k < 8; k++) {
      const a = THREE.MathUtils.degToRad(-90 + k * 45);
      curbArc(0, 0, PLAZA_R, a + gap, a + Math.PI / 4 - gap);
    }
  }
  // A paved courtyard under a landmark, and a walkway with curbs from the plaza to it
  function buildWalk(z, a) {
    const ux = Math.cos(a), uz = Math.sin(a), cx = ux * ZONE_R, cz = uz * ZONE_R;
    Object.assign(z, { ux, uz, cx, cz });
    flat(add(scene, new THREE.CircleGeometry(z.pad, 72), padMat, cx, 0.016, cz, { cast: false, receive: true }));
    const entry = Math.atan2(-uz, -ux), gap = Math.asin((PATH_W / 2 + 0.12) / z.pad);
    curbArc(cx, cz, z.pad, entry + gap, entry + Math.PI * 2 - gap);
    const r0 = PLAZA_R, r1 = ZONE_R - z.pad, mid = (r0 + r1) / 2, len = r1 - r0 + 0.6;
    const geo = new THREE.PlaneGeometry(len, PATH_W);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * (len / PATH_W)); // square pavers whatever the length
    const walk = add(scene, geo, paverMat, ux * mid, 0.014, uz * mid, { cast: false, receive: true });
    walk.rotation.set(-Math.PI / 2, -a, 0, "YXZ");
    for (const s of [-1, 1]) {
      const off = s * (PATH_W / 2 + 0.05);
      const curb = add(scene, new THREE.BoxGeometry(r1 - r0, 0.08, 0.1), curbMat, ux * mid - uz * off, 0.04, uz * mid + ux * off, { cast: false, receive: true });
      curb.rotation.y = -a;
    }
  }

  const treeMats = [mat(C.tree), mat(C.treeDark)], trunkMat = mat(C.trunk), rockMat = mat(C.rock);
  function tree(x, z, s) {
    const t = new THREE.Group();
    t.position.set(x, 0, z);
    t.scale.setScalar(s);
    t.rotation.y = rand() * Math.PI;
    add(t, new THREE.CylinderGeometry(0.12, 0.16, 0.7, 6), trunkMat, 0, 0.35, 0);
    add(t, new THREE.ConeGeometry(0.85, 1.4, 7), treeMats[0], 0, 1.25, 0);
    add(t, new THREE.ConeGeometry(0.62, 1.1, 7), treeMats[1], 0, 2.0, 0);
    scene.add(t);
    colliders.push({ x, z, r: 0.45 * s });
  }
  function rock(x, z, s) {
    const r = add(scene, new THREE.DodecahedronGeometry(0.5, 0), rockMat, x, 0.2 * s, z, { receive: true });
    r.scale.set(s, s * 0.7, s);
    r.rotation.set(rand(), rand() * 3, rand());
    colliders.push({ x, z, r: 0.45 * s });
  }
  for (let k = 0; k < 8; k++) {
    const a = THREE.MathUtils.degToRad(-90 + 22.5 + k * 45);
    for (const [dr, da] of [[18.6, -0.06], [20.2, 0.07]]) {
      tree(Math.cos(a + da) * dr, Math.sin(a + da) * dr, 0.9 + rand() * 0.5);
    }
    const ra = a + (rand() - 0.5) * 0.3, rr = 16.4 + rand();
    rock(Math.cos(ra) * rr, Math.sin(ra) * rr, 0.8 + rand() * 0.7);
  }
  // Lamps and trees around the plaza, between the paths; the lamps only light up at night
  const bulbMat = new THREE.MeshStandardMaterial({ color: 0xf3f7e6, emissive: 0xd9f99d, emissiveIntensity: 1.6 });
  const lampLights = [];
  for (let k = 0; k < 8; k++) {
    const a = THREE.MathUtils.degToRad(-90 + 22.5 + k * 45);
    if (k % 2 === 0) {
      const x = Math.cos(a) * 5.2, z = Math.sin(a) * 5.2;
      add(scene, new THREE.CylinderGeometry(0.06, 0.08, 1.9, 6), mat(C.stone), x, 0.95, z);
      add(scene, new THREE.SphereGeometry(0.16, 10, 8), bulbMat, x, 2.0, z, { cast: false });
      const l = new THREE.PointLight(0xffe6b0, 5, 11, 2);
      l.position.set(x, 2.1, z);
      scene.add(l);
      lampLights.push(l);
      colliders.push({ x, z, r: 0.2 });
    } else if (!(hasNow && k === 7)) { // k = 7 (−112.5°) is where the construction site goes
      tree(Math.cos(a) * 7.6, Math.sin(a) * 7.6, 0.75);
    }
  }

  /* ---------- Avatar (see avatar.js) ---------- */
  const avatar = createAvatar({ reduceMotion, manager }); // loads with the rest of the island
  scene.add(avatar.group);
  const pos = avatar.group.position;
  let yaw = Math.PI, yawTarget = Math.PI;
  avatar.group.rotation.y = yaw;

  // Tap marker
  const marker = add(scene, new THREE.RingGeometry(0.35, 0.5, 32), new THREE.MeshBasicMaterial({ color: C.accent, transparent: true, opacity: 0 }), 0, 0.07, 0, { cast: false });
  marker.rotation.x = -Math.PI / 2;
  let markerT = 0;

  /* ---------- Landmarks ---------- */
  const zoneTarget = (z) => ({
    title: z.title, zone: z.key, hash: ZONE_HASH[z.key],
    content: z.key === "about" ? aboutContent : () => cloneOf(document.querySelector(`${ZONE_HASH[z.key]} > .wrap`)),
  });

  const builders = {
    // Construction site for the "Now building" teaser: fenced dirt plot, tower crane, half-built frame
    now(g, z, col) {
      const site = new THREE.Group();
      g.add(site);
      const R = 1.85;
      const dirt = canvasTexture(256, (c, s) => {
        c.fillStyle = "#8b6b4b";
        c.fillRect(0, 0, s, s);
        for (let i = 0; i < 1800; i++) {
          c.fillStyle = rand() < 0.5 ? "rgba(60, 40, 25, 0.35)" : "rgba(190, 160, 120, 0.3)";
          c.beginPath();
          c.arc(rand() * s, rand() * s, 0.6 + rand() * 1.8, 0, Math.PI * 2);
          c.fill();
        }
      }, 2);
      const patch = add(site, new THREE.CircleGeometry(R + 0.12, 40), new THREE.MeshStandardMaterial({ map: dirt, roughness: 1 }), 0, 0.012, 0, { cast: false, receive: true });
      patch.rotation.x = -Math.PI / 2;

      // Orange-and-white barrier fence with an opening toward the plaza (+z)
      const stripes = canvasTexture(64, (c, s) => {
        c.fillStyle = "#ffffff";
        c.fillRect(0, 0, s, s);
        c.fillStyle = "#f97316";
        for (let x = -s; x < s * 2; x += 32) {
          c.beginPath();
          c.moveTo(x, 0);
          c.lineTo(x + 16, 0);
          c.lineTo(x + 16 + s, s);
          c.lineTo(x + s, s);
          c.closePath();
          c.fill();
        }
      });
      const railMat = new THREE.MeshStandardMaterial({ map: stripes, roughness: 0.6 });
      const postMat = mat(0xf2f2f2, { flatShading: false });
      const gap = 0.5, t0 = Math.PI / 2 + gap, t1 = Math.PI / 2 - gap + Math.PI * 2, posts = 13;
      let prev = null;
      for (let i = 0; i <= posts; i++) {
        const t = t0 + ((t1 - t0) * i) / posts, px = Math.cos(t) * R, pz = Math.sin(t) * R;
        add(site, new THREE.CylinderGeometry(0.035, 0.035, 0.78, 6), postMat, px, 0.39, pz);
        if (prev) {
          const dx = px - prev[0], dz = pz - prev[1], len = Math.hypot(dx, dz);
          for (const h of [0.36, 0.64]) {
            const geo = new THREE.BoxGeometry(len, 0.09, 0.025);
            const uv = geo.attributes.uv;
            for (let k = 0; k < uv.count; k++) uv.setX(k, uv.getX(k) * len * 3);
            const rail = add(site, geo, railMat, (px + prev[0]) / 2, h, (pz + prev[1]) / 2, { cast: false });
            rail.rotation.y = Math.atan2(-dz, dx);
          }
        }
        prev = [px, pz];
      }

      // Tower crane: lattice mast and jib (a cut-out texture), slowly slewing, with a blinking beacon
      const lattice = (rx, ry) => {
        const t = canvasTexture(64, (c, s) => {
          c.strokeStyle = "#ffffff";
          c.lineWidth = 7;
          c.strokeRect(3.5, 3.5, s - 7, s - 7);
          c.lineWidth = 5;
          c.beginPath();
          c.moveTo(0, 0);
          c.lineTo(s, s);
          c.stroke();
        });
        t.repeat.set(rx, ry);
        return new THREE.MeshStandardMaterial({ map: t, color: 0xf5c451, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.2 });
      };
      const yellow = mat(0xf5c451), steel = mat(0x8a9099), dark = mat(0x1f2937);
      const crane = new THREE.Group();
      crane.position.set(-0.95, 0, -0.55);
      site.add(crane);
      const H = 3.6;
      add(crane, new THREE.BoxGeometry(0.5, 0.18, 0.5), mat(0x9aa1ab), 0, 0.09, 0, { receive: true });
      add(crane, new THREE.BoxGeometry(0.22, H, 0.22), lattice(1, 16), 0, 0.18 + H / 2, 0);
      const top = new THREE.Group();
      top.position.y = 0.18 + H;
      crane.add(top);
      add(top, new THREE.BoxGeometry(0.3, 0.26, 0.3), yellow, 0, 0.13, 0);
      add(top, new THREE.BoxGeometry(0.26, 0.24, 0.24), dark, 0.2, 0.12, 0.22);
      add(top, new THREE.BoxGeometry(2.9, 0.16, 0.16), lattice(18, 1), 1.55, 0.34, 0);
      add(top, new THREE.BoxGeometry(1.0, 0.14, 0.16), lattice(6, 1), -0.55, 0.34, 0);
      add(top, new THREE.BoxGeometry(0.34, 0.3, 0.3), steel, -0.9, 0.22, 0);
      add(top, new THREE.ConeGeometry(0.14, 0.75, 4), yellow, 0, 0.64, 0);
      const tie = (a, b) => {
        const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
        const m = add(top, new THREE.CylinderGeometry(0.01, 0.01, va.distanceTo(vb), 4), dark, (va.x + vb.x) / 2, (va.y + vb.y) / 2, (va.z + vb.z) / 2, { cast: false });
        m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.sub(va).normalize());
      };
      tie([0, 1.0, 0], [2.7, 0.42, 0]);
      tie([0, 1.0, 0], [-0.95, 0.4, 0]);
      const hookX = 1.9;
      add(top, new THREE.BoxGeometry(0.16, 0.06, 0.2), dark, hookX, 0.24, 0);
      add(top, new THREE.CylinderGeometry(0.008, 0.008, 1.7, 4), dark, hookX, -0.61, 0, { cast: false });
      add(top, new THREE.BoxGeometry(0.1, 0.14, 0.1), yellow, hookX, -1.5, 0);
      add(top, new THREE.BoxGeometry(0.9, 0.08, 0.12), mat(0x9aa1ab), hookX, -1.62, 0); // a beam on its way up
      const beacon = new THREE.MeshStandardMaterial({ color: 0xff7a1a, emissive: 0xff7a1a, emissiveIntensity: 1.5 });
      add(top, new THREE.SphereGeometry(0.05, 8, 6), beacon, 0, 1.05, 0, { cast: false });
      top.rotation.y = 0.6;
      animate((t) => {
        top.rotation.y = 0.6 + Math.sin(t * 0.12) * 1.2;
        beacon.emissiveIntensity = Math.sin(t * 4) > 0 ? 2 : 0.2;
      });

      // Half-built concrete frame with scaffolding on its open side
      const frame = new THREE.Group();
      frame.position.set(0.55, 0, -0.45);
      site.add(frame);
      const concrete = mat(0xb9b4aa);
      add(frame, new THREE.BoxGeometry(1.5, 0.12, 1.2), concrete, 0, 0.06, 0, { receive: true });
      for (const [x, zz] of [[-0.68, -0.53], [0.68, -0.53], [-0.68, 0.53], [0.68, 0.53]]) {
        add(frame, new THREE.BoxGeometry(0.12, 1.35, 0.12), concrete, x, 0.795, zz);
      }
      add(frame, new THREE.BoxGeometry(1.5, 0.1, 0.62), concrete, 0, 1.52, -0.29, { receive: true });
      const rebar = mat(0x7a4b2a);
      for (const [x, zz] of [[-0.68, 0.53], [0.68, 0.53]]) {
        for (const o of [-0.03, 0.03]) add(frame, new THREE.CylinderGeometry(0.008, 0.008, 0.35, 4), rebar, x + o, 1.65, zz, { cast: false });
      }
      const pipe = mat(0x9ca3af, { flatShading: false, metalness: 0.4, roughness: 0.4 });
      for (const x of [-0.75, 0, 0.75]) add(frame, new THREE.CylinderGeometry(0.018, 0.018, 1.7, 6), pipe, x, 0.85, 0.85);
      for (const y of [0.6, 1.2]) add(frame, new THREE.BoxGeometry(1.6, 0.03, 0.03), pipe, 0, y, 0.85);
      add(frame, new THREE.BoxGeometry(1.5, 0.04, 0.22), mat(0x9b6b3d), 0, 1.22, 0.78);

      // Traffic cones by the entrance
      const cone = mat(0xf97316, { flatShading: false }), band = mat(0xffffff, { flatShading: false });
      for (const [x, zz] of [[-0.55, 1.35], [0.55, 1.35], [-0.8, 0.95]]) {
        add(site, new THREE.ConeGeometry(0.09, 0.3, 12), cone, x, 0.15, zz);
        add(site, new THREE.CylinderGeometry(0.045, 0.052, 0.05, 12), band, x, 0.16, zz, { cast: false });
        add(site, new THREE.BoxGeometry(0.2, 0.025, 0.2), cone, x, 0.012, zz);
      }

      // Hazard-striped sign facing the plaza
      const signTex = (() => {
        const c = document.createElement("canvas");
        c.width = 512;
        c.height = 256;
        const gc = c.getContext("2d"), t = new THREE.CanvasTexture(c);
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 4;
        const draw = () => {
          gc.fillStyle = "#10131a";
          gc.fillRect(0, 0, 512, 256);
          gc.save();
          gc.beginPath();
          gc.rect(0, 0, 512, 256);
          gc.rect(22, 22, 468, 212);
          gc.clip("evenodd");
          gc.fillStyle = "#f5c451";
          for (let x = -256; x < 768; x += 44) {
            gc.beginPath();
            gc.moveTo(x, 0);
            gc.lineTo(x + 22, 0);
            gc.lineTo(x + 22 - 256, 256);
            gc.lineTo(x - 256, 256);
            gc.closePath();
            gc.fill();
          }
          gc.restore();
          gc.textAlign = "center";
          gc.fillStyle = "#f5c451";
          gc.font = "600 64px Geist, system-ui, sans-serif";
          gc.fillText("Now building", 256, 138);
          gc.fillStyle = "#e8ecf6";
          gc.font = "400 30px Geist, system-ui, sans-serif";
          gc.fillText(coarse ? "Tap to open" : "Click to open", 256, 190);
          t.needsUpdate = true;
        };
        draw();
        if (document.fonts) document.fonts.load("600 64px Geist").then(draw, () => {});
        return t;
      })();
      const sign = new THREE.Group();
      sign.position.set(1.05, 0, 2.05);
      sign.rotation.y = -0.25;
      site.add(sign);
      for (const x of [-0.5, 0.5]) add(sign, new THREE.CylinderGeometry(0.035, 0.035, 1.05, 6), mat(C.stone), x, 0.52, -0.04);
      add(sign, new THREE.BoxGeometry(1.2, 0.64, 0.05), mat(0x10131a), 0, 1.05, -0.03);
      add(sign, new THREE.PlaneGeometry(1.14, 0.57), screenMat(signTex), 0, 1.05, 0.0, { cast: false });

      pick(site, z.target);
      col(0, 0, 1.95);
      col(1.05, 2.05, 0.35);
    },

    about(g, z, col) {
      const board = new THREE.Group();
      g.add(board);
      add(board, new RoundedBoxGeometry(4.8, 2.6, 0.22, 3, 0.12), smooth(C.frame), 0, 2.3, -0.4);
      add(board, new THREE.PlaneGeometry(4.5, 2.25), screenMat(aboutTexture()), 0, 2.3, -0.28, { cast: false });
      for (const x of [-1.7, 1.7]) add(board, new THREE.CylinderGeometry(0.09, 0.09, 1.2, 8), mat(C.stone), x, 0.6, -0.4);
      pick(board, z.target);
      col(-1.6, -0.4, 0.5); col(0, -0.4, 0.5); col(1.6, -0.4, 0.5);
    },

    work(g, z, col) {
      const projects = [...document.querySelectorAll("#work article.project")];
      const n = projects.length, R = 4.6, span = 120;
      projects.forEach((art, i) => {
        const img = art.querySelector(".shots img");
        const ratio = img ? (+img.getAttribute("width") / +img.getAttribute("height")) || 0.45 : 0.45;
        const sh = 2.3, sw = Math.min(1.6, sh * ratio);
        const a = THREE.MathUtils.degToRad(-span / 2 + span * (n === 1 ? 0.5 : i / (n - 1)));
        const px = Math.sin(a) * R, pz = -Math.cos(a) * R;
        const ph = new THREE.Group();
        ph.position.set(px, 2.1, pz);
        ph.rotation.y = Math.atan2(-px, -pz);
        g.add(ph);
        add(ph, new RoundedBoxGeometry(sw + 0.14, sh + 0.14, 0.12, 3, 0.1), smooth(C.bezel, { roughness: 0.3 }));
        if (img) add(ph, new THREE.PlaneGeometry(sw, sh), screenMat(loadTex(img.getAttribute("src"))), 0, 0, 0.062, { cast: false });
        add(g, new THREE.CylinderGeometry(0.35, 0.45, 0.16, 12), mat(C.stone), px, 0.08, pz, { receive: true });
        pick(ph, { title: art.querySelector("h3").textContent, zone: z.key, hash: "#work", content: () => box("wrap", cloneOf(art)) });
        col(px, pz, 0.6);
        const phase = i * 0.9;
        animate((t) => { ph.position.y = 2.1 + Math.sin(t * 1.3 + phase) * 0.08; });
      });
      // Bench with the smaller builds
      add(g, new THREE.BoxGeometry(3.6, 0.5, 0.9), mat(C.stone), 0, 0.25, -1.6, { receive: true });
      const minis = [...document.querySelectorAll(".mini-grid .mini")];
      minis.forEach((m, i) => {
        const mp = new THREE.Group();
        mp.position.set((i - (minis.length - 1) / 2) * 0.66, 0.98, -1.6);
        mp.rotation.x = -0.12;
        g.add(mp);
        add(mp, new RoundedBoxGeometry(0.5, 0.96, 0.06, 2, 0.05), smooth(C.bezel, { roughness: 0.3 }));
        const img = m.querySelector("img");
        if (img) add(mp, new THREE.PlaneGeometry(0.42, 0.88), screenMat(loadTex(img.getAttribute("src"))), 0, 0, 0.032, { cast: false });
        pick(mp, { title: m.querySelector("h4").textContent, zone: z.key, hash: "#work", content: () => box("wrap", box("mini-grid", cloneOf(m))) });
      });
      col(-1.2, -1.6, 0.55); col(0, -1.6, 0.55); col(1.2, -1.6, 0.55);
    },

    web(g, z, col) {
      const projects = [...document.querySelectorAll("#web article.project")];
      const target = (i) => projects[i]
        ? { title: projects[i].querySelector("h3").textContent, zone: z.key, hash: "#web", content: () => box("wrap", cloneOf(projects[i])) }
        : z.target;
      const mon = new THREE.Group();
      mon.position.set(-0.8, 0, -0.8);
      g.add(mon);
      add(mon, new RoundedBoxGeometry(4.6, 2.75, 0.18, 3, 0.1), smooth(C.frame), 0, 2.55, 0);
      const shot1 = projects[0]?.querySelector("img");
      if (shot1) add(mon, new THREE.PlaneGeometry(4.4, 2.48), screenMat(loadTex(shot1.getAttribute("src"))), 0, 2.55, 0.095, { cast: false });
      add(mon, new THREE.BoxGeometry(0.3, 1.2, 0.2), mat(C.stone), 0, 0.75, -0.1);
      add(mon, new THREE.CylinderGeometry(0.9, 1.0, 0.12, 16), mat(C.stone), 0, 0.06, -0.1, { receive: true });
      pick(mon, target(0));
      col(-0.8, -0.8, 1.0); col(-2.4, -0.8, 0.5); col(0.8, -0.8, 0.5);

      const lap = new THREE.Group();
      lap.position.set(3.0, 0, 0.3);
      lap.rotation.y = -0.5;
      g.add(lap);
      add(lap, new THREE.BoxGeometry(1.8, 0.9, 1.1), mat(C.stone), 0, 0.45, 0, { receive: true });
      const metal = smooth(0xc9d1e0, { metalness: 0.3, roughness: 0.4 });
      add(lap, new THREE.BoxGeometry(1.3, 0.05, 0.85), metal, 0, 0.925, 0.05);
      const lid = new THREE.Group();
      lid.position.set(0, 0.95, -0.37);
      lid.rotation.x = -0.25;
      lap.add(lid);
      add(lid, new THREE.BoxGeometry(1.3, 0.85, 0.04), metal, 0, 0.425, 0);
      const shot2 = projects[1]?.querySelectorAll("img")[1] || projects[1]?.querySelector("img");
      if (shot2) add(lid, new THREE.PlaneGeometry(1.2, 0.68), screenMat(loadTex(shot2.getAttribute("src"))), 0, 0.43, 0.022, { cast: false });
      pick(lap, target(1));
      col(3.0, 0.3, 0.9);
    },

    skills(g, z, col) {
      const bench = new THREE.Group();
      g.add(bench);
      add(bench, new THREE.BoxGeometry(3.2, 0.9, 1.4), mat(C.stone), 0, 0.45, -0.5, { receive: true });
      add(bench, new THREE.BoxGeometry(3.4, 0.08, 1.6), mat(C.frame), 0, 0.94, -0.5);
      const ring = new THREE.Group();
      ring.position.set(0, 2.5, -0.5);
      bench.add(ring);
      const cube = new THREE.BoxGeometry(0.72, 0.72, 0.72);
      const blank = new THREE.MeshStandardMaterial({ color: 0xeef1f7, roughness: 0.5 });
      // The tools that matter most get a cube; titles match the tech-stack tiles on the classic page
      const featured = ["React / React Native", "Expo", "TypeScript", "JavaScript", "Next.js", "Laravel",
        "Firebase", "AWS", "MongoDB", "MySQL", "Tailwind CSS", "PHP"];
      const logos = featured.map((t) => document.querySelector(`.logo-grid .logo[title="${t}"] img`)).filter(Boolean);
      const cubes = logos.map((img, i) => {
        const a = (i / logos.length) * Math.PI * 2;
        const face = new THREE.MeshStandardMaterial({ map: logoTexture(img.getAttribute("src")), roughness: 0.5 });
        // Logos on the four sides only, and the cubes stay upright, so every logo reads the right way up
        const m = add(ring, cube, [face, face, blank, blank, face, face], Math.cos(a) * 2.1, Math.sin(i * 1.7) * 0.35, Math.sin(a) * 2.1);
        m.rotation.set((rand() - 0.5) * 0.2, rand() * 3, (rand() - 0.5) * 0.2);
        return m;
      });
      pick(bench, z.target);
      animate((t, dt) => {
        ring.rotation.y = t * 0.25;
        cubes.forEach((c, i) => { c.rotation.y += dt * (0.4 + (i % 3) * 0.2); });
      });
      col(0, -0.5, 1.7);
    },

    contact(g, z, col) {
      const mb = new THREE.Group();
      g.add(mb);
      add(mb, new THREE.CylinderGeometry(0.09, 0.09, 1.2, 8), mat(C.stone), 0, 0.6, 0);
      add(mb, new RoundedBoxGeometry(0.8, 0.62, 1.1, 3, 0.25), smooth(0x2bb3a3), 0, 1.45, 0);
      add(mb, new THREE.BoxGeometry(0.4, 0.05, 0.02), mat(C.bezel), 0, 1.55, 0.56);
      const flagMat = mat(C.live, { emissive: C.live, emissiveIntensity: 0.25 });
      add(mb, new THREE.BoxGeometry(0.05, 0.5, 0.05), flagMat, 0.43, 1.65, -0.15);
      add(mb, new THREE.BoxGeometry(0.05, 0.2, 0.32), flagMat, 0.43, 1.82, 0.0);
      const env = new THREE.Group();
      env.position.set(0, 2.7, 0);
      mb.add(env);
      add(env, new THREE.BoxGeometry(0.9, 0.6, 0.04), smooth(0xeef1f7));
      for (const s of [-1, 1]) {
        const f = add(env, new THREE.BoxGeometry(0.56, 0.03, 0.01), mat(0xb8c2d6), 0.22 * s, 0.12, 0.025);
        f.rotation.z = 0.55 * s;
      }
      mb.scale.setScalar(1.6);
      pick(mb, z.target);
      animate((t) => { env.position.y = 2.7 + Math.sin(t * 1.6) * 0.12; env.rotation.y = Math.sin(t * 0.8) * 0.4; });
      col(0, 0, 1.0);
    },

    education(g, z, col) {
      const stack = new THREE.Group();
      stack.position.z = -0.2;
      g.add(stack);
      let y = 0;
      for (const [w, h, d, c, r] of [[1.9, 0.36, 1.35, 0x5b6ee1, 0], [1.75, 0.34, 1.25, 0xe86a6a, 0.25], [1.6, 0.32, 1.2, C.gold, -0.15]]) {
        const b = add(stack, new THREE.BoxGeometry(w, h, d), mat(c), 0, y + h / 2, 0);
        b.rotation.y = r;
        add(b, new THREE.BoxGeometry(w - 0.08, h - 0.1, d + 0.01), mat(0xeef1f7), 0.03, 0, 0, { cast: false });
        y += h;
      }
      const cap = new THREE.Group();
      cap.position.y = y;
      stack.add(cap);
      const black = mat(0x10131a);
      add(cap, new THREE.CylinderGeometry(0.42, 0.46, 0.35, 16), black, 0, 0.18, 0);
      const board = add(cap, new THREE.BoxGeometry(1.3, 0.07, 1.3), black, 0, 0.38, 0);
      board.rotation.y = Math.PI / 4;
      const tassel = mat(C.live, { emissive: C.live, emissiveIntensity: 0.3 });
      add(cap, new THREE.CylinderGeometry(0.06, 0.06, 0.04, 8), tassel, 0, 0.43, 0);
      add(cap, new THREE.BoxGeometry(0.9, 0.02, 0.02), tassel, 0.45, 0.43, 0);
      add(cap, new THREE.BoxGeometry(0.03, 0.4, 0.03), tassel, 0.9, 0.23, 0);
      add(cap, new THREE.CylinderGeometry(0.05, 0.08, 0.14, 8), tassel, 0.9, 0.02, 0);
      pick(stack, z.target);
      animate((t) => { cap.rotation.y = Math.sin(t * 0.6) * 0.25; });
      col(0, -0.2, 1.15);
    },

    achievements(g, z, col) {
      const grp = new THREE.Group();
      g.add(grp);
      const podium = new THREE.Group();
      grp.add(podium);
      for (const [x, h] of [[-1.0, 0.55], [0, 0.85], [1.0, 0.4]]) {
        add(podium, new THREE.BoxGeometry(1.0, h, 1.0), mat(x === 0 ? C.frame : C.stone), x, h / 2, 0, { receive: true });
      }
      const gold = new THREE.MeshStandardMaterial({ color: C.gold, metalness: 0.35, roughness: 0.35, emissive: 0x6b4a00, emissiveIntensity: 0.35, side: THREE.DoubleSide });
      const trophy = new THREE.Group();
      trophy.position.y = 0.85;
      podium.add(trophy);
      add(trophy, new THREE.BoxGeometry(0.6, 0.18, 0.6), mat(C.bezel), 0, 0.09, 0);
      add(trophy, new THREE.CylinderGeometry(0.08, 0.14, 0.4, 10), gold, 0, 0.38, 0);
      add(trophy, new THREE.CylinderGeometry(0.42, 0.16, 0.62, 18, 1, true), gold, 0, 0.88, 0);
      for (const s of [-1, 1]) {
        const h = add(trophy, new THREE.TorusGeometry(0.17, 0.04, 8, 16, Math.PI), gold, 0.44 * s, 0.92, 0);
        h.rotation.z = -Math.PI / 2 * s;
      }
      // One easel per certificate, inner pair first; each opens its own certificate card
      const slots = [[-2.3, 0.3, 0.35], [2.3, 0.3, -0.35], [-3.75, -0.6, 0.6], [3.75, -0.6, -0.6]];
      const certs = [...document.querySelectorAll('#achievements img[src*="cert-"]')].slice(0, slots.length);
      certs.forEach((img, i) => {
        const [ex, ez, er] = slots[i];
        const card = img.closest("article");
        const easel = new THREE.Group();
        easel.position.set(ex, 0, ez);
        easel.rotation.y = er;
        grp.add(easel);
        for (const lx of [-0.45, 0.45]) {
          const leg = add(easel, new THREE.BoxGeometry(0.06, 1.6, 0.06), mat(C.trunk), lx, 0.78, -0.08);
          leg.rotation.x = -0.1;
        }
        const ratio = (+img.getAttribute("width") / +img.getAttribute("height")) || 1.3;
        const bh = 1.08, bw = bh * ratio;
        const frame = add(easel, new THREE.BoxGeometry(bw + 0.1, bh + 0.1, 0.06), smooth(0xeef1f7), 0, 1.55, 0);
        frame.rotation.x = -0.12;
        const pic = add(frame, new THREE.PlaneGeometry(bw, bh), screenMat(loadTex(img.getAttribute("src"))), 0, 0, 0.032, { cast: false });
        pic.renderOrder = 1;
        col(ex, ez, 0.55);
        const title = card?.querySelector("h3")?.textContent || "Certificate";
        pick(easel, { title, tip: `${title} certificate`, zone: z.key, hash: "#achievements", content: () => box("wrap", box("card-grid one", cloneOf(card))) });
      });
      pick(podium, z.target);
      animate((t) => { trophy.rotation.y = t * 0.6; });
      col(0, 0, 1.5);
    },

    experience(g, z, col) {
      const roles = [...document.querySelectorAll("#experience .role")].reverse(); // oldest at the bottom
      const FH = 0.95;
      roles.forEach((role, i) => {
        const current = !!role.querySelector(".now");
        const fl = new THREE.Group();
        fl.position.set(0, i * FH, -0.6);
        fl.rotation.y = i * 0.12;
        g.add(fl);
        add(fl, new THREE.BoxGeometry(2.6, FH - 0.08, 2.2), mat(0x1f2c47), 0, FH / 2 - 0.04, 0, { receive: true });
        add(fl, new THREE.BoxGeometry(2.8, 0.08, 2.4), mat(C.stone), 0, FH - 0.04, 0);
        const glass = new THREE.MeshStandardMaterial({ color: 0x0b1020, emissive: current ? C.live : C.accent, emissiveIntensity: current ? 1.1 : 0.5 });
        add(fl, new THREE.BoxGeometry(2.62, 0.3, 2.22), glass, 0, FH / 2, 0, { cast: false });
        const company = role.querySelector(".company")?.textContent || "Role";
        const when = role.querySelector(".when b")?.textContent || "";
        pick(fl, { title: company, tip: `${company}, ${when}`, zone: z.key, hash: "#experience", content: () => box("wrap", box("timeline", cloneOf(role))) });
      });
      const top = roles.length * FH;
      add(g, new THREE.CylinderGeometry(0.03, 0.05, 1.0, 6), mat(C.stone), 0, top + 0.5, -0.6);
      const beaconMat = new THREE.MeshStandardMaterial({ color: C.live, emissive: C.live, emissiveIntensity: 2 });
      add(g, new THREE.SphereGeometry(0.09, 10, 8), beaconMat, 0, top + 1.02, -0.6, { cast: false });
      animate((t) => { beaconMat.emissiveIntensity = Math.sin(t * 3) > 0 ? 2.2 : 0.3; });
      col(0, -0.6, 1.65);
    },
  };

  // pad = radius of the paved courtyard each landmark stands on
  const ZONES = [
    { key: "about", title: "About me", labelY: 4.3, pad: 3.8 },
    { key: "work", title: "Mobile apps", labelY: 4.4, pad: 6.0, stand: [0, 1.2] },
    { key: "web", title: "Web projects", labelY: 4.6, pad: 4.3 },
    { key: "skills", title: "Tech stack", labelY: 4.1, pad: 3.8 },
    { key: "contact", title: "Contact", labelY: 5.2, pad: 3.4 },
    { key: "education", title: "Education", labelY: 3.2, pad: 3.4 },
    { key: "achievements", title: "Achievements", labelY: 3.6, pad: 4.6 },
    { key: "experience", title: "Experience", labelY: 7.4, pad: 3.4 },
  ];
  // Off the ring: placed by `at`, reached by stepping stones instead of a walkway
  if (hasNow) ZONES.push({ key: "now", title: "Now building", labelY: 5.2, at: NOW_AT, stand: [0, 2.4] });
  function stepStones(a, R) {
    const stoneMat = mat(0xa8a29a, { flatShading: false, roughness: 0.9 });
    for (let r = PLAZA_R + 0.55; r < R - 2.1; r += 0.6) {
      const s = add(scene, new THREE.CylinderGeometry(0.26, 0.29, 0.06, 10), stoneMat,
        Math.cos(a) * r + (rand() - 0.5) * 0.12, 0.03, Math.sin(a) * r + (rand() - 0.5) * 0.12, { cast: false, receive: true });
      s.rotation.y = rand() * Math.PI;
      s.scale.set(1 + (rand() - 0.5) * 0.2, 1, 1 + (rand() - 0.5) * 0.2);
    }
  }
  const zoneByKey = {};
  ZONES.forEach((z, i) => {
    const a = THREE.MathUtils.degToRad(z.at ? z.at.deg : -90 + i * 45), R = z.at ? z.at.r : ZONE_R;
    const g = new THREE.Group();
    g.position.set(Math.cos(a) * R, 0, Math.sin(a) * R);
    g.rotation.y = Math.atan2(-g.position.x, -g.position.z);
    scene.add(g);
    z.target = zoneTarget(z);
    const local = [];
    builders[z.key](g, z, (x, zz, r) => local.push([x, zz, r]));
    g.updateMatrixWorld(true);
    for (const [x, zz, r] of local) {
      const v = g.localToWorld(new THREE.Vector3(x, 0, zz));
      colliders.push({ x: v.x, z: v.z, r });
    }
    const [sx, sz] = z.stand || [1.4, 2.6]; // a little to one side, so the avatar doesn't block the view
    z.standWorld = g.localToWorld(new THREE.Vector3(sx, 0, sz));
    z.anchor = new THREE.Vector3(g.position.x, z.labelY, g.position.z);
    z.az = Math.atan2(-Math.cos(a), -Math.sin(a)); // camera azimuth that looks straight at this landmark
    if (z.at) {
      Object.assign(z, { ux: Math.cos(a), uz: Math.sin(a), cx: g.position.x, cz: g.position.z, R });
      stepStones(a, R);
    } else buildWalk(z, a);

    const label = document.createElement("button");
    label.type = "button";
    label.className = "w-label";
    z.arrow = document.createElement("span");
    z.arrow.className = "w-arrow";
    z.arrow.setAttribute("aria-hidden", "true");
    z.arrow.textContent = "↑";
    label.append(z.arrow, z.title);
    label.addEventListener("click", () => openZone(z.key));
    labelsEl.append(label);
    z.label = label;
    zoneByKey[z.key] = z;
  });

  /* ---------- Grass, wildflowers and bushes ---------- */
  // True where the ground is paved (plaza, courtyards, walkways), with an optional margin
  function paved(x, z, m = 0) {
    if (Math.hypot(x, z) < PLAZA_R + m) return true;
    for (const zn of ZONES) {
      const t = x * zn.ux + z * zn.uz, lat = Math.abs(z * zn.ux - x * zn.uz);
      if (zn.at) { // the stepping-stone lane (the site itself is kept clear by its collider)
        if (t > PLAZA_R && t < zn.R - 1.9 && lat < 0.45 + m) return true;
        continue;
      }
      if (Math.hypot(x - zn.cx, z - zn.cz) < zn.pad + m) return true;
      if (t > PLAZA_R - 0.3 && t < ZONE_R - zn.pad + 0.3 && lat < PATH_W / 2 + 0.15 + m) return true;
    }
    return false;
  }
  const crowded = (x, z, m) => colliders.some((c) => c.r >= 0.35 && Math.hypot(x - c.x, z - c.z) < c.r + m);
  function grassSpot(minR, maxR, m) {
    for (let i = 0; i < 60; i++) {
      const a = rand() * Math.PI * 2, r = Math.sqrt(lerp(minR * minR, maxR * maxR, rand()));
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (!paved(x, z, m) && !crowded(x, z, m)) return [x, z];
    }
    return null;
  }
  const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), e4 = new THREE.Euler(), p4 = new THREE.Vector3(), s4 = new THREE.Vector3(), c4 = new THREE.Color();

  { // Bushes around the outer ring, clear of the routes between landmarks
    const bushMats = [mat(0x3f7f35), mat(0x2f6a2c), mat(0x4e8f3d)], ball = new THREE.IcosahedronGeometry(1, 1);
    for (let i = 0; i < 16; i++) {
      const spot = grassSpot(16.2, 20.6, 0.9);
      if (!spot) continue;
      const b = new THREE.Group();
      b.position.set(spot[0], 0, spot[1]);
      for (let j = 0, k = 3 + ((rand() * 2) | 0); j < k; j++) {
        const s = 0.38 + rand() * 0.3;
        const m = add(b, ball, bushMats[j % 3], (rand() - 0.5) * 0.7, s * 0.75, (rand() - 0.5) * 0.7, { receive: true });
        m.scale.set(s, s * 0.85, s);
      }
      scene.add(b);
      colliders.push({ x: spot[0], z: spot[1], r: 0.75 });
    }
  }
  { // Wildflower patches
    const palette = [0xffffff, 0xffd54a, 0xff8fb1, 0xc9a6ff, 0xff7a59].map((c) => new THREE.Color(c));
    const max = 320, flowers = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.055, 0), new THREE.MeshStandardMaterial({ roughness: 0.6, flatShading: true }), max);
    let n = 0;
    for (let patch = 0; patch < 18 && n < max; patch++) {
      const spot = grassSpot(5.6, 20.8, 0.8);
      if (!spot) continue;
      const tint = palette[(rand() * palette.length) | 0];
      for (let i = 0; i < 20 && n < max; i++) {
        const a = rand() * Math.PI * 2, r = rand() * 1.4, x = spot[0] + Math.cos(a) * r, z = spot[1] + Math.sin(a) * r;
        if (paved(x, z, 0.1) || Math.hypot(x, z) > ISLAND_R - 0.5) continue;
        flowers.setMatrixAt(n, m4.compose(p4.set(x, 0.13 + rand() * 0.07, z), q4.identity(), s4.setScalar(0.8 + rand() * 0.6)));
        flowers.setColorAt(n, rand() < 0.75 ? tint : palette[(rand() * palette.length) | 0]);
        n++;
      }
    }
    flowers.count = n;
    flowers.frustumCulled = false;
    scene.add(flowers);
  }
  // Grass tufts that sway in the wind (a small vertex-shader tweak on a standard material)
  const wind = { value: 0 };
  {
    const pos = [], col = [], nor = [], base = new THREE.Color(0x2f5e22), tip = new THREE.Color(0x9ccf6a);
    for (let k = 0; k < 3; k++) { // three crossed blades per tuft
      const ang = (k / 3) * Math.PI + rand() * 0.3, c = Math.cos(ang), s = Math.sin(ang);
      const w = 0.03, h = 0.2 + rand() * 0.08, lean = (rand() - 0.5) * 0.08;
      pos.push(-w * c, 0, -w * s, w * c, 0, w * s, lean * s, h, -lean * c);
      for (const v of [base, base, tip]) col.push(v.r, v.g, v.b);
      for (let j = 0; j < 3; j++) nor.push(0, 1, 0);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    const tuftMat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9 });
    tuftMat.onBeforeCompile = (shader) => {
      shader.uniforms.uWind = wind;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uWind;")
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          #ifdef USE_INSTANCING
            float ph = instanceMatrix[3][0] * 0.6 + instanceMatrix[3][2] * 0.45;
            float sway = sin(uWind * 1.7 + ph) * 0.6 + sin(uWind * 2.9 + ph * 1.7) * 0.25;
            transformed.x += sway * 0.2 * position.y;
            transformed.z += sway * 0.1 * position.y;
          #endif`);
    };
    const max = coarse ? 3500 : 7000, tufts = new THREE.InstancedMesh(geo, tuftMat, max);
    let n = 0;
    for (let i = 0; i < max * 3 && n < max; i++) {
      const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * (ISLAND_R - 0.4), x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (paved(x, z, 0.05) || crowded(x, z, 0.05)) continue;
      const s = 0.7 + rand() * 0.8;
      tufts.setMatrixAt(n, m4.compose(p4.set(x, 0, z), q4.setFromEuler(e4.set(0, rand() * Math.PI * 2, 0)), s4.set(s, s * (0.8 + rand() * 0.5), s)));
      tufts.setColorAt(n, c4.setRGB(0.85 + rand() * 0.25, 0.9 + rand() * 0.2, 0.8 + rand() * 0.2));
      n++;
    }
    tufts.count = n;
    tufts.frustumCulled = false;
    tufts.receiveShadow = true;
    scene.add(tufts);
  }

  /* ---------- Sky, clouds and stars ---------- */
  const skyU = { topColor: { value: new THREE.Color() }, horizonColor: { value: new THREE.Color() }, bottomColor: { value: new THREE.Color() } };
  const sky = new THREE.Mesh(new THREE.SphereGeometry(190, 32, 20), new THREE.ShaderMaterial({
    uniforms: skyU, side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
    vertexShader: "varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `uniform vec3 topColor; uniform vec3 horizonColor; uniform vec3 bottomColor; varying vec3 vDir;
      void main() {
        float h = normalize(vDir).y;
        vec3 col = h >= 0.0 ? mix(horizonColor, topColor, pow(h, 0.55)) : mix(horizonColor, bottomColor, pow(-h, 0.45));
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  scene.add(sky);

  const stars = (() => {
    const pts = [];
    for (let i = 0; i < 700; i++) {
      const r = 70 + Math.random() * 40, th = Math.random() * Math.PI * 2, ph = Math.acos(Math.random() * 1.6 - 0.6);
      pts.push(r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph), r * Math.sin(ph) * Math.sin(th));
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    const points = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xcfe3ff, size: 0.4, fog: false, transparent: true, opacity: 0.85, depthWrite: false }));
    scene.add(points);
    return points;
  })();

  // Puffy clouds drifting around and below the island
  const cloudMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true, transparent: true, emissive: 0xffffff, emissiveIntensity: 0.2 });
  const clouds = new THREE.Group();
  {
    const puff = new THREE.IcosahedronGeometry(1, 1);
    for (let i = 0; i < 14; i++) {
      const c = new THREE.Group(), n = 4 + ((rand() * 3) | 0);
      for (let j = 0; j < n; j++) {
        const m = new THREE.Mesh(puff, cloudMat);
        m.position.set((j - n / 2) * 1.6 + rand(), rand() * 0.8, rand() * 1.4 - 0.7);
        m.scale.setScalar(1.3 + rand() * 1.4);
        c.add(m);
      }
      const ang = rand() * Math.PI * 2, rr = 34 + rand() * 30, sz = 1 + rand() * 1.3;
      c.position.set(Math.cos(ang) * rr, -14 + rand() * 24, Math.sin(ang) * rr);
      c.rotation.y = rand() * Math.PI;
      c.scale.set(sz, sz * 0.6, sz);
      clouds.add(c);
    }
    scene.add(clouds);
    animate((t, dt) => { clouds.rotation.y += dt * 0.006; });
  }

  /* ---------- Day and night ---------- */
  const tone = (hex) => new THREE.Color(hex);
  const TIME = {
    day: {
      top: tone(0x2f7fd8), horizon: tone(0xbfe3ff), bottom: tone(0xe3f2ff), fog: tone(0xc9e4fb), hemiSky: tone(0xd6ecff), hemiGround: tone(0x5d8a45),
      hemi: 1.25, sunColor: tone(0xfff1d6), sun: 3.0, rim: 0.15, fill: 0.35, lamp: 0, bulb: 0.1, stars: 0, clouds: 1, glow: 0, exposure: 1,
    },
    night: { // moonlight: dim and blue, so the lamps around the plaza make pools of warm light
      top: tone(0x04070f), horizon: tone(0x111d38), bottom: tone(0x0b1020), fog: tone(0x0b1020), hemiSky: tone(0x7d9ad6), hemiGround: tone(0x0b1020),
      hemi: 0.5, sunColor: tone(0x9db4ff), sun: 0.55, rim: 0.45, fill: 0.25, lamp: 9, bulb: 1.8, stars: 0.85, clouds: 0, glow: 1, exposure: 0.95,
    },
  };
  const SUNSET = tone(0xf4a261);
  function applyTime(d) { // d: 0 = night, 1 = day
    const N = TIME.night, D = TIME.day;
    const mixC = (out, k) => out.copy(N[k]).lerp(D[k], d), mixN = (k) => lerp(N[k], D[k], d);
    mixC(skyU.topColor.value, "top");
    mixC(skyU.horizonColor.value, "horizon");
    mixC(skyU.bottomColor.value, "bottom");
    mixC(scene.fog.color, "fog");
    const glowUp = Math.sin(Math.PI * d); // a brief sunset glow halfway through the switch
    skyU.horizonColor.value.lerp(SUNSET, glowUp * 0.45);
    scene.fog.color.lerp(SUNSET, glowUp * 0.2);
    mixC(hemi.color, "hemiSky");
    mixC(hemi.groundColor, "hemiGround");
    hemi.intensity = mixN("hemi");
    mixC(sun.color, "sunColor");
    sun.intensity = mixN("sun");
    rim.intensity = mixN("rim");
    fill.intensity = mixN("fill");
    for (const l of lampLights) l.intensity = mixN("lamp");
    bulbMat.emissiveIntensity = mixN("bulb");
    stars.material.opacity = mixN("stars");
    stars.visible = stars.material.opacity > 0.01;
    cloudMat.opacity = mixN("clouds");
    clouds.visible = cloudMat.opacity > 0.01;
    glowMat.opacity = mixN("glow");
    edgeGlow.visible = plazaGlow.visible = glowMat.opacity > 0.01;
    renderer.toneMappingExposure = mixN("exposure");
  }
  const timeBtn = $("w-time");
  const ICON = {
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>',
  };
  let dayness = 1, dayTarget = 1;
  function setTime(mode, instant = false) {
    dayTarget = mode === "night" ? 0 : 1;
    if (instant || reduceMotion) {
      dayness = dayTarget;
      applyTime(dayness);
    }
    try { localStorage.setItem("islandTime", mode); } catch (e) {}
    const next = mode === "night" ? "day" : "night"; // the button offers the other mode
    timeBtn.innerHTML = `${next === "night" ? ICON.moon : ICON.sun}<span>${next === "night" ? "Night" : "Day"}</span>`;
    timeBtn.setAttribute("aria-label", `Switch to ${next}`);
  }
  function updateTime(dt) {
    if (dayness === dayTarget) return;
    dayness = dayTarget > dayness ? Math.min(dayTarget, dayness + dt / 1.4) : Math.max(dayTarget, dayness - dt / 1.4);
    applyTime(smooth01(0, 1, dayness));
  }
  timeBtn.addEventListener("click", () => setTime(dayTarget > 0.5 ? "night" : "day"));
  {
    let saved = null;
    try { saved = localStorage.getItem("islandTime"); } catch (e) {}
    setTime(saved === "night" ? "night" : "day", true); // daylight unless the visitor chose night before
  }

  /* ---------- Movement ---------- */
  const keys = new Set();
  const MOVE_KEYS = ["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"];
  // face: optional point to turn toward on arrival (the landmark), so re-clicking never turns him around
  let moveTarget = null, faceTarget = null, lastDist = Infinity, stuckT = 0;
  function setMoveTarget(v, face = null) { moveTarget = v ? v.clone() : null; faceTarget = face; lastDist = Infinity; stuckT = 0; }

  function steer(dx, dz, distToTarget) {
    let sx = dx, sz = dz;
    for (const c of colliders) {
      const ox = c.x - pos.x, oz = c.z - pos.z;
      const ahead = ox * dx + oz * dz;
      if (ahead <= 0 || ahead > c.r + 1.6 || ahead > distToTarget) continue;
      const lat = ox * dz - oz * dx;
      const clearance = c.r + CHAR_R + 0.25;
      if (Math.abs(lat) >= clearance) continue;
      const k = ((clearance - Math.abs(lat)) / clearance) * 1.6, side = lat >= 0 ? 1 : -1;
      sx += side * -dz * k;
      sz += side * dx * k;
    }
    const l = Math.hypot(sx, sz) || 1;
    return [sx / l, sz / l];
  }

  function resolveCollisions() {
    for (const c of colliders) {
      const ox = pos.x - c.x, oz = pos.z - c.z, d = Math.hypot(ox, oz), min = c.r + CHAR_R;
      if (d >= min) continue;
      if (d < 1e-4) { pos.x += min; continue; }
      pos.x = c.x + (ox / d) * min;
      pos.z = c.z + (oz / d) * min;
    }
    const r = Math.hypot(pos.x, pos.z), maxR = ISLAND_R - 1.2;
    if (r > maxR) { pos.x *= maxR / r; pos.z *= maxR / r; }
  }

  let vel = 0;
  const heading = new THREE.Vector2(0, -1);
  function update(dt, t) {
    // Keys move relative to the screen. The basis is frozen while a key is held,
    // so the camera swinging round doesn't bend the path you're walking.
    let ix = 0, iy = 0;
    if (!panelOpen) {
      if (keys.has("a") || keys.has("arrowleft")) ix -= 1;
      if (keys.has("d") || keys.has("arrowright")) ix += 1;
      if (keys.has("w") || keys.has("arrowup")) iy += 1;
      if (keys.has("s") || keys.has("arrowdown")) iy -= 1;
    }
    if (!ix && !iy) basisAz = intro ? 0 : camAz;
    const bs = Math.sin(basisAz), bc = Math.cos(basisAz);
    let dx = bc * ix - bs * iy, dz = -bs * ix - bc * iy, want = 0;
    if (dx || dz) {
      moveTarget = null;
      faceTarget = null;
      const l = Math.hypot(dx, dz);
      heading.set(dx / l, dz / l);
      want = JOG;
    } else if (moveTarget) {
      const vx = moveTarget.x - pos.x, vz = moveTarget.z - pos.z, d = Math.hypot(vx, vz);
      if (d < 0.08) {
        moveTarget = null;
        vel = Math.min(vel, 0.4); // settle on the spot rather than drifting past it
      } else {
        [dx, dz] = steer(vx / d, vz / d, d);
        heading.set(dx, dz);
        want = Math.min(JOG, Math.sqrt(2 * DECEL * d) + 0.05); // ease into a stop on arrival
        if (d < lastDist - 0.02) { lastDist = d; stuckT = 0; } else if ((stuckT += dt) > 0.8) moveTarget = null;
      }
    }
    // Speed up and slow down instead of starting and stopping instantly
    vel += clamp(want - vel, -DECEL * dt, ACCEL * dt);
    const px = pos.x, pz = pos.z;
    if (vel > 0.001) {
      if (!helpEl.classList.contains("faded")) helpEl.classList.add("faded");
      pos.x += heading.x * vel * dt;
      pos.z += heading.y * vel * dt;
      yawTarget = Math.atan2(heading.x, heading.y);
    }
    // Once he has arrived at a landmark, turn to face it
    if (!moveTarget && faceTarget) yawTarget = Math.atan2(faceTarget.x - pos.x, faceTarget.z - pos.z);
    resolveCollisions();

    yaw += wrapAngle(yawTarget - yaw) * (1 - Math.exp(-dt * 10));
    avatar.group.rotation.y = yaw;
    // Animate from the distance actually covered, so the feet never slide when pushing against something
    const covered = dt > 0 ? Math.hypot(pos.x - px, pos.z - pz) / dt : 0;
    avatar.update(dt, t, covered, wave);
  }

  /* ---------- Camera ---------- */
  // The camera follows from behind at azimuth camAz (0 = looking north). When you arrive
  // at a landmark it swings round so you always see the landmark's front. zoom scales the
  // distance; close in, the camera drops to eye level and frames the whole figure.
  let camAz = 0, camAzTarget = 0, basisAz = 0, baseDist = 24.5, basePitch = 0.68, lookAhead = 0, viewShift = 0;
  let zoom = 1, zoomTarget = 1;
  const wrapAngle = (a) => ((a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  function updateOffset() {
    // Portrait screens see a narrow slice, so look down more steeply and a little ahead of the avatar
    const narrow = camera.aspect < 0.8;
    camera.fov = narrow ? 50 : 40;
    camera.updateProjectionMatrix();
    const h = narrow ? 24 : 15.5, d = narrow ? 17 : 19;
    baseDist = Math.hypot(h, d);
    basePitch = Math.atan2(h, d);
    lookAhead = narrow ? 3 : 0;
    // The opening close-up frames a little wider on portrait screens, so the waving hand stays in view
    if (intro === "pending" || intro === "hello") zoom = zoomTarget = narrow ? 0.12 : ZOOM_INTRO;
  }
  const desired = new THREE.Vector3(), focus = new THREE.Vector3();
  function updateCamera(dt, snap) {
    if (near && !intro) camAzTarget = near.az;
    const azRate = intro === "out" ? 1.4 : 2.2, zoomRate = intro === "out" ? 1.3 : 8;
    camAz += wrapAngle(camAzTarget - camAz) * (snap ? 1 : 1 - Math.exp(-dt * azRate));
    zoom += (zoomTarget - zoom) * (snap ? 1 : 1 - Math.exp(-dt * zoomRate));
    const far = smooth01(ZOOM_MIN, 0.65, zoom);
    const pitch = lerp(0.16, basePitch, far);
    const fy = lerp(lerp(1.62, 1.15, smooth01(ZOOM_INTRO, 0.16, zoom)), 1.0, smooth01(0.2, 0.65, zoom));
    const dist = baseDist * zoom, hd = Math.cos(pitch) * dist, ahead = lookAhead * far;
    desired.set(pos.x + Math.sin(camAz) * hd, fy + Math.sin(pitch) * dist, pos.z + Math.cos(camAz) * hd);
    focus.set(pos.x - Math.sin(camAz) * ahead, fy, pos.z - Math.cos(camAz) * ahead);
    const k = snap ? 1 : 1 - Math.exp(-dt * (intro ? 6 : 3));
    camera.position.lerp(desired, k);
    lookAt.lerp(focus, k);
    camera.lookAt(lookAt);
    fill.position.copy(camera.position).add(fill.target.position.copy(lookAt).sub(camera.position).cross(camera.up).setLength(4));
    fill.position.y += 3;
    fill.target.position.copy(lookAt);

    // With the panel open on a wide screen, shift the view so the avatar stays in the uncovered part
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const target = panelOpen && w > 900 ? panel.offsetWidth / 2 : 0;
    viewShift += (target - viewShift) * (snap ? 1 : 1 - Math.exp(-dt * 6));
    if (target === 0 && Math.abs(viewShift) < 0.5) {
      viewShift = 0;
      if (camera.view && camera.view.enabled) camera.clearViewOffset();
    } else camera.setViewOffset(w, h, viewShift, 0, w, h);
  }

  /* ---------- Intro: a close-up hello and a wave, then the camera pulls back ---------- */
  let intro = reduceMotion ? null : "pending", introT = 0, wave = 0;
  if (intro) { camAz = camAzTarget = Math.PI; zoom = zoomTarget = ZOOM_INTRO; }
  function beginIntro() { if (intro === "pending") { intro = "hello"; introT = 0; } }
  function endIntro() {
    if (intro !== "pending" && intro !== "hello") return;
    intro = "out";
    camAzTarget = 0;
    zoomTarget = 1;
    basisAz = 0;
  }
  function updateIntro(dt) {
    if (intro === "hello" && (introT += dt) > 2.8) endIntro();
    if (intro === "out" && Math.abs(zoom - zoomTarget) < 0.02 && Math.abs(wrapAngle(camAz - camAzTarget)) < 0.03) intro = null;
    const waving = intro === "hello" && introT > 0.35 && introT < 2.5;
    wave += ((waving ? 1 : 0) - wave) * (1 - Math.exp(-dt * 6));
    worldEl.classList.toggle("intro", intro === "pending" || intro === "hello");
  }

  /* ---------- Zoom: wheel, pinch, + and - keys, and the HUD buttons ---------- */
  function zoomBy(f) {
    endIntro();
    zoomTarget = clamp(zoomTarget * f, ZOOM_MIN, ZOOM_MAX);
  }
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); zoomBy(Math.exp(e.deltaY * 0.0015)); }, { passive: false });
  $("w-zoom-in").addEventListener("click", () => zoomBy(1 / 1.35));
  $("w-zoom-out").addEventListener("click", () => zoomBy(1.35));

  /* ---------- Pointer: click landmarks, tap ground to walk, pinch to zoom, hover tooltips ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const pointer = { x: 0, y: 0, mouse: false };
  const touches = new Map();
  let down = null, hoverRoot = null, pinch = null;
  function setRay(x, y) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
  }
  const spread = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  canvas.addEventListener("pointerdown", (e) => {
    endIntro();
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) { pinch = { d: spread(), z: zoomTarget }; down = null; }
    else if (touches.size === 1) down = { x: e.clientX, y: e.clientY };
  });
  const release = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("pointerup", (e) => {
    release(e);
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 8) return;
    setRay(e.clientX, e.clientY);
    const hit = ray.intersectObjects(pickables, false)[0];
    if (hit) {
      const t = hit.object.userData.target;
      const zt = zoneByKey[t.zone];
      setMoveTarget(zt?.standWorld, zt ? new THREE.Vector3(zt.cx, 0, zt.cz) : null);
      openPanel(t);
      return;
    }
    const p = new THREE.Vector3();
    if (ray.ray.intersectPlane(ground, p) && Math.hypot(p.x, p.z) < ISLAND_R - 1) {
      setMoveTarget(p);
      marker.position.set(p.x, 0.07, p.z);
      markerT = 1;
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.mouse = e.pointerType === "mouse";
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && touches.size === 2) zoomTarget = clamp((pinch.z * pinch.d) / spread(), ZOOM_MIN, ZOOM_MAX);
  });
  canvas.addEventListener("pointerleave", () => { pointer.mouse = false; });

  function updateHover(dt) {
    let target = null;
    if (pointer.mouse && !panelOpen) {
      setRay(pointer.x, pointer.y);
      const hit = ray.intersectObjects(pickables, false)[0];
      target = hit ? hit.object.userData.target : null;
    }
    hoverRoot = target ? target.root : null;
    canvas.style.cursor = target ? "pointer" : "";
    if (target) {
      tooltip.hidden = false;
      tooltip.textContent = target.tip || target.title;
      tooltip.style.transform = `translate(${pointer.x + 14}px, ${pointer.y + 16}px)`;
    } else tooltip.hidden = true;
    const k = 1 - Math.exp(-dt * 12);
    for (const r of roots) {
      const s = r.userData.baseScale * (r === hoverRoot ? 1.05 : 1);
      r.scale.setScalar(r.scale.x + (s - r.scale.x) * k);
    }
  }

  /* ---------- Labels and proximity prompt ---------- */
  const v = new THREE.Vector3();
  let near = null;
  function updateLabels() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    // Off-screen landmarks sit on the screen edge in the direction you'd walk to reach them
    const padX = 70, minY = 80, maxY = h - 96;
    const s = Math.sin(camAz), c = Math.cos(camAz), cx = w / 2, cy = (minY + maxY) / 2;
    for (const z of ZONES) {
      v.copy(z.anchor).project(camera);
      let x = (v.x * 0.5 + 0.5) * w, y = (-v.y * 0.5 + 0.5) * h;
      const off = v.z > 1 || x < padX || x > w - padX || y < minY || y > maxY + 40;
      if (off) {
        const dx = z.anchor.x - pos.x, dz = z.anchor.z - pos.z;
        let ux = dx * c - dz * s, uy = dx * s + dz * c; // screen right, screen down
        const l = Math.hypot(ux, uy) || 1;
        ux /= l; uy /= l;
        const tx = ux > 0 ? (w - padX - cx) / ux : ux < 0 ? (padX - cx) / ux : Infinity;
        const ty = uy > 0 ? (maxY - cy) / uy : uy < 0 ? (minY - cy) / uy : Infinity;
        const t = Math.min(tx, ty);
        x = cx + ux * t;
        y = cy + uy * t;
        z.arrow.style.transform = `rotate(${Math.atan2(ux, -uy)}rad)`;
      }
      z.label.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, ${off ? "-50%" : "-100%"})`;
      z.label.classList.toggle("edge", off);
    }
    let best = null, bestD = 3.2;
    for (const z of ZONES) {
      const d = Math.hypot(pos.x - z.standWorld.x, pos.z - z.standWorld.z);
      if (d < bestD) { bestD = d; best = z; }
    }
    if (best !== near) {
      if (near) near.label.classList.remove("near");
      near = best;
      if (near) {
        near.label.classList.add("near");
        promptBtn.innerHTML = `Open ${near.title}${coarse ? "" : " <kbd>E</kbd>"}`;
      }
    }
    promptBtn.hidden = !near || panelOpen;
  }
  promptBtn.addEventListener("click", () => { if (near) openPanel(near.target); });

  /* ---------- Panel ---------- */
  let panelOpen = false, lastFocus = null, currentTarget = null;
  function openPanel(t) {
    const node = t.content();
    if (!node) return;
    endIntro();
    panelBody.replaceChildren(node);
    panelBody.scrollTop = 0;
    panelTitle.textContent = t.title;
    if (!panelOpen) lastFocus = document.activeElement;
    panel.classList.add("open");
    panel.setAttribute("aria-hidden", "false");
    panelOpen = true;
    currentTarget = t;
    keys.clear();
    panelClose.focus({ preventScroll: true });
    if (t.hash) history.replaceState(null, "", t.hash);
  }
  function closePanel(restoreFocus = true) {
    if (!panelOpen) return;
    panel.classList.remove("open");
    panel.setAttribute("aria-hidden", "true");
    panelOpen = false;
    currentTarget = null;
    history.replaceState(null, "", location.pathname + location.search);
    if (!restoreFocus) return;
    if (lastFocus && document.contains(lastFocus) && lastFocus !== document.body) lastFocus.focus({ preventScroll: true });
    else canvas.focus({ preventScroll: true });
  }
  function openZone(key) {
    const z = zoneByKey[key];
    if (!z) return;
    setMoveTarget(z.standWorld, new THREE.Vector3(z.cx, 0, z.cz));
    openPanel(z.target);
  }
  panelClose.addEventListener("click", () => closePanel());
  panelBody.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#"]');
    const key = a && HASH_TO_ZONE[a.getAttribute("href")];
    if (key) { e.preventDefault(); openZone(key); }
  });
  brand.addEventListener("click", (e) => { e.preventDefault(); openZone("about"); });

  /* ---------- Keyboard ---------- */
  let active = false;
  // Capture phase, so the lightbox's own Escape handler hasn't closed it yet when this runs
  document.addEventListener("keydown", (e) => {
    if (!active) return;
    if (e.key === "Escape" && panelOpen && !lightbox.classList.contains("open")) { closePanel(); return; }
    if (panelOpen || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest && e.target.closest("input, textarea, select, [contenteditable]")) return;
    const k = e.key.toLowerCase();
    if (MOVE_KEYS.includes(k)) { endIntro(); keys.add(k); e.preventDefault(); }
    else if (k === "e" && near) { e.preventDefault(); openPanel(near.target); }
    else if (k === "+" || k === "=") { e.preventDefault(); zoomBy(1 / 1.2); }
    else if (k === "-" || k === "_") { e.preventDefault(); zoomBy(1.2); }
  }, true);
  document.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));
  window.addEventListener("blur", () => keys.clear());

  /* ---------- Loop ---------- */
  const clock = new THREE.Clock();
  let elapsed = 0, first = true;
  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    elapsed += dt;
    updateIntro(dt);
    update(dt, elapsed);
    for (const fn of animators) fn(elapsed, dt);
    if (markerT > 0) {
      markerT = Math.max(0, markerT - dt * 1.4);
      marker.material.opacity = markerT;
      marker.scale.setScalar(1 + (1 - markerT) * 0.8);
    }
    updateCamera(dt, first);
    first = false;
    updateTime(dt);
    if (!reduceMotion) wind.value = elapsed;
    sky.position.copy(camera.position); // the sky dome always surrounds the camera
    updateHover(dt);
    updateLabels();
    renderer.render(scene, camera);
  }
  function resize() {
    const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    updateOffset();
  }
  window.addEventListener("resize", () => { if (active) resize(); });

  return {
    resume() {
      if (active) return;
      active = true;
      resize();
      clock.getDelta();
      renderer.setAnimationLoop(frame);
    },
    pause() {
      if (!active) return;
      active = false;
      renderer.setAnimationLoop(null);
      closePanel(false);
      keys.clear();
    },
    openZone,
    currentHash: () => (currentTarget ? currentTarget.hash : ""),
  };
}
