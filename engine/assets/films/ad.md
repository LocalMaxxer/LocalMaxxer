## A complete example for the request "ad for a lemonade called Sunny", 8 seconds, vertical
The brief:
STORY: It is far too hot, Mia melts in the sun. A cold bottle of Sunny slams down in a burst of lemon. One more cut and she cheers next to it. Problem, product, joy.
STYLE AND LIGHT: bright summer pop, everything lit from the glowing sun behind the bottle. Shadows are warm brown, never grey.
PALETTE: sky gold #ffe27a to orange #f47b2a, lemon #ffd23c, deep orange #e8791e, cream label #fff6dc, bottle cap green #3f9a5a, her teal shirt #2f9c95 as the contrast.
SHOT 1, 0.0 to 2.4, heat: backdrop golden with a huge sun at 0.50 W, 0.25 H. ridge city #d98a5a at 0.60 H, ridge forest #b98a3e at 0.64 H. floor sand from 0.64 H. tree palm at 0.13 W, 0.50 H tall. prop bench at 0.80 W. character Mia 0.50 H tall, feet at 0.90 H. beams from the sun. dust.
SHOT 2, 2.4 to 5.6, the product: gradient yellow to orange with 18 slowly turning rays and a halo behind the bottle. floor wood #e09a4e from 0.80 H. product bottle, 0.33 W wide, stands at 0.86 H in the middle, lemon yellow with a cream label "Sunny" and a green cap, it fills up while it lands. Own drawing: 30 drops splash up when it lands. Five lemon slices pop up around it. No writing, the name on the label says it all.
SHOT 3, 5.6 to 8.0, the end card: the same rays, floor from 0.70 H, product bottle 0.30 W wide on the left, it stands at 0.75 H, Mia cheering on the right, 0.50 H tall, feet at 0.77 H. The name "Sunny" appears once, at the bottom, 0.84 H.
ACTION: 0.0 she stands limp, 0.8 hand to her forehead, 1.9 looks up surprised. 2.4 the bottle drops in with a flash and a shake, settles with an overshoot. 3.3 to 4.1 the slices pop one after the other. 5.6 whip cut, she cheers, the name appears softly at the bottom.
CAMERA: slow push in, shake on the landing. SOUND: upbeat music with the drop at 2.4, splash and impact, three pops, a whoosh, a chime.
The script:
const video = { width: 1080, height: 1920, fps: 30, duration: 8, background: "#ff9a3c" };
const audio = { music: { style: "upbeat", energy: 0.9, drop: 2.4 }, sfx: [[0.2, "wind", { dur: 2, volume: 0.2 }], [2.4, "splash"], [2.45, "impact", { volume: 0.4 }], [3.4, "pop"], [3.7, "pop", { pitch: 3 }], [4.0, "pop", { pitch: 5 }], [5.6, "whoosh", { volume: 0.4 }], [6.0, "chime"]] };
const LEMON = "#ffd23c", DEEP = "#e8791e", CREAM = "#fff6dc", LEAF = "#3f9a5a";
const SUNNY = { color: LEMON, second: CREAM, label: "Sunny", textColor: DEEP, cap: LEAF };
const MIA = { hairStyle: "ponytail", hair: "#7a3b22", outfit: "tee", top: "#2f9c95", pants: "#f4ead6", shoes: "#c8553d" };

function slice(ctx, x, y, r, a) {
  at(ctx, x, y, a, 1, () => {
    circle(ctx, r * 0.06, r * 0.08, r, "rgba(120,40,10,0.22)");
    circle(ctx, 0, 0, r, shade(LEMON, -0.12));
    circle(ctx, 0, 0, r * 0.93, "#fff3b8");
    for (let i = 0; i < 8; i++) {
      const p = (i / 8) * Math.PI * 2, q = p + Math.PI / 4 - 0.1;
      ctx.beginPath();
      ctx.moveTo(Math.cos((p + q) / 2) * r * 0.12, Math.sin((p + q) / 2) * r * 0.12);
      ctx.lineTo(Math.cos(p + 0.05) * r * 0.78, Math.sin(p + 0.05) * r * 0.78);
      ctx.quadraticCurveTo(Math.cos((p + q) / 2) * r * 0.94, Math.sin((p + q) / 2) * r * 0.94, Math.cos(q) * r * 0.78, Math.sin(q) * r * 0.78);
      ctx.closePath();
      ctx.fillStyle = i % 2 ? LEMON : shade(LEMON, 0.12);
      ctx.fill();
    }
    ellipse(ctx, -r * 0.35, -r * 0.4, r * 0.26, r * 0.1, "rgba(255,255,255,0.6)", -0.7);
  });
}

function rays(ctx, W, H, t, x, y) {
  gradient(ctx, W, H, ["#ffe27a", "#ffb23e", "#f47b2a"], 90);
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + t * 0.12, w = Math.PI / 36;
    polygon(ctx, [[x, y], [x + Math.cos(a - w) * H * 1.3, y + Math.sin(a - w) * H * 1.3], [x + Math.cos(a + w) * H * 1.3, y + Math.sin(a + w) * H * 1.3]], "rgba(255,246,200,0.2)");
  }
  halo(ctx, x, y, W * 0.85, "#fff3b0", 0.6);
}

