## A complete example for the request "a fox delivers a letter in the snow", 8 seconds, vertical
The brief:
STORY: A fox carries one glowing red letter through a snowy forest at night to a cabin, puts it at the door, steps back, sits down, and the window lights up for him.
STYLE AND LIGHT: flat storybook film with soft light. Cold moonlight from the top left, then warm window light (#ffc36b). Shadows are blue, never black.
PALETTE: sky #10204f to #5a86c2, far trees #3f69ad, near trees #25584f, snow #f4f8ff with shadow #a9c4ee, cabin wood #7a4636, warm light #ffc36b, fox orange, accent #e8364a only for the letter.
SHOT 1, 0.0 to 4.6, forest: backdrop night, big moon at 0.24 W, 0.15 H, three clouds. ridge mountains #5f86c4, foot at 0.62 H, hazy. ridge pines #3f69ad at 0.66 H, ridge pines #294f8e at 0.70 H. floor snow from 0.72 H with a path. tree pine with snow at 0.90 W (0.52 H tall) and at 0.10 W (0.44 H). rock with snow at 0.80 W. Own drawing: paw prints that appear behind him. animal fox 0.20 H tall, feet at 0.872 H. Own drawing: the letter in his mouth. In front: snow with 110 flakes, foliage pine in the top right corner.
SHOT 2, 4.6 to 8.0, cabin: backdrop night, moon at 0.20 W. wall planks #7a4636 over the full width from 0.24 H. Own drawing: thick snow on the roof edge and 13 icicles. pane at 0.09 W, 0.37 H, 0.34 W x 0.20 H with red curtains, dark at first, lit from 6.4. door #a5563a at 0.725 W, 0.33 W wide, 0.42 H high. Own drawing: a wreath with six white berries on the door. floor snow from 0.78 H. A wooden step with snow. bush in frosty blue at the right edge. animal fox. In front: snow, warm dust once the light is on.
CAST: animal fox, always the same size. Letter: red envelope 0.12 W wide, cream seal with a heart, glows softly.
ACTION: 0.0 to 3.4 trots in to 0.5 W. 3.4 stops, a puff of snow, looks surprised. 4.6 cut. 4.8 to 5.4 lays the letter on the step. 5.6 to 6.2 steps back. 6.2 sits. 6.4 the window flickers twice and glows, light falls over the snow. 6.7 he smiles.
CAMERA: drifts with the fox, zoom 1.03 to 1.10; shot 2 slow push in 1.0 to 1.1. SOUND: calm music, wind, a soft thud, a chime when the light goes on.
The script:
const video = { width: 1080, height: 1920, fps: 30, duration: 8, background: "#0f1e46" };
const audio = { music: { style: "chill", energy: 0.4 }, sfx: [[0, "wind", { dur: 8, volume: 0.25 }], [3.4, "swipe", { volume: 0.3 }], [5.4, "thud", { volume: 0.25 }], [6.4, "chime", { volume: 0.5 }]] };
const RED = "#e8364a", WARM = "#ffc36b", ICE = "#f4f8ff";

function letter(ctx, x, y, w, t) {
  halo(ctx, x, y, w * 1.6, "#ff6a7a", 0.45 + 0.1 * Math.sin(t * 3));
  at(ctx, x, y, -0.12 + Math.sin(t * 5) * 0.03, 1, () => {
    rect(ctx, -w / 2 + 6, -w * 0.32 + 8, w, w * 0.64, "rgba(20,10,40,0.35)", w * 0.06);
    rect(ctx, -w / 2, -w * 0.32, w, w * 0.64, RED, w * 0.06);
    polygon(ctx, [[-w / 2, w * 0.32], [0, -w * 0.02], [w / 2, w * 0.32]], shade(RED, -0.12));
    polygon(ctx, [[-w / 2, -w * 0.32], [0, w * 0.1], [w / 2, -w * 0.32]], shade(RED, 0.14));
    circle(ctx, 0, w * 0.07, w * 0.1, "#fff1dc");
    heart(ctx, 0, w * 0.075, w * 0.11, RED);
  });
}

function pawPrints(ctx, t, W, H) {
  for (let i = 0; i < 20; i++) {
    const born = 0.3 + i * 0.16;
    if (t < born) continue;
    const x = lerp(-0.1 * W, 0.44 * W, i / 19);
    ellipse(ctx, x, H * 0.868 + (i % 2 ? 11 : -7), W * 0.013, W * 0.007, rgbaOf("#7f9fd2", 0.75 * seg(t, born, born + 0.2)));
  }
}

function icicles(ctx, x, y, w, n) {
  for (let i = 0; i < n; i++) {
    const ix = x + (w * (i + 0.5)) / n, len = w * (0.06 + rand(i * 3.7) * 0.11);
    polygon(ctx, [[ix - w * 0.02, y], [ix + w * 0.02, y], [ix, y + len]], rgbaOf("#dcecff", 0.95));
    line(ctx, ix - w * 0.006, y + 3, ix - w * 0.002, y + len * 0.6, "#ffffff", w * 0.006);
  }
}

function roofSnow(ctx, x, y, w, h) {
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  for (let i = 0; i <= 10; i++) ctx.quadraticCurveTo(x + (w * (i - 0.5)) / 10, y - h * (0.3 + rand(i) * 0.4), x + (w * i) / 10, y + h * 0.1 * rand(i + 5));
  ctx.lineTo(x + w, y + h);
  for (let i = 10; i >= 0; i--) ctx.quadraticCurveTo(x + (w * (i + 0.5)) / 10, y + h * (1.3 + rand(i + 9) * 0.5), x + (w * i) / 10, y + h);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, y - h * 0.4, 0, y + h * 1.4);
  g.addColorStop(0, "#ffffff");
  g.addColorStop(1, "#a9c4ee");
  ctx.fillStyle = g;
  ctx.fill();
}

