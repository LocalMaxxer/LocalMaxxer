## A complete example for the request "where does a rainbow come from", 15 seconds, wide
The brief:
STORY: A boy waits under his umbrella. The rain stops, a rainbow appears, he points at it. We fly into one raindrop and see what the light does there. Back outside he knows the secret and cheers with his puppy.
STYLE AND LIGHT: friendly picture book of nature. Grey rain light first, then morning sun from the top left. The explanation happens inside one big simple picture with only three short labels, one after the other.
PALETTE: sky #5fb0ec, meadow #6cab4f, far mountains #7fa6c9, drop blue #78c8f0, seven rainbow colors as the accent, dark blue #1f3f78 for the three labels, the boy's yellow shirt #ffd23c.
SHOT 1, 0.0 to 4.6, meadow: backdrop overcast, fades to backdrop morning with the sun at 0.12 W, 0.20 H and three birds. Own drawing: a rainbow of seven arcs over the mountains, it grows from the left. ridge mountains #7fa6c9 at 0.66 H, ridge hills #8cc48a at 0.70 H, ridge forest #5fa56a at 0.74 H. floor grass with a path and 34 flowers. tree oak right, 0.66 H tall, tree birch left. bush with flowers. character boy, 0.52 H tall, feet at 0.95 H, at 0.36 W. He holds a red umbrella until the rain stops. rain with 190 drops that stops at 3.0.
SHOT 2, 4.6 to 10.6, inside a drop: gradient of light blues, ridge hills at the bottom, 26 small drops falling slowly. Own drawing: one drop, radius 0.33 H, in the middle, a glassy ball with highlights. Own drawing: a white beam from the top left hits it at 5.8, splits into seven colors that cross the drop, bounce off the back at 7.2 and leave to the lower left at 8.0, spread wide. Labels in the same order: "Sunlight" 5.5, "It bends and splits" 6.5, "It bounces back" 7.6.
SHOT 3, 10.6 to 15.0: the meadow again, full rainbow. The boy cheers, a puppy runs in and sits down next to him.
ACTION: 0.0 he looks up, bored. 2.0 to 3.0 it clears up. 2.6 surprised, 2.7 points at the rainbow, 3.4 excited. 11.1 cheers. 12.0 the puppy sits.
CAMERA: slow push in on every shot, a fast zoom into the drop. SOUND: chill music, rain until 3.4, a chime for the rainbow, whoosh into the drop, magic for the light, pops for the labels, success at the end.
The script:
const video = { width: 1920, height: 1080, fps: 30, duration: 15, background: "#8fd0f2" };
const audio = { music: { style: "chill", energy: 0.55 }, sfx: [[0, "rain", { dur: 3.4, volume: 0.25 }], [3.0, "chime", { volume: 0.4 }], [4.6, "whoosh", { volume: 0.4 }], [5.6, "magic", { volume: 0.3 }], [7.2, "pop"], [8.6, "pop", { pitch: 3 }], [10.6, "whoosh", { volume: 0.35 }], [12.4, "success", { volume: 0.4 }]] };
const BOW = ["#ff4d4d", "#ff9a3c", "#ffe14d", "#4fd06a", "#45b6ff", "#5a6bff", "#a05aff"];
const TEO = { age: "kid", hairStyle: "curly", hair: "#2b1d18", skin: "#a86b45", outfit: "tee", top: "#ffd23c", pants: "#3f6fb0", shoes: "#c8553d" };

function rainbow(ctx, x, y, r, k, a) {
  if (k <= 0) return;
  ctx.save();
  ctx.globalAlpha *= a;
  ctx.lineCap = "butt";
  BOW.forEach((c, i) => {
    ctx.beginPath();
    ctx.arc(x, y, r - i * r * 0.03, Math.PI, Math.PI + Math.PI * clamp(k, 0, 1));
    ctx.strokeStyle = c;
    ctx.lineWidth = r * 0.034;
    ctx.stroke();
  });
  ctx.restore();
}

