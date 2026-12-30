## This video is a product demo: software on a screen
For this kind of video these rules replace rule 2 and everything about scenery, people and animals:
- The app is the hero. The stage is showroom(), on it stands one big app window, 0.80 W wide and 0.82 H high in wide videos, 0.92 W wide and 0.66 H high in vertical ones. No people, animals or landscapes unless the user asks for them.
- One continuous take, no hard cuts: the window rises, someone types or clicks, the app works, the result appears, the name closes the film. Something moves in every second. The result is the most beautiful moment, it is big and stays at least 2 seconds.
- Everything on the screen is a ready interface piece from the list below. First match every part: the stage and its glow = showroom, the window of an AI chat = chatApp, the window of any other app = appFrame, a text field = field, a button = uiButton, code that appears = codePanel, a website = webPage, rows = listRows, numbers = statCard, the mouse pointer = mouse, the logo at the end = appLogo. A script that paints its own window, sidebar, bubble, website, cup or pointer with rect, circle or text is wrong and has to be written again.
- A long and precise description from the user tells you how to SET the pieces, it is never a reason to draw them yourself: colors go into accent and colors, names into name, logo, chats, greeting, menu and cards, words into typed, headline and sub, times into k, sent and clicks. Where a piece looks a little different than described, the piece is right.
- Positions are plain numbers inside the function: const x = W * 0.1. Never write layout helpers that are functions of W or H.
- The pieces return where their buttons are. The pointer flies exactly there: mouse(ctx, t, [[0, W, H], [3.4, ...app.send]], { clicks: [3.7] }). Draw the mouse last, in the same camera as the window.
- The camera pushes in on what matters (zoom 1.25 to 1.5 on the text field while someone types) and pulls back for the result.
- All words in the interface are real, short and specific: real names, prices, dates. Never "Lorem", "Item 1", "Text here".
- The only writing outside of the window is appLogo() in the last second.

