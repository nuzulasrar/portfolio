// Theme toggle: starts dark (set on <html>); a saved choice is applied by the inline script in <head>
(function () {
  const root = document.documentElement;
  const btn = document.getElementById("theme-toggle");

  btn.addEventListener("click", () => {
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch (e) {}
  });
})();

// Mobile menu
(function () {
  const btn = document.getElementById("menu-toggle");
  const links = document.getElementById("nav-links");
  btn.addEventListener("click", () => {
    const open = links.classList.toggle("open");
    btn.setAttribute("aria-expanded", String(open));
  });
  links.addEventListener("click", (e) => {
    if (e.target.tagName === "A") {
      links.classList.remove("open");
      btn.setAttribute("aria-expanded", "false");
    }
  });
})();

// Lightbox: every .shot button opens its image; arrows move within the same group
(function () {
  const box = document.getElementById("lightbox");
  const img = box.querySelector("img");
  const caption = box.querySelector(".lb-caption");
  let group = [];
  let index = 0;
  let lastFocus = null;

  function show(i) {
    index = (i + group.length) % group.length;
    const el = group[index].querySelector("img");
    img.src = el.currentSrc || el.src;
    img.alt = el.alt;
    caption.textContent = `${el.alt}  ·  ${index + 1} / ${group.length}`;
    const multi = group.length > 1;
    box.querySelector(".lb-prev").hidden = !multi;
    box.querySelector(".lb-next").hidden = !multi;
  }

  function open(shot) {
    const container = shot.closest("[data-gallery]");
    group = container ? [...container.querySelectorAll(".shot")] : [shot];
    lastFocus = shot;
    show(group.indexOf(shot));
    box.classList.add("open");
    document.body.style.overflow = "hidden";
    box.querySelector(".lb-close").focus();
  }

  function close() {
    box.classList.remove("open");
    document.body.style.overflow = "";
    img.src = "";
    if (lastFocus) lastFocus.focus();
  }

  document.addEventListener("click", (e) => {
    const shot = e.target.closest(".shot");
    if (shot) open(shot);
  });
  box.querySelector(".lb-close").addEventListener("click", close);
  box.querySelector(".lb-prev").addEventListener("click", () => show(index - 1));
  box.querySelector(".lb-next").addEventListener("click", () => show(index + 1));
  box.addEventListener("click", (e) => { if (e.target === box) close(); });
  document.addEventListener("keydown", (e) => {
    if (!box.classList.contains("open")) return;
    if (e.key === "Escape") close();
    if (e.key === "ArrowLeft") show(index - 1);
    if (e.key === "ArrowRight") show(index + 1);
  });
})();

// Tile glow: tracks the pointer so the accent glow sits under the cursor
(function () {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const sel = ".tile, .project, .mini, .role, .skill-card, .notes, .card, .edu, .now-card";
  document.addEventListener("pointermove", (e) => {
    const tile = e.target.closest && e.target.closest(sel);
    if (!tile) return;
    const r = tile.getBoundingClientRect();
    tile.style.setProperty("--mx", `${e.clientX - r.left}px`);
    tile.style.setProperty("--my", `${e.clientY - r.top}px`);
  }, { passive: true });
})();

// Local time in Kuala Lumpur
(function () {
  const el = document.getElementById("kl-time");
  if (!el) return;
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hour12: false });
  const tick = () => { el.textContent = fmt.format(new Date()); };
  tick();
  setInterval(tick, 15000);
})();

document.getElementById("year").textContent = new Date().getFullYear();

// View switch: 3D island (default) or the classic page. <head> picks the starting view.
(function () {
  const root = document.documentElement;
  let world = null;
  const save = (v) => { try { localStorage.setItem("view", v); } catch (e) {} };

  async function show3D(hash) {
    root.dataset.view = "3d";
    try {
      world = world || await import("./world.js"); // resolved relative to this script
      world.start();
      if (hash) world.openHash(hash);
    } catch (err) {
      console.error("The 3D island could not load, showing the classic page instead.", err);
      root.dataset.view = "classic";
    }
  }
  function showClassic() {
    const hash = world ? world.currentHash() : "";
    if (world) world.stop();
    root.dataset.view = "classic";
    const target = hash && document.querySelector(hash);
    if (target) target.scrollIntoView(); else window.scrollTo(0, 0);
  }

  document.getElementById("to-world").addEventListener("click", () => { save("3d"); show3D(); });
  document.getElementById("to-classic").addEventListener("click", () => { save("classic"); showClassic(); });
  if (root.dataset.view === "3d") show3D(location.hash);
})();