function dropShape(ctx, x, y, r, t) {
  const w = 1 + Math.sin(t * 2.2) * 0.012;
  halo(ctx, x, y, r * 1.7, "#bfeaff", 0.35);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w, 1 / w);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  const g = ctx.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r);
  g.addColorStop(0, "rgba(225,248,255,0.75)");
  g.addColorStop(0.7, "rgba(120,200,240,0.5)");
  g.addColorStop(1, "rgba(40,120,200,0.75)");
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = r * 0.025;
  ctx.strokeStyle = "rgba(255,255,255,0.85)";
  ctx.stroke();
  ellipse(ctx, -r * 0.45, -r * 0.55, r * 0.22, r * 0.1, "rgba(255,255,255,0.9)", -0.7);
  ellipse(ctx, r * 0.42, r * 0.62, r * 0.26, r * 0.06, "rgba(255,255,255,0.35)", -0.6);
  ctx.restore();
}

function beam(ctx, x1, y1, x2, y2, w, color, k, a) {
  if (k <= 0) return;
  const ex = lerp(x1, x2, k), ey = lerp(y1, y2, k);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  line(ctx, x1, y1, ex, ey, rgbaOf(color, 0.3 * a), w * 3);
  ctx.restore();
  line(ctx, x1, y1, ex, ey, rgbaOf(color, a), w);
}

function label(ctx, str, x, y, tx, ty, k, H) {
  if (k <= 0) return;
  line(ctx, x, y, lerp(x, tx, ease(k)), lerp(y, ty, ease(k)), "#ffffff", H * 0.004);
  circle(ctx, lerp(x, tx, ease(k)), lerp(y, ty, ease(k)), H * 0.009, "#ffffff");
  at(ctx, x, y, 0, easeBack(k), () => signboard(ctx, 0, 0, H * 0.05 * str.length * 0.62 + H * 0.06, H * 0.088, str, { color: "#ffffff", textColor: "#1f3f78", font: "display", size: 0.5 }));
}

function meadow(ctx, t, W, H, bow, wet) {
  backdrop(ctx, W, H, t, { time: wet > 0.5 ? "overcast" : "morning", horizon: 0.72, sun: wet > 0.5 ? false : [0.12, 0.2], clouds: 5, birds: wet > 0.5 ? 0 : 3 });
  rainbow(ctx, W * 0.58, H * 0.9, H * 0.64, bow, 0.78);
  ridge(ctx, W, H, 0.66, { kind: "mountains", color: "#7fa6c9", height: 0.24, mist: 0.5 });
  ridge(ctx, W, H, 0.7, { kind: "hills", color: "#8cc48a", height: 0.13, mist: 0.35 });
  ridge(ctx, W, H, 0.74, { kind: "forest", color: "#5fa56a", height: 0.12, mist: 0.2 });
  floor(ctx, W, H, 0.74, { kind: "grass", path: true, flowers: 34, t });
  tree(ctx, W * 0.9, H * 0.86, H * 0.66, t, { kind: "oak" });
  tree(ctx, W * 0.05, H * 0.82, H * 0.46, t, { kind: "birch" });
  bush(ctx, W * 0.72, H * 0.86, H * 0.3, t, { flowers: true });
}

function afterRain(ctx, t, k, W, H) {
  const clear = seg(t, 2.0, 3.0);
  camera(ctx, W, H, { x: lerp(W * 0.48, W * 0.52, k), y: H * 0.52, zoom: lerp(1.03, 1.1, ease(k)), t }, () => {
    meadow(ctx, t, W, H, 0, 1);
    if (clear > 0) {
      ctx.save();
      ctx.globalAlpha *= ease(clear);
      meadow(ctx, t, W, H, easeOut(seg(t, 2.6, 4.2)), 0);
      ctx.restore();
    }
    character(ctx, W * 0.36, H * 0.95, H * 0.52, { ...TEO, t, facing: 0, umbrella: clear < 1 ? "#e8364a" : undefined, pose: [[0, "stand"], [2.7, "point"]], point: [W * 0.55, H * 0.2], mood: [[0, "neutral"], [2.6, "surprised"], [3.4, "excited"]], look: [0.7, -0.8] });
  });
  if (clear < 1) rain(ctx, W, H, t, Math.round(190 * (1 - clear)));
}