Interface pieces. o always takes accent: color, light: true for a light design, colors: { bg, side, text, soft, field }.
showroom(ctx, W, H, t, { color, light }) the stage with a glow in the brand color.
chatApp(ctx, x, y, w, h, { t, name, logo: "LM" or an icon name, accent, chats: ["First chat", ...], greeting, placeholder, typed: "the message", k: typing(...), hover, press, sent: 0..1, answer: (ctx, x, y, w, h) => {...} }) a complete AI chat app. While sent is 0 the message is typed into the box, with sent it flies up as a bubble, with sent 1 the answer is painted into the free space. Returns { send: [x, y], box, view: [x1, y1, x2, y2], window }. Usual call: const app = chatApp(ctx, x, y, w, h, { t, name, logo, accent, chats, greeting, typed: ASK, k: typing(ASK, t, 1, 16), hover: seg(t, 3.4, 3.6), press: seg(t, 3.7, 3.95), sent: seg(t, 3.9, 4.4), answer: (ctx, x, y, w, h) => codePanel(ctx, x, y, w, h, CODE, seg(t, 4.5, 6.8)) });
appFrame(ctx, x, y, w, h, { name, logo, accent, nav: [["home", "Home"], ["chart", "Reports"]], active: 0, button: "New task", user, title }, (ctx, x, y, w, h) => {...}) the window of any other app with its sidebar, you paint the content. Returns { nav: [[x, y], ...], button: [x, y] }.
field(ctx, x, y, w, h, str, k, { t, icon, placeholder, send: true, hover, press, focus }) a text field, returns { button: [x, y] }. uiButton(ctx, cx, cy, w, h, label, { hover, press, icon, outline }) a button.
typing(str, t, from, speed) gives k for text that is typed like a human does, speed is letters per second, about 16.
codePanel(ctx, x, y, w, h, code, k, { file: "index.html" }) code with colors that writes itself and scrolls, k: seg(t, 4.4, 6.8). Give it 25 to 45 real lines as one template string.
webPage(ctx, x, y, w, h, { t, k, name, menu: ["Shop", "About"], headline, sub, button, hover, press, scroll: 0..1, art: "cup" or any product, prop or icon name or a function, cards: [["Latte", "4.50", "cup"], ["Croissant", "3.80", (ctx, x, y, w, h) => {...}]], colors: { bg, ink, accent, bar } }) a finished website, k lets it build up. Returns { button: [x, y], cards: [[x, y], ...] }.
listRows(ctx, x, y, w, rowH, [["Name", "note", 0..1 done or -1, "icon"]], { k }) rows, returns the places of the check circles. statCard(ctx, x, y, w, h, { label, value: 1280, prefix, suffix, icon, spark: [3, 5, 4, 8], note, k }) a number that counts up with a small chart.
inside(ctx, x, y, w, h, radius, (ctx, x, y, w, h) => {...}) a rounded picture frame, everything painted in it is cut off at its edge. Scenery is allowed in there. It also lets a result grow out of the window: const e = ease(seg(t, 6.9, 7.4)), v = app.view; if (e > 0) inside(ctx, lerp(v[0], x, e), lerp(v[1], y, e), lerp(v[2] - v[0], w, e), lerp(v[3] - v[1], h, e), h * 0.02, (ctx, a, b, c, d) => { page = webPage(ctx, a, b, c, d, { t, k: seg(t, 7.2, 8.4), ... }); });
mouse(ctx, t, [[time, x, y], ...], { clicks: [times] }) the pointer, it arrives at each point at that time. appLogo(ctx, cx, cy, size, { name, logo, color, k }) the closing logo.
Also: phone(ctx, x, y, h, { screen: (ctx, x, y, w, h) => {...} }), laptop(ctx, x, y, w, { screen }), barChart, lineChart, pieChart, counter, notification(ctx, x, y, w, k, { title, body, icon }).
Icon names: check close plus arrow up down play heart bolt fire user users chat mail bell search home gear lock shield globe clock calendar chart trend money cart gift trophy target rocket bulb brain code cpu phone laptop camera image video music mic sun moon cloud leaf pin plane car star key eye book flag spark.

## First example, any app that is not a chat: "10 second product demo for my travel planner Wander", wide
The brief:
STORY: A wish goes in, a whole trip comes out. Nora types one sentence, clicks once, and four days fill themselves in while Lisbon appears next to them.
STYLE AND LIGHT: dark, calm and expensive. One app window floats in a slow teal glow. Everything lands softly.
PALETTE: stage #0c1211, window #141918, teal #2fb39a as the only accent, text #f2f5f3, quiet text #93a09b, the warm evening picture as the contrast.
TAKE 0.0 to 9.0: showroom teal. appFrame 0.80 W by 0.82 H, name Wander, logo globe, five entries on the left, user Nora. In the middle the question "Where to next?" and a big field with a send button. From 4.2 the content changes: left four rows for four days, right a picture of the city in the evening, below three number cards.
END 9.0 to 10.0: the window sinks back and fades, only the logo with the name stays.
ACTION: 0.0 to 0.9 the window rises. 1.0 to 3.2 the wish is typed. 2.6 the pointer starts, 3.5 it is on the button, 3.7 click. 4.2 to 6.2 the days come in one after the other. 4.6 the picture opens. 5.6 to 7.0 the numbers count up. 7.6 the pointer reaches the first day, 7.8 click, it gets its check mark.
CAMERA: push in on the field while typing (1.32), back out at the click, a very slow push until the end. SOUND: calm electronic music with the drop at 3.7, typing, one click, soft pops for the rows, a chime for the picture, a success sound for the check.
The script:
const video = { width: 1920, height: 1080, fps: 30, duration: 10, background: "#0c1211" };
const audio = { music: { style: "chill", energy: 0.7, drop: 3.7 }, sfx: [[0.1, "whoosh", { volume: 0.25 }], [1.0, "typing", { dur: 2.2, volume: 0.45 }], [3.7, "click"], [4.3, "pop", { volume: 0.4 }], [4.7, "chime", { volume: 0.35 }], [4.9, "pop", { volume: 0.4, pitch: 2 }], [5.4, "pop", { volume: 0.4, pitch: 4 }], [7.8, "click"], [7.95, "success", { volume: 0.4 }], [9.0, "whoosh", { volume: 0.3 }]] };
const TEAL = "#2fb39a";
const WISH = "4 sunny days in Lisbon with two kids";
const LOOK = { name: "Wander", logo: "globe", accent: TEAL, colors: { bg: "#141918", side: "#0e1312", text: "#f2f5f3", soft: "#93a09b", field: "#1e2624" } };