function splashAt(ctx, x, y, s, k) {
  if (k <= 0 || k >= 1) return;
  for (let i = 0; i < 30; i++) {
    const a = -Math.PI / 2 + (rand(i * 3.1) - 0.5) * 2.7, v = 0.45 + rand(i * 5.7) * 0.75;
    const px = x + Math.cos(a) * s * v * easeOut(k), py = y + Math.sin(a) * s * v * easeOut(k) + k * k * s * 0.8;
    const r = s * (0.018 + rand(i) * 0.035) * (1 - k * 0.6);
    ellipse(ctx, px, py, r, r * 1.35, i % 3 ? LEMON : "#fff3a8", a + 1.57);
    circle(ctx, px - r * 0.3, py - r * 0.4, r * 0.28, "rgba(255,255,255,0.85)");
  }
}

function heat(ctx, t, k, W, H) {
  camera(ctx, W, H, { x: W * 0.52, y: H * 0.56, zoom: lerp(1.04, 1.12, ease(k)), t }, () => {
    backdrop(ctx, W, H, t, { time: "golden", horizon: 0.62, sun: [0.5, 0.25], size: 0.13, clouds: 3 });
    ridge(ctx, W, H, 0.6, { kind: "city", color: "#d98a5a", height: 0.26, mist: 0.5 });
    ridge(ctx, W, H, 0.64, { kind: "forest", color: "#b98a3e", height: 0.09, mist: 0.3 });
    floor(ctx, W, H, 0.64, { kind: "sand", color: "#f3c77e" });
    tree(ctx, W * 0.13, H * 0.78, H * 0.5, t, { kind: "palm" });
    prop(ctx, "bench", W * 0.8, H * 0.79, H * 0.12, { t });
    character(ctx, W * 0.52, H * 0.9, H * 0.5, { ...MIA, t, pose: [[0, "stand"], [0.8, "facepalm"], [1.9, "stand"]], mood: [[0, "sleepy"], [0.8, "sad"], [1.9, "surprised"]], look: [0, -0.7] });
    beams(ctx, W, H, t, { from: [0.5, 0.24], alpha: 0.12, count: 7, spread: 2.4 });
  });
}

function hero(ctx, t, k, W, H) {
  camera(ctx, W, H, { x: W / 2, y: H * 0.52, zoom: key(t, [[0, 1.12], [0.3, 1], [3.2, 1.06]]), shake: 0.7 * (1 - seg(t, 0, 0.4)), t }, () => {
    rays(ctx, W, H, t, W / 2, H * 0.48);
    floor(ctx, W, H, 0.8, { kind: "wood", color: "#e09a4e" });
    splashAt(ctx, W / 2, H * 0.62, W * 0.62, seg(t, 0, 1.1));
    for (let i = 0; i < 5; i++) {
      const born = 0.9 + i * 0.16, s = easeBack(seg(t, born, born + 0.4));
      const a = -1.9 + i * 0.95 + Math.sin(t * 0.9 + i) * 0.06;
      if (s > 0) slice(ctx, W / 2 + Math.cos(a - 0.6) * W * 0.38, H * 0.47 + Math.sin(a - 0.6) * H * 0.2 + Math.sin(t * 1.7 + i) * 12, W * 0.085 * s, t * 0.7 + i);
    }
    const drop = easeBack(seg(t, -0.1, 0.35));
    product(ctx, "bottle", W / 2, H * lerp(0.4, 0.86, drop), W * 0.33, t, { ...SUNNY, fill: lerp(0.2, 1, easeOut(seg(t, 0.1, 1.0))) });
  });
}

function end(ctx, t, k, W, H) {
  rays(ctx, W, H, t + 3, W / 2, H * 0.4);
  floor(ctx, W, H, 0.7, { kind: "wood", color: "#e09a4e" });
  product(ctx, "bottle", W * 0.25, H * 0.75, W * 0.3, t, SUNNY);
  character(ctx, W * 0.67, H * 0.77, H * 0.5, { ...MIA, t, pose: [[0, "stand"], [0.3, "cheer"]], mood: "laugh" });
  title(ctx, "Sunny", W / 2, H * 0.84, { size: H * 0.065, k: seg(t, 0.35, 1.0) });
  slice(ctx, W * 0.12, H * 0.1, W * 0.09, t);
  slice(ctx, W * 0.89, H * 0.33, W * 0.07, -t);
}

function draw(ctx, t, W, H) {
  shots(ctx, t, W, H, [[2.4, heat], [3.2, hero, "flash"], [2.4, end, "whip"]]);
  dust(ctx, W, H, t, { color: "#fff3b0", count: 26 });
  grade(ctx, W, H, t, { vignette: 0.25 });
}
