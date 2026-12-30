import { LOGO_L, LOGO_M, LOGO_ORANGE, h, icon } from './dom.js';
import * as store from './store.js';
import { overButtons } from './cover.js';
import { M4, Skin, Stage3D, V3, at, ball, block, clamp, coil, lathe, limb, mix, move, outBack, outCubic, paint, pillow, ring, round, size, slant, smooth, span, spot, tile, tube, turn } from './stage3d.js';

type Scene = 'idle' | 'count' | 'lift' | 'unwind' | 'end' | 'rest';

const PI = Math.PI;
const TOP = 9999;
const LAND = (100 + (74 * 360) / 2.7) / TOP;
const BEAT = 1.2;
const LAST: Record<Scene, number> = { idle: 0, count: 5 * BEAT + 0.3, lift: 3.6, unwind: 3, end: 5.2, rest: 0 };
const NEXT: Record<Scene, Scene> = { idle: 'count', count: 'lift', lift: 'unwind', unwind: 'end', end: 'rest', rest: 'rest' };
const CALL = 'Press the button to reset your usage limit';
const DOWN = ['$20 a month', '$100 a month', '$200 a month', 'And there’s still', 'a fucking limit'];
const BYE = ['Keep it', 'Now the limit can wait 5 hours'];
const AFTER = 'Unlimited usage activated';

const curl = (u: number): V3 => {
  const a = u * PI * 2;
  const d = 1 + Math.sin(a) ** 2;
  return [(1.75 * Math.cos(a)) / d, (2 * Math.sin(a) * Math.cos(a)) / d, 0.36 * Math.sin(a)];
};
const hull = (y: number) => 0.44 * Math.sqrt(Math.max(0, 1 - ((y - 0.95) / 1.42) ** 2));
const rand = (n: number) => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};