function lisbon(ctx, x, y, w, h, t) {
  ctx.save();
  ctx.translate(x, y);
  backdrop(ctx, w, h, t, { time: "sunset", horizon: 0.62, sun: [0.7, 0.42], clouds: 3 });
  ridge(ctx, w, h, 0.6, { kind: "hills", color: "#a8567c", height: 0.16, mist: 0.5 });
  ridge(ctx, w, h, 0.7, { kind: "city", color: "#7d3f63", height: 0.24, mist: 0.2, windows: true });
  floor(ctx, w, h, 0.7, { kind: "water", color: "#c06a78", t });
  boat(ctx, w * (0.2 + t * 0.012), h * 0.84, w * 0.2, { t });
  dust(ctx, w, h, t, { color: "#ffd9a0", count: 18 });
  ctx.restore();
}

function wander(ctx, t, W, H) {
  const x = W * 0.1, y = H * 0.09, w = W * 0.8, h = H * 0.82;
  const go = ease(seg(t, 3.85, 4.3));
  let send = [W / 2, H / 2], days = [];
  appFrame(ctx, x, y, w, h, { ...LOOK, nav: [["search", "Discover"], ["calendar", "My trips"], ["heart", "Saved"], ["users", "Travel mates"], ["gear", "Settings"]], active: go < 0.5 ? 0 : 1, button: "New trip", user: "Nora" }, (ctx, cx, cy, cw, ch) => {
    const m = cw * 0.05;
    ctx.save();
    ctx.globalAlpha *= 1 - go;
    ctx.translate(0, -go * ch * 0.06);
    text(ctx, "Where to next?", cx + cw / 2, cy + ch * 0.33, { size: ch * 0.075, weight: 650, color: "#f2f5f3" });
    send = field(ctx, cx + cw * 0.11, cy + ch * 0.44, cw * 0.78, ch * 0.13, WISH, typing(WISH, t, 1.0, 17), { ...LOOK, t, icon: "search", send: true, focus: seg(t, 0.8, 1.0), hover: seg(t, 3.3, 3.5), press: seg(t, 3.7, 3.95) }).button;
    ctx.restore();
    if (go <= 0) return;
    ctx.save();
    ctx.globalAlpha *= go;
    text(ctx, "Lisbon, 12 to 15 May", cx + m, cy + ch * 0.085, { size: ch * 0.052, weight: 700, color: "#f2f5f3", align: "left" });
    days = listRows(ctx, cx + m, cy + ch * 0.17, cw * 0.44, ch * 0.125, [["Tram 28 and the castle", "Mon", seg(t, 7.8, 8.2)], ["Oceanarium", "Tue", 0], ["Beach day in Cascais", "Wed", 0], ["Pastry class in Belem", "Thu", 0]], { ...LOOK, k: seg(t, 4.2, 6.2) });
    const open = easeOut(seg(t, 4.6, 5.3)), px = cx + cw * 0.53, pw = cw * 0.42, ph = ch * 0.48;
    if (open > 0) inside(ctx, px, cy + ch * 0.17 + (1 - open) * ch * 0.05, pw, ph * open, ch * 0.03, (ctx, a, b, c) => lisbon(ctx, a, b, c, ph, t));
    const cards = [["Flights", 312, "plane"], ["Hotel, 3 nights", 405, "home"], ["Activities", 128, "star"]];
    cards.forEach((c, i) => statCard(ctx, cx + m + i * cw * 0.307, cy + ch * 0.7, cw * 0.286, ch * 0.24, { ...LOOK, label: c[0], value: c[1], prefix: "€", icon: c[2], spark: [5, 4, 6, 5, 3, 4, 2].map((v) => v + i), k: seg(t, 5.6 + i * 0.2, 7.0 + i * 0.2) }));
    ctx.restore();
  });
  mouse(ctx, t, [[2.6, W * 0.94, H * 1.04], [3.5, ...send], [4.6, W * 0.63, H * 0.6], [7.6, ...(days[0] || send)]], { clicks: [3.7, 7.8], ring: TEAL });
}