function insideDrop(ctx, t, k, W, H) {
  const X = W * 0.52, Y = H * 0.52, R = H * 0.33;
  camera(ctx, W, H, { x: W * 0.51, y: H * 0.51, zoom: key(t, [[0, 1.3, "out"], [0.6, 1.02, "out"], [6, 1.08]]), t }, () => {
    backdrop(ctx, W, H, t, { colors: ["#2b6fb8", "#5aa9dd", "#a9dcf2"], clouds: 0, stars: 0, sun: false });
    ridge(ctx, W, H, 1.0, { kind: "hills", color: "#3f86b8", height: 0.2, mist: 0.3 });
    for (let i = 0; i < 26; i++) {
      const px = rand(i * 3.1) * W, py = (rand(i * 5.3) * H * 1.2 + t * H * (0.05 + rand(i) * 0.08)) % (H * 1.2) - H * 0.1, r = H * (0.008 + rand(i * 7) * 0.024);
      circle(ctx, px, py, r, "rgba(220,244,255,0.4)");
      circle(ctx, px - r * 0.3, py - r * 0.35, r * 0.28, "rgba(255,255,255,0.85)");
    }
    dropShape(ctx, X, Y, R, t);
    const inX = X - R * 0.86, inY = Y - R * 0.5, bx = X + R * 0.93, by = Y - R * 0.12, ox = X - R * 0.62, oy = Y + R * 0.78;
    halo(ctx, 0, H * 0.13, H * 0.5, "#fff0b0", 0.6);
    beam(ctx, 0, H * 0.13, inX, inY, H * 0.022, "#ffffff", easeOut(seg(t, 0.5, 1.2)), 1);
    BOW.forEach((c, i) => {
      const f = (i - 3) * R * 0.045, s = (i - 3) * H * 0.055;
      beam(ctx, inX, inY, bx, by + f, H * 0.007, c, ease(seg(t, 1.2, 2.0)), 1);
      beam(ctx, bx, by + f, ox - f, oy + f * 0.6, H * 0.008, c, ease(seg(t, 2.6, 3.4)), 1);
      beam(ctx, ox - f, oy + f * 0.6, W * 0.06, H * 0.86 + s, H * 0.012, c, ease(seg(t, 3.4, 4.4)), 1);
    });
    if (t > 1.2) sparkle(ctx, inX, inY, H * 0.05, t);
    if (t > 2.6) sparkle(ctx, bx, by, H * 0.05, t + 1);
  });
  label(ctx, "Sunlight", W * 0.2, H * 0.44, W * 0.17, H * 0.21, seg(t, 0.9, 1.4), H);
  label(ctx, "It bends and splits", W * 0.56, H * 0.1, W * 0.41, H * 0.34, seg(t, 1.9, 2.4), H);
  label(ctx, "It bounces back", W * 0.82, H * 0.28, W * 0.71, H * 0.46, seg(t, 3.0, 3.5), H);
}

function finale(ctx, t, k, W, H) {
  camera(ctx, W, H, { x: W * 0.51, y: H * 0.52, zoom: lerp(1.12, 1.02, ease(k)), t }, () => {
    meadow(ctx, t + 9, W, H, 1, 0);
    character(ctx, W * 0.34, H * 0.95, H * 0.52, { ...TEO, t, pose: [[0, "stand"], [0.5, "cheer"]], mood: "laugh" });
    animal(ctx, "puppy", key(t, [[0, W * 0.75], [1.4, W * 0.56, "out"]]), H * 0.95, H * 0.2, { t, facing: -1, pose: t < 1.4 ? "run" : "sit", mood: "happy" });
    beams(ctx, W, H, t, { from: [0.1, 0.15], alpha: 0.12 });
  });
}

function draw(ctx, t, W, H) {
  shots(ctx, t, W, H, [[4.6, afterRain], [6, insideDrop, "zoom"], [4.4, finale, "circle"]]);
  grade(ctx, W, H, t, { vignette: 0.25 });
}