function build(s: Stage3D, font: string) {
  const word = (w: number, hh: number, text: string, px: number, color: string, y = 0.5) => s.label(w, hh, (c) => {
    c.font = `700 ${px}px ${font}`;
    c.letterSpacing = `${-px * 0.03}px`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = color;
    c.fillText(text, w / 2, hh * y);
  });
  const face = (day: boolean) => s.label(1024, 1024, (c) => {
    c.translate(512, 512);
    const ink = day ? '#1b1a18' : '#f1efe9';
    const spoke = (v: number) => ((225 - v * 2.7) * PI) / 180;
    c.lineCap = 'round';
    c.lineWidth = 16;
    c.strokeStyle = '#ff6a14';
    c.beginPath();
    c.arc(0, 0, 470, -spoke(80), -spoke(100));
    c.stroke();
    for (let v = 0; v <= 100; v += 2) {
      const [a, big] = [spoke(v), v % 10 === 0];
      c.lineWidth = big ? 7 : 3;
      c.strokeStyle = v >= 80 ? '#ff6a14' : ink;
      c.globalAlpha = big ? 1 : 0.45;
      c.beginPath();
      c.moveTo(Math.cos(a) * 446, -Math.sin(a) * 446);
      c.lineTo(Math.cos(a) * (big ? 412 : 428), -Math.sin(a) * (big ? 412 : 428));
      c.stroke();
    }
    c.globalAlpha = 1;
    c.font = `600 46px ${font}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (let v = 0; v <= 100; v += 20) {
      const a = spoke(v);
      c.fillStyle = v >= 80 ? '#ff6a14' : ink;
      c.fillText(String(v), Math.cos(a) * 356, -Math.sin(a) * 356);
    }
  });
  return {
    ball: s.mesh(ball()),
    spike: s.mesh(lathe([[1, 0], [0.22, 1], [0, 1]], 24)),
    cap: s.mesh(lathe(pillow(1, 0.62, 0.42), 96)),
    foot: s.mesh(lathe(round([[1.62, 0], [1.62, 0.2, 0.1], [1.26, 0.36, 0.08], [1.1, 0.36, 0.05], [1.08, 0.12], [0, 0.12]]), 96)),
    glow: s.mesh(ring(1.44, 0.022)),
    plate2: s.mesh(tile(0.92, 0.215, 0.24, 0.05)),
    back: s.mesh(tile(0.99, 0.235, 0.2, 0.05)),
    mark: s.label(1024, 1024, (c) => {
      c.scale(16, 16);
      c.fillStyle = '#141413';
      c.fill(new Path2D(LOGO_L));
      c.fill(new Path2D(LOGO_M));
    }),
    eye: s.mesh(lathe([...Array.from({ length: 13 }, (_, i): [number, number] => [Math.cos(-PI / 2 + (i / 12) * (PI / 2)), -1.1 + Math.sin(-PI / 2 + (i / 12) * (PI / 2))]), ...Array.from({ length: 13 }, (_, i): [number, number] => [Math.cos((i / 12) * (PI / 2)), 1.1 + Math.sin((i / 12) * (PI / 2))])], 24)),
    body: s.mesh(lathe([[0, 0], ...Array.from({ length: 30 }, (_, i): [number, number] => [hull((i / 29) * 1.62), (i / 29) * 1.62])])),
    nose: s.mesh(lathe(Array.from({ length: 24 }, (_, i): [number, number] => [hull(1.62 + (i / 23) * 0.75), 1.62 + (i / 23) * 0.75]))),
    band: s.mesh(ring(0.445, 0.024)),
    jet: s.mesh(lathe(round([[0.17, 0.04], [0.27, -0.2, 0.02], [0.23, -0.2], [0.14, 0.02]]), 48)),
    fin: s.mesh(block(0.07, 0.62, 0.44, 0.034)),
    box: s.mesh(block(0.74, 0.74, 0.6, 0.1)),
    strap: s.mesh(block(0.768, 0.075, 0.628, 0.036)),
    fire: s.mesh(lathe(Array.from({ length: 26 }, (_, i): [number, number] => [Math.sin(PI * (1 - i / 25) ** 0.62) ** 0.9, -3 * (1 - i / 25)]), 32)),
    rim: s.mesh(lathe(round([[0, -0.3], [2.12, -0.3, 0.2], [2.27, -0.05, 0.12], [2.27, 0.14, 0.1], [2.12, 0.24, 0.07], [2.0, 0.14, 0.04], [1.98, 0]]), 128)),
    plate: s.mesh(lathe([[1.99, 0], [0, 0]], 96)),
    hub: s.mesh(lathe(pillow(0.2, 0.17, 0.5), 48)),
    coil: s.mesh(coil()),
    loop: s.mesh(tube(curl, 260, 0.2, 24)),
    chip: s.mesh(block(0.15, 0.03, 0.09, 0.012)),
    reset: word(1024, 512, 'RESET', 250, '#ffffff'),
    limit: word(512, 512, 'LIMIT', 128, '#ffffff', 0.79),
    faces: [face(false), face(true)],
  };
}

export function playLaunch(): void {
  if (document.querySelector('.lx')) return;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canvas = h('canvas', { class: 'lx-canvas', 'aria-hidden': 'true' }) as HTMLCanvasElement;
  const s = Stage3D.start(canvas);
  const kit = s && build(s, getComputedStyle(document.body).fontFamily);
  let scene: Scene = 'idle';
  let [began, runs, near, loop, beat, pressed] = [performance.now(), 0, 0, 0, -1, 0];
  let [gone, busy, hover, hid] = [false, false, false, false];
  const bare = () => {
    if (hid) overButtons(hid = false);
  };
  const timers = new Set<number>();
  const later = (f: () => void, ms: number) => {
    const t = window.setTimeout(() => {
      timers.delete(t);
      if (!gone) f();
    }, ms);
    timers.add(t);
  };
  const day = () => document.documentElement.dataset.theme === 'light';

  const clock = h('span', { class: 'lx-clock' }, '4:59:59');
  let left = 5 * 3600 - 1;
  const meters = [['Session', 97], ['Week', 88]].map(([name, v]) => {
    const fill = h('i', { style: { width: `${v}%` } });
    const pct = h('span', { class: 'lx-pct' }, `${v}% used`);
    return { fill, pct, v: Number(v), row: h('div', { class: 'lx-meter' }, h('span', null, String(name)), h('span', { class: 'lx-bar' }, fill), pct) };
  });
  const until = h('div', { class: 'lx-until' }, 'Resets in ', clock);
  const press = h('button', { class: `lx-stage ${s ? '' : 'flat'}`, type: 'button', 'aria-label': 'Reset usage', onclick: () => fire() }, s ? canvas : h('span', { class: 'lx-plain' }, 'RESET')) as HTMLButtonElement;
  const say = h('div', { class: 'lx-say', role: 'status' });
  const foot = h('div', { class: 'lx-foot' }, say);
  const box = h('div', { class: 'modal lx', tabindex: '-1', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Usage limits' },
    h('button', { class: 'modal-x', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('close', 15)),
    h('h3', null, 'Usage limits'),
    ...meters.map((m) => m.row),
    until, press, foot);
  const back = h('div', { class: 'modal-back' }, box);
  const panes = h('div', { class: 'lx-panes' });
  const num = h('div', { class: 'lx-num' });
  const line = h('div', { class: 'lx-line' });
  const type = h('div', { class: 'lx-type' }, num, line);
  const wash = h('div', { class: 'lx-wash' });
  const show = h('div', { class: 'lx-show', onclick: () => skip() }, panes, type);

  const talk = (el: HTMLElement, text: string) => {
    if (el.dataset.said === text) return;
    el.dataset.said = text;
    el.replaceChildren(h('span', { class: 'lx-word' }, text));
  };
  const far = () => Math.ceil(Math.hypot(window.innerWidth, window.innerHeight)) + 40;
  const disc = (r: number, [x, y]: number[]) => `circle(${r}px at ${x}px ${y}px)`;
  const mid = (): [number, number] => [window.innerWidth / 2, window.innerHeight / 2];

  function wipe(from: [number, number], to: () => [number, number], swap: () => void) {
    busy = true;
    if (!hid) overButtons(hid = true);
    document.body.append(wash);
    wash.animate([{ clipPath: disc(0, from) }, { clipPath: disc(far(), from) }], { duration: 400, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'both' });
    later(() => {
      swap();
      const spotAt = to();
      wash.animate([{ clipPath: disc(far(), spotAt) }, { clipPath: disc(0, spotAt) }], { duration: 440, easing: 'cubic-bezier(0.6, 0, 0.3, 1)', fill: 'both' });
      later(() => {
        wash.remove();
        busy = false;
        if (!show.isConnected) bare();
      }, 440);
    }, 410);
  }

  function pane(text: string) {
    const from: [number, number] = [window.innerWidth / 2, window.innerHeight * 0.62];
    const flash = h('div', { class: 'lx-pane flash' });
    const cover = h('div', { class: 'lx-pane cover' }, h('span', { class: 'lx-digit' }, text));
    const old = [...panes.children];
    panes.append(flash, cover);
    const grow = [{ clipPath: disc(0, from) }, { clipPath: disc(far(), from) }];
    flash.animate(grow, { duration: 460, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'both' });
    cover.animate(grow, { duration: 480, delay: 90, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'both' });
    cover.firstElementChild!.animate([{ transform: 'scale(.72)' }, { transform: 'scale(1.05)', offset: 0.6 }, { transform: 'none' }], { duration: 460, delay: 120, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)', fill: 'both' });
    later(() => {
      old.forEach((o) => o.remove());
      flash.remove();
    }, 590);
  }

  function enter(next: Scene) {
    scene = next;
    began = performance.now();
    beat = -1;
    panes.replaceChildren();
    show.dataset.scene = next;
    num.textContent = '';
    delete num.dataset.said;
    delete line.dataset.said;
    line.replaceChildren();
    if (next === 'end') {
      num.replaceChildren(h('span', { class: 'lx-clip' }, h('span', { class: 'lx-slide' }, 'No ', h('b', null, 'limits'))));
      later(() => scene === 'end' && talk(line, 'It’s your own damn GPU.'), 1150);
    }
  }

  function fire() {
    if (busy || (scene !== 'idle' && scene !== 'rest')) return;
    if (still || !s) {
      rest();
      return;
    }
    pressed = performance.now();
    const r = press.getBoundingClientRect();
    const p = s.seen([scene === 'idle' ? -0.45 : 0, 0.8, 0]);
    busy = true;
    later(() => wipe([r.left + r.width * p[0], r.top + r.height * p[1]], mid, () => {
      document.body.append(show);
      show.insertBefore(canvas, type);
      back.classList.add('off');
      enter('count');
      began += 420;
    }), 230);
  }

  function leave() {
    wipe(mid(), () => {
      const r = press.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }, () => {
      back.classList.remove('off');
      press.append(canvas);
      show.remove();
      rest();
    });
  }

  function skip() {
    if (busy) return;
    if (scene === 'end') leave();
    else wipe(mid(), mid, () => enter('end'));
  }

  function rest() {
    scene = 'rest';
    began = performance.now();
    press.setAttribute('aria-label', 'Reset usage again');
    const first = runs === 0;
    for (const m of meters) {
      m.fill.style.width = '0%';
      if (first) for (let i = 0; i <= 24; i++) later(() => {
        m.pct.textContent = i === 24 ? 'Unlimited' : `${Math.round(m.v * (1 - i / 24) ** 2)}% used`;
        m.pct.classList.toggle('free', i === 24);
      }, 260 + i * 42);
    }
    until.replaceChildren('Resets in ', h('span', { class: 'lx-clock' }, 'never'));
    talk(say, AFTER);
    runs += 1;
    if (!foot.querySelector('.lx-again')) foot.append(h('button', { class: 'btn btn-sm btn-ghost lx-again', type: 'button', onclick: () => fire() }, icon('refresh', 14), 'Reset again'));
    box.focus({ preventScroll: true });
  }

  const white = paint('#f4f2ec');
  const coal = paint('#1c1b19');
  const orange = paint('#ff5c08');
  const hot = paint('#ff6a14');
  const steel: Skin = { color: paint('#cfccc4'), metal: 1, rough: 0.24 };
  const dark: Skin = { color: paint('#26241f'), rough: 0.36, coat: 0.7 };

  const brand = paint(LOGO_ORANGE);
  function mascot(m: M4, yaw: number, pitch: number, puff = 1) {
    const g = at(m, turn('y', yaw), turn('x', pitch), size(puff));
    s!.add(kit!.back, at(g, move(0, 0, -0.05)), { color: day() ? coal : paint('#0f0e0d'), rough: 0.55, coat: 0.3 });
    s!.add(kit!.plate2, at(g, move(0, 0, 0.03)), { color: brand, rough: 0.34, coat: 1, glow: 0.1, tex: kit!.mark, side: 2, box: [0, 0, 0.4907, 0.4907] });
  }
  const wideOf = () => canvas.width / Math.max(1, canvas.height);

  function idle(t: number, now: number) {
    near += ((hover ? 1 : 0) - near) * 0.14;
    const x = -0.45;
    const down = pressed ? clamp((now - pressed) / 90) : 0;
    const sink = down * 0.27;
    s!.aim({ eye: [Math.sin(t * 0.35) * 0.3, 4.0, 6.3], to: [0.42, 0.7, 0], fov: 0.5, reach: 3.4 });
    s!.floor(x + 0.6, 0, 3.7, 2.1);
    const desk = at(move(x, 0.22, 0), turn('x', 0.17));
    s!.add(kit!.foot, desk, dark);
    const pulse = 0.5 + 0.5 * Math.sin(t * 3.4);
    s!.add(kit!.glow, at(desk, move(0, 0.29, 0)), { color: hot, glow: 0.9 + pulse * 1.3 + near * 1.5 });
    const up = 0.2 + near * 0.05 + pulse * 0.012 - sink;
    s!.add(kit!.cap, at(desk, move(0, up, 0), size(1.02 + down * 0.02, 1 - down * 0.1, 1.02 + down * 0.02)), { color: orange, rough: 0.36, coat: 1, glow: 0.12 + near * 0.08, tex: kit!.reset, side: 1, box: [0, 0, 0.84, 0.42] });

    const act = t % 4.4;
    const poke = act < 2.4 ? Math.max(0, Math.sin((act / 0.8) * PI)) ** 0.7 * (act % 1.6 < 0.8 ? 1 : 0) : 0;
    const peer = smooth(span(act, 2.5, 2.8)) * (1 - smooth(span(act, 3.9, 4.2)));
    const bob = Math.sin(t * 2.1) * 0.05 + near * Math.abs(Math.sin(t * 7)) * 0.09;
    const c: V3 = [2.02 - poke * 0.16, 1.22 + bob - down * 0.1, -0.05];
    mascot(at(move(...c), turn('z', 0.1 + poke * 0.16 - peer * 0.1), size(1.3)), mix(-0.5, 0.02, peer), mix(-0.12, -0.4, peer), 1 + near * 0.06 + down * 0.1);
  }

  function dial(v: number, speed: number, wound: number, jolt: number, t: number) {
    const k = Math.max(1, 1.25 / wideOf());
    s!.aim({ eye: [Math.sin(t * 0.7) * 0.7, 0.5, 11 * k], to: [0, -0.95, 0], fov: 0.62, reach: 4.4, roll: jolt * 0.02 * Math.sin(t * 47) });
    const g = at(move(Math.sin(t * 61) * jolt * 0.06, Math.cos(t * 53) * jolt * 0.06, 0), turn('y', Math.sin(t * 0.9) * 0.16), turn('x', -0.08), turn('x', PI / 2));
    s!.add(kit!.rim, g, steel);
    s!.add(kit!.plate, at(g, move(0, 0.004, 0)), { color: day() ? paint('#fbfaf7') : paint('#191816'), rough: 0.55, coat: 0.25, tex: kit!.faces[day() ? 1 : 0], side: 1, box: [0, 0, 1.98, 1.98] });
    s!.add(kit!.coil, at(g, move(0, 0.1, 0)), { color: orange, rough: 0.28, coat: 1, coil: [wound, 1.16, 0.04] });
    const show1 = (value: number, fade: number) => {
      const a = ((225 - value * LAND * 2.7) * PI) / 180;
      const dir: V3 = [Math.cos(a), 0, -Math.sin(a)];
      s!.add(kit!.spike, at(g, limb([dir[0] * -0.42, 0.26, dir[2] * -0.42], [dir[0] * 1.72, 0.26, dir[2] * 1.72], 0.075)), { color: day() ? coal : white, rough: 0.35, coat: 0.8, fade });
    };
    show1(v, 1);
    const blur = Math.min(Math.abs(speed) / 60, 34);
    if (blur > 3) for (let i = 1; i <= 7; i++) show1(v - Math.sign(speed) * blur * (i / 7), 0.5 * (1 - i / 8));
    s!.add(kit!.hub, at(g, move(0, 0.24, 0)), { color: orange, rough: 0.3, coat: 1 });
  }

  const drop = (t: number) => (t < 0.25 ? TOP : t < 2.25 ? TOP * (1 - span(t, 0.25, 2.25)) ** 2.6 : -9 * Math.exp(-(t - 2.25) * 5) * Math.sin((t - 2.25) * 22));
  function unwind(t: number) {
    const v = drop(t);
    dial(v, t < 2.25 ? (drop(t + 0.01) - drop(t - 0.01)) / 0.02 : 0, t < 2.25 ? mix(11, 2.6, outCubic(span(t, 0.25, 2.25))) : 2.6 + Math.exp(-(t - 2.25) * 4) * Math.sin((t - 2.25) * 24) * 0.35, 1 - span(t, 0.1, 1.6), t);
    num.textContent = `${t < 2.25 ? Math.round(v).toLocaleString('en-US') : 0}%`;
    num.style.setProperty('--s', String(1 + 0.28 * clamp(v / TOP)));
    talk(line, t < 2.25 ? 'Giving it all back' : 'And it stays there');
  }

  function rocket(m: M4, fear: number, fire1: number, t: number) {
    const pale: Skin = { color: day() ? paint('#e9e7e1') : white, rough: 0.4, coat: 1 };
    const red: Skin = { color: orange, rough: 0.32, coat: 1 };
    s!.add(kit!.body, m, pale);
    s!.add(kit!.nose, m, red);
    s!.add(kit!.band, at(m, move(0, 1.6, 0), size(0.84, 1, 0.84)), steel);
    s!.add(kit!.jet, m, steel);
    for (let i = 0; i < 3; i++) s!.add(kit!.fin, at(m, turn('y', PI + (i - 1) * ((PI * 2) / 3)), move(0, 0.16, 0.5), slant(-0.75)), { color: orange, rough: 0.5, coat: 0.25 });
    const c = at(m, move(0, 0.94, 0.6), turn('z', Math.sin(t * 31) * 0.035 * fear));
    s!.add(kit!.box, c, { color: paint('#2b2925'), rough: 0.45, coat: 0.6, tex: kit!.limit, side: 2, box: [0, 0, 0.37, 0.37] });
    s!.add(kit!.strap, at(c, move(0, -0.045, 0)), red);
    for (const k of [-1, 1]) {
      s!.add(kit!.eye, at(c, move(k * 0.13, 0.15, 0.3), turn('z', k * mix(-0.55, 0.5, fear)), size(0.036 + fear * 0.02, 0.034 + fear * 0.022, 0.03)), { color: white, glow: 0.5 });
      s!.add(kit!.ball, at(c, move(k * 0.13, 0.145 - fear * 0.02, 0.33), size(0.019)), { color: coal });
    }
    if (fire1 > 0) {
      const f = fire1 * (0.86 + 0.14 * Math.sin(t * 83) + 0.08 * Math.sin(t * 131));
      s!.add(kit!.fire, at(m, move(0, -0.12, 0), size(0.27, 0.42 * f, 0.27)), { color: hot, glow: 1.1, rough: 1, still: true, fade: 0.62 });
      s!.add(kit!.fire, at(m, move(0, -0.12, 0), size(0.15, 0.25 * f, 0.15)), { color: [1, 0.82, 0.5], glow: 4, rough: 1, still: true });
    }
  }
  const smoke = () => (day() ? paint('#dcdad5') : paint('#e6e2da'));
  function puffs(t: number, power: number) {
    for (let i = 0; i < 190; i++) {
      const [born, a, r1] = [i * 0.009 * (1.2 / power), rand(i) * PI * 2, rand(i + 90)];
      const age = t - born;
      const life = 0.9 + r1 * 0.7;
      if (age <= 0 || age > life) continue;
      const k = age / life;
      const out1 = 0.25 + outCubic(k) * (1.1 + rand(i + 30) * 1.7) * power;
      const r = (0.13 + r1 * 0.2 + k * 0.34) * power;
      s!.shine([Math.cos(a) * out1, 0.1 + r * 0.55 + k * 0.4, Math.sin(a) * out1 * 0.8], r, smoke(), 0.42 * Math.min(1, k * 7) * (1 - k) ** 0.8, 0, 1);
    }
  }
  function onlooker(x: number, z: number, t: number, off: number, awe: number, up: number) {
    const hop = Math.abs(Math.sin(t * 6 + off)) * 0.13 * (1 - awe);
    const m = at(move(x, 0.42 + hop, z), size(0.8));
    mascot(m, clamp(-x * 0.3, -0.5, 0.5), mix(-0.06, -0.5, up), 1 + awe * 0.05);
  }
  const SWING = [-0.42, 0.36, -0.16, 0.46, 0];
  const REACH = [8.6, 7.9, 8.3, 7.4, 7.9];
  function count(t: number) {
    const i = Math.min(4, Math.floor(t / BEAT));
    if (i !== beat) {
      beat = i;
      pane(String(5 - i));
      talk(line, DOWN[i]);
    }
    const k = outCubic(span(t - i * BEAT, 0, 0.45));
    const off = wideOf() > 1.15 ? 1.02 : 0;
    const [a, d] = [mix(SWING[Math.max(0, i - 1)], SWING[i], k), mix(REACH[Math.max(0, i - 1)], REACH[i], k) * Math.max(1, 1.1 / wideOf())];
    s!.aim({ eye: [Math.sin(a) * d - off * Math.cos(a), 1.75, Math.cos(a) * d + off * Math.sin(a)], to: [-off * Math.cos(a), 1.12, off * Math.sin(a)], fov: 0.56, reach: 4.6 });
    s!.floor(0, 0, 4.4, 1.5);
    const fear = span(t, 0.8, 5.4);
    const hop = outBack(clamp((t - i * BEAT) / 0.3)) - 1;
    rocket(at(move(Math.sin(t * 57) * 0.012 * fear, 0.36, 0), turn('z', hop * 0.05), size(1, 1 + hop * 0.04, 1)), fear, 0, t);
    onlooker(-1.42, 0.75, t, 0, 0, 0);
    onlooker(1.42, 0.75, t, 1.3, 0, 0);
    if (t > 4.6) puffs(t - 4.6, 0.6);
  }
  const rise = (t: number) => (t < 0.45 ? 0 : 6.4 * (t - 0.45) ** 2.3);
  function lift(t: number) {
    const [y, k] = [rise(t), Math.max(1, 1.1 / wideOf())];
    const shake = (1 - span(t, 1.1, 2.1)) * 0.07;
    const to: V3 = [Math.sin(t * 71) * shake, 1.12 + Math.min(y, 9) * 0.8 + Math.cos(t * 63) * shake, 0];
    const slide = wideOf() > 1.15 ? -1.02 * (1 - smooth(span(t, 0, 0.8))) : 0;
    s!.aim({ eye: [Math.sin(t * 71) * shake + slide, 1.75 + Math.min(y, 9) * 0.35, mix(7.9, 9.6, span(t, 0.3, 1.3)) * k], to: [to[0] + slide, to[1], 0], fov: 0.56, reach: 6 });
    s!.floor(0, 0, 4.4, 1.5);
    if (t < 2.1) rocket(at(move(Math.sin(t * 77) * 0.02, 0.36 + y, 0)), 1, Math.min(outCubic(span(t, 0, 0.3)) * (1 + y * 0.12), 0.24 + y * 0.8), t);
    puffs(t + 0.35, 1.1);
    for (let i = 0; i < 90; i++) {
      const born = 0.42 + i * 0.016;
      const k1 = (t - born) / (0.75 + rand(i + 300) * 0.5);
      if (k1 <= 0 || k1 >= 1) continue;
      const r = 0.16 + rand(i + 310) * 0.16 + k1 * 0.42;
      s!.shine([(rand(i + 320) - 0.5) * (0.24 + k1 * 0.8), Math.max(0.15, -0.75 + rise(born) - k1 * 0.4), (rand(i + 330) - 0.5) * (0.24 + k1 * 0.6)], r, smoke(), 0.3 * Math.min(1, k1 * 6) * (1 - k1) ** 0.9, 0, 1);
    }
    onlooker(-1.42, 0.75, t, 0, 1, span(t, 0.5, 1.4));
    onlooker(1.42, 0.75, t, 1.3, 1, span(t, 0.5, 1.4));
    if (t > 2.12) {
      const [p, e] = [[0.4, to[1] + 1.75 * k, 0] as V3, t - 2.12];
      s!.shine(p, 0.34 * Math.sin(PI * clamp(e / 0.75)), hot, 1);
      s!.shine(p, 0.15 + outCubic(clamp(e / 0.6)) * 0.75, hot, 1 - clamp(e / 0.6), 0.09);
    }
    talk(line, t < 2.1 ? BYE[0] : BYE[1]);
  }

  function endless(t: number, y: number, drawn: number, party: boolean) {
    const ink = day() ? coal : white;
    const g = at(move(0, y, 0), turn('y', Math.sin(t * 0.6) * 0.28));
    s!.add(kit!.loop, g, { color: orange, rough: 0.26, coat: 1, glow: 0.05, run: [party ? 1 : 0.8, 3, t * 0.9], cut: drawn >= 1 ? 2 : drawn });
    if (drawn < 1) s!.add(kit!.ball, at(g, move(...curl(drawn)), size(0.2)), { color: orange, rough: 0.26, coat: 1, glow: 1 });
    for (let i = 0; i < 2; i++) {
      const come = outBack(span(t, party ? 1.1 + i * 0.14 : 0, party ? 1.6 + i * 0.14 : 0.01));
      if (come <= 0.01) continue;
      const u = (t * 0.115 + i / 2) % 1;
      const [p, q] = [curl(u), curl(u + 0.004)];
      const r = 0.6 * come;
      const hop = Math.abs(Math.sin(t * 7 + i * 2)) * 0.05;
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const [nx, ny] = [(p[1] - q[1]) / l, (q[0] - p[0]) / l];
      const away = 0.185 + r * 0.44 * (Math.abs(nx) + Math.abs(ny)) + hop * 0.5;
      const m = at(g, move(p[0] + nx * away, p[1] + ny * away, p[2]), turn('z', -nx * 0.3), size(r));
      mascot(m, Math.sin(t * 1.3 + i * 2) * 0.22, -0.05);
    }
    return ink;
  }
  function end(t: number) {
    const k = Math.max(1, 1.45 / wideOf());
    s!.aim({ eye: [0, 0.5, mix(6.4, 8.4, outCubic(clamp(t / 1.4))) * k], to: [0, -0.62, 0], fov: 0.6, reach: 3.6 });
    const ink = endless(t, 0.25, smooth(clamp(t / 0.95)), true);
    for (let i = 0; i < 110; i++) {
      const e = t - 0.85 - rand(i + 400) * 0.25;
      if (e < 0) continue;
      const a = rand(i) * PI * 2;
      const v = 1.6 + rand(i + 50) * 4.4;
      const slow = 1 - Math.exp(-e * 1.5);
      const y = 0.4 + (2.2 + rand(i + 77) * 4.2) * slow * 0.72 - 0.62 * e * e * (0.5 + rand(i + 9) * 0.5);
      if (y < -5) continue;
      s!.add(kit!.chip, at(move(Math.cos(a) * v * slow, y, Math.sin(a) * v * slow * 0.55), turn('x', e * (3 + rand(i + 5) * 6)), turn('y', e * (2 + rand(i + 6) * 5) + i)), { color: i % 5 < 3 ? orange : ink, rough: 0.5, coat: 0.4 });
    }
  }
  function calm1(t: number) {
    s!.aim({ eye: [0, 2.1, 7.9], to: [0, 1.16, 0], fov: 0.46, reach: 3.4 });
    s!.floor(0, 0, 3.4, 2);
    endless(t + 3, 1.18, 1, false);
  }

  const PLAY: Record<Scene, (t: number, now: number) => void> = { idle, count, lift, unwind, end, rest: calm1 };
  function frame(now: number) {
    if (gone) return;
    loop = requestAnimationFrame(frame);
    const t = (now - began) / 1000;
    if (scene === 'idle') talk(say, CALL);
    if (!s || !canvas.isConnected) return;
    const host = canvas.parentElement!;
    const [w, hh] = [host.clientWidth, host.clientHeight];
    if (!w || !hh) return;
    s.fit(w, hh, Math.min(window.devicePixelRatio || 1, host === show ? 1.5 : 2, 2600 / w));
    s.day = day();
    PLAY[scene](Math.max(0, still ? 1 : t), now);
    s.render();
    if (LAST[scene] && t >= LAST[scene] && !busy) {
      if (scene === 'end') leave();
      else if (scene === 'count') {
        const kept = [...panes.children];
        enter('lift');
        panes.append(...kept.slice(-1));
        panes.querySelector('.lx-digit')?.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(1.5)', opacity: 0 }], { duration: 420, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'both' });
      } else {
        const next = NEXT[scene];
        wipe(mid(), mid, () => enter(next));
      }
    }
  }

  const tick = window.setInterval(() => {
    if (!clock.isConnected) return;
    left = Math.max(0, left - 1);
    clock.textContent = `${Math.floor(left / 3600)}:${String(Math.floor(left / 60) % 60).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
  }, 1000);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    e.preventDefault();
    if (show.isConnected) skip();
    else close();
  };
  function close() {
    if (gone) return;
    gone = true;
    cancelAnimationFrame(loop);
    timers.forEach((t) => window.clearTimeout(t));
    window.clearInterval(tick);
    document.removeEventListener('keydown', onKey, true);
    show.remove();
    wash.remove();
    bare();
    back.remove();
    s?.end();
  }
  press.addEventListener('pointerenter', () => { hover = true; });
  press.addEventListener('pointerleave', () => { hover = false; });
  back.addEventListener('mousedown', (e) => {
    if (e.target === back && !busy) close();
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(back);
  box.focus({ preventScroll: true });
  loop = requestAnimationFrame(frame);
}