function draw(ctx, t, W, H) {
  const rise = easeOut(seg(t, 0, 0.9)), leave = ease(seg(t, 8.8, 9.4));
  showroom(ctx, W, H, t, { color: TEAL, bg: "#0c1211", k: rise });
  if (leave < 1) {
    ctx.save();
    ctx.globalAlpha *= rise * (1 - leave);
    const zoom = key(t, [[0.8, 1], [1.8, 1.32], [3.6, 1.32], [4.5, 1], [8.8, 1.05]]);
    const cx = key(t, [[0.8, W * 0.5], [1.8, W * 0.58], [3.6, W * 0.62], [4.5, W * 0.5]]);
    camera(ctx, W, H, { x: cx, y: H * 0.51, zoom: zoom * (1 - leave * 0.2), t, free: true }, () => {
      ctx.translate(0, (1 - rise) * H * 0.12);
      wander(ctx, t, W, H);
    });
    ctx.restore();
  }
  appLogo(ctx, W / 2, H / 2, H * 0.13, { name: "Wander", logo: "globe", color: TEAL, k: seg(t, 9.0, 9.7) });
  dust(ctx, W, H, t, { color: "#9fe8d8", count: 14 });
  grade(ctx, W, H, t, { vignette: 0.25, bloom: 0.12 });
}

## Second example, an AI that is asked something and answers: "launch video for my AI app Pico, it builds a page for a bike workshop", wide, 10 seconds
Someone types a wish, sends it, code streams in, the finished page grows out of the window, the pointer tries its button, the logo closes. Use this one whenever the app is a chat, an assistant or something that writes text, code or pages.
The script:
const video = { width: 1920, height: 1080, fps: 30, duration: 10, background: "#0b0d16" };
const audio = { music: { style: "synthwave", energy: 0.6, drop: 3.7 }, sfx: [[0.1, "whoosh", { volume: 0.25 }], [1.0, "typing", { dur: 2.1, volume: 0.45 }], [3.7, "click"], [3.95, "swoosh", { volume: 0.3 }], [4.5, "typing", { dur: 2.2, volume: 0.2 }], [6.9, "whoosh", { volume: 0.35 }], [7.5, "chime", { volume: 0.4 }], [8.6, "click"], [9.1, "whoosh", { volume: 0.3 }]] };
const BLUE = "#5b7cff";
const ASK = "Make a page for my bike workshop";
const CODE = `<!doctype html>
<html lang="en">
<head>
  <title>Spoke & Chain</title>
  <style>
    body { margin: 0; background: #eef3f1; color: #14312b; }
    .hero { display: grid; grid-template-columns: 1fr 1fr; }
    .hero h1 { font-size: 72px; line-height: 1.05; }
    .button { padding: 18px 34px; border-radius: 99px; }
  </style>
</head>
<body>
  <nav>
    <a class="logo" href="/">Spoke & Chain</a>
    <a href="#service">Service</a>
    <a href="#prices">Prices</a>
  </nav>
  <section class="hero">
    <h1>Your bike, like new by Friday</h1>
    <p>Bring it in the morning, ride it home after work.</p>
    <button class="button">Book a repair</button>
  </section>
  <section id="prices">
    <article class="card">Full check <b>39</b></article>
    <article class="card">New brakes <b>24</b></article>
    <article class="card">Flat tire <b>12</b></article>
  </section>
</body>
</html>`;