function wreath(ctx, cx, cy, r) {
  circle(ctx, cx + r * 0.12, cy + r * 0.16, r * 1.15, "rgba(30,12,44,0.2)");
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2;
    ellipse(ctx, cx + Math.cos(a) * r, cy + Math.sin(a) * r, r * 0.34, r * 0.17, shade("#2f6b4f", (i % 3) * 0.12 - 0.1), a + 0.7);
  }
  for (let i = 0; i < 6; i++) circle(ctx, cx + Math.cos(i * 1.05 + 0.4) * r, cy + Math.sin(i * 1.05 + 0.4) * r, r * 0.1, "#ffffff");
}

function forest(ctx, t, k, W, H) {
  camera(ctx, W, H, { x: lerp(W * 0.47, W * 0.52, k), y: H * 0.52, zoom: key(t, [[0, 1.03], [4.6, 1.1]]), t }, () => {
    backdrop(ctx, W, H, t, { time: "night", horizon: 0.66, moon: [0.24, 0.15], size: 0.1, clouds: 3 });
    ridge(ctx, W, H, 0.62, { kind: "mountains", color: "#5f86c4", height: 0.2, mist: 0.6 });
    ridge(ctx, W, H, 0.66, { kind: "pines", color: "#3f69ad", height: 0.2, mist: 0.6, seed: 3 });
    ridge(ctx, W, H, 0.7, { kind: "pines", color: "#294f8e", height: 0.17, mist: 0.35, seed: 8 });
    floor(ctx, W, H, 0.72, { kind: "snow", path: true, t });
    tree(ctx, W * 0.9, H * 0.77, H * 0.52, t, { kind: "pine", snow: true, color: "#25584f" });
    tree(ctx, W * 0.1, H * 0.79, H * 0.44, t, { kind: "pine", snow: true, color: "#1f4a4c" });
    rock(ctx, W * 0.8, H * 0.83, W * 0.2, { color: "#7f8fb5", snow: true });
    pawPrints(ctx, t, W, H);
    const stop = 3.4;
    const x = key(t, [[0, -0.2 * W], [stop, 0.5 * W, "out"]]);
    halo(ctx, x + W * 0.1, H * 0.8, W * 0.5, "#ff8a8a", 0.2);
    const fox = animal(ctx, "fox", x, H * 0.872, H * 0.2, { t, pose: t < stop - 0.25 ? "walk" : "stand", mood: t > stop + 0.3 ? "surprised" : "neutral" });
    letter(ctx, fox.mouth[0] + W * 0.01, fox.mouth[1] + W * 0.035, W * 0.12, t);
    if (t > stop - 0.1) for (let i = 0; i < 12; i++) {
      const p = seg(t, stop - 0.1, stop + 0.6), a = -0.3 - rand(i) * 1.6;
      circle(ctx, x + W * 0.1 + Math.cos(a) * W * 0.2 * easeOut(p), H * 0.872 + Math.sin(a) * W * 0.11 * easeOut(p) + p * p * 60, W * 0.012 * (1 - p), ICE);
    }
  });
  snow(ctx, W, H, t, 110);
  foliage(ctx, W, H, t, { side: "top-right", kind: "pine", color: "#14305f", size: 0.6 });
}