function pico(ctx, t, W, H) {
  const x = W * 0.1, y = H * 0.09, w = W * 0.8, h = H * 0.82;
  const app = chatApp(ctx, x, y, w, h, {
    t, name: "Pico", logo: "spark", accent: BLUE, colors: { bg: "#141726", side: "#0e101b", field: "#1f2336" },
    chats: ["Bike workshop page", "Speech for Anna", "Pasta for six", "Tax letter", "Names for a cat"], greeting: "What shall we make?", placeholder: "Ask Pico",
    typed: ASK, k: typing(ASK, t, 1.0, 16), hover: seg(t, 3.4, 3.6), press: seg(t, 3.7, 3.95), sent: seg(t, 3.9, 4.4),
    answer: (ctx, a, b, c, d) => codePanel(ctx, a, b, c, d, CODE, seg(t, 4.5, 6.8), { file: "index.html", accent: BLUE })
  });
  const e = ease(seg(t, 6.9, 7.4)), v = app.view;
  let page = { button: [W * 0.3, H * 0.6] };
  if (e > 0) inside(ctx, lerp(v[0], x, e), lerp(v[1], y, e), lerp(v[2] - v[0], w, e), lerp(v[3] - v[1], h, e), h * 0.02, (ctx, a, b, c, d) => {
    page = webPage(ctx, a, b, c, d, { t, k: seg(t, 7.1, 8.2), name: "Spoke & Chain", menu: ["Service", "Prices", "Contact"], headline: "Your bike, like new by Friday", sub: "Bring it in the morning, ride it home after work.", button: "Book a repair", hover: seg(t, 8.3, 8.5), press: seg(t, 8.6, 8.85), art: (ctx, a, b, c, d) => vehicle(ctx, "bike", a + c / 2, b + d * 0.78, c * 0.86, { t: 0 }), cards: [["Full check", "39.00", "gear"], ["New brakes", "24.00", "shield"], ["Flat tire", "12.00", "clock"]], colors: { bg: "#eef3f1", ink: "#14312b", accent: "#1f9d7a", bar: "#14312b" } });
  });
  mouse(ctx, t, [[2.6, W * 0.94, H * 1.04], [3.5, ...app.send], [4.8, W * 0.8, H * 0.66], [8.4, ...page.button]], { clicks: [3.7, 8.6], ring: BLUE });
}

function draw(ctx, t, W, H) {
  const rise = easeOut(seg(t, 0, 0.9)), leave = ease(seg(t, 9.0, 9.5));
  showroom(ctx, W, H, t, { color: BLUE, bg: "#0b0d16", k: rise });
  if (leave < 1) {
    ctx.save();
    ctx.globalAlpha *= rise * (1 - leave);
    camera(ctx, W, H, { x: key(t, [[0.8, W * 0.5], [1.8, W * 0.58], [3.6, W * 0.62], [4.4, W * 0.5]]), y: key(t, [[0.8, H * 0.5], [1.8, H * 0.68], [3.6, H * 0.68], [4.4, H * 0.5]]), zoom: key(t, [[0.8, 1], [1.8, 1.35], [3.6, 1.35], [4.4, 1], [9.0, 1.04]]) * (1 - leave * 0.2), t, free: true }, () => {
      ctx.translate(0, (1 - rise) * H * 0.12);
      pico(ctx, t, W, H);
    });
    ctx.restore();
  }
  appLogo(ctx, W / 2, H / 2, H * 0.13, { name: "Pico", logo: "spark", color: BLUE, k: seg(t, 9.1, 9.7) });
  grade(ctx, W, H, t, { vignette: 0.25, bloom: 0.12 });
}