function cabin(ctx, t, k, W, H) {
  const lit = t < 1.8 ? 0 : t < 1.9 ? 1 : t < 2.0 ? 0.2 : 1;
  camera(ctx, W, H, { x: lerp(W * 0.5, W * 0.45, k), y: H * 0.54, zoom: lerp(1, 1.1, ease(k)), t }, () => {
    backdrop(ctx, W, H, t + 5, { time: "night", horizon: 0.5, moon: [0.2, 0.1], clouds: 2 });
    wall(ctx, -W * 0.1, H * 0.24, W * 1.2, H * 0.56, { kind: "planks", color: "#7a4636", light: "left" });
    roofSnow(ctx, -W * 0.1, H * 0.195, W * 1.2, H * 0.055);
    icicles(ctx, W * 0.02, H * 0.255, W * 0.96, 13);
    pane(ctx, W * 0.09, H * 0.37, W * 0.34, H * 0.2, { lit: lit > 0.5, time: "night", frame: "#4a2a26", curtains: "#c8553d", t });
    door(ctx, W * 0.725, H * 0.79, W * 0.33, H * 0.42, { color: "#a5563a" });
    wreath(ctx, W * 0.725, H * 0.5, W * 0.065);
    floor(ctx, W, H, 0.78, { kind: "snow", t });
    rect(ctx, W * 0.5, H * 0.785, W * 0.45, H * 0.03, "#8a5638", 10);
    rect(ctx, W * 0.5, H * 0.778, W * 0.45, H * 0.012, ICE, 10);
    if (lit) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      polygon(ctx, [[W * 0.1, H * 0.79], [W * 0.42, H * 0.79], [W * 0.62, H], [W * 0.02, H]], rgbaOf(WARM, 0.3 * lit));
      ctx.restore();
    }
    const down = ease(seg(t, 0.2, 0.8)), back = ease(seg(t, 1.0, 1.6));
    const fx1 = lerp(W * 0.36, W * 0.29, back);
    animal(ctx, "fox", fx1, H * 0.9, H * 0.21, { t, pose: t < 0.2 ? "walk" : t < 0.95 ? "stand" : t < 1.6 ? "walk" : "sit", mood: t > 2.1 ? "happy" : "neutral" });
    letter(ctx, lerp(W * 0.6, W * 0.7, down), lerp(H * 0.81, H * 0.768, down), W * 0.12, t);
    bush(ctx, W * 0.98, H * 0.83, W * 0.26, t, { color: "#7fa3cf" });
  });
  snow(ctx, W, H, t + 5, 90);
  if (lit) dust(ctx, W, H, t, { color: WARM, count: 26 });
}

function draw(ctx, t, W, H) {
  shots(ctx, t, W, H, [[4.6, forest], [3.4, cabin]]);
  grade(ctx, W, H, t, { vignette: 0.4 });
}
