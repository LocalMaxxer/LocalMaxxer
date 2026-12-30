const ABOUT = /\b(re)?(design|designed|layout|interface|ui|gui|theme|style|styles|styled|styling|colou?rs?|fonts?|logo|look|looks|looking|plain|ugly|pretty|beautiful|modern|polished|nicer|prettier|aussehen|gestaltung|farben?|schrift|schön|schöner|hübsch|hässlich)\b/i;

export const aboutLooks = (ask: string): boolean => ABOUT.test(ask);

export const DESIGN = `((own) => {
  const W = innerWidth, H = innerHeight;
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const seen = new Map();
  const rgba = (c) => {
    if (seen.has(c)) return seen.get(c);
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = '#000';
    pen.fillStyle = c;
    pen.fillRect(0, 0, 1, 1);
    const d = pen.getImageData(0, 0, 1, 1).data;
    const v = [d[0], d[1], d[2], d[3] / 255];
    seen.set(c, v);
    return v;
  };
  const hex = (c) => {
    const [r, g, b, a] = typeof c === 'string' ? rgba(c) : c;
    const h = '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    return a > 0.97 ? h : h + ' at ' + Math.round(a * 100) + '%';
  };
  const px = (v) => Math.round(parseFloat(v) * 10) / 10 || 0;
  const box = (el) => el.getBoundingClientRect();
  const all = Array.from(document.querySelectorAll('body *')).slice(0, 7000);
  const list = [];
  for (const el of all) {
    const r = box(el);
    if (r.width < 2 || r.height < 2) continue;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || Number(s.opacity) < 0.05) continue;
    list.push({ el, r, s });
  }
  const add = (m, k, n) => m.set(k, (m.get(k) || 0) + n);
  const top = (m, n) => Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, n);
  const under = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage !== 'none') return { image: s.backgroundImage };
      const c = rgba(s.backgroundColor);
      if (c[3] > 0.6) return { c };
    }
    return { c: [255, 255, 255, 1] };
  };
  const paint = new Map();
  const grads = new Map();
  const back = scrollY;
  let dots = 0;
  for (let k = 0; k < 4 && k * H < document.documentElement.scrollHeight; k++) {
    scrollTo(0, k * H);
    for (let y = 0.04; y < 1; y += 0.08) {
      for (let x = 0.03; x < 1; x += 0.05) {
        const el = document.elementFromPoint(W * x, H * y);
        if (!el) continue;
        dots += 1;
        const u = under(el);
        if (u.c) add(paint, hex(u.c), 1);
        else if (/gradient/.test(u.image)) add(grads, u.image.replace(/\\s+/g, ' ').slice(0, 150), 1);
      }
    }
  }
  scrollTo(0, back);
  const inks = new Map(), faces = new Map(), sizes = new Map();
  const first = (f) => f.split(',')[0].replace(/["']/g, '').trim();
  for (const { el, s } of list) {
    let n = 0;
    for (const c of el.childNodes) if (c.nodeType === 3) n += c.data.trim().length;
    if (!n) continue;
    add(inks, hex(s.color), n);
    add(faces, first(s.fontFamily), n);
    add(sizes, px(s.fontSize) + 'px weight ' + s.fontWeight, n);
  }
  const type = (s) => px(s.fontSize) + 'px, weight ' + s.fontWeight + ', line height ' + (s.lineHeight === 'normal' ? 'normal' : (parseFloat(s.lineHeight) / parseFloat(s.fontSize)).toFixed(2)) + (parseFloat(s.letterSpacing) ? ', letter spacing ' + px(s.letterSpacing) + 'px' : '') + ', ' + hex(s.color) + (s.textAlign === 'center' ? ', centered' : '') + (s.textTransform !== 'none' ? ', ' + s.textTransform : '');
  const line = (s) => (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' && rgba(s.borderTopColor)[3] > 0.02 ? px(s.borderTopWidth) + 'px ' + hex(s.borderTopColor) : 'none');
  const fill = (s) => (/gradient/.test(s.backgroundImage) ? s.backgroundImage.replace(/\\s+/g, ' ').slice(0, 110) : rgba(s.backgroundColor)[3] < 0.02 ? 'none' : hex(s.backgroundColor));
  const shade = (s) => (s.boxShadow === 'none' ? '' : ', shadow ' + s.boxShadow.replace(/(rgba?|oklch|lab|color|oklab)\\([^)]*\\)/g, (c) => hex(c)).slice(0, 110));
  const pad = (s) => [s.paddingTop, s.paddingRight].map((v) => px(v) + 'px').join(' ');
  const out = [];
  const say = (k, v) => { if (v) out.push(k + ': ' + v); };
  say('Surfaces by area', top(paint, 6).filter((e) => e[1] / dots > 0.01).map(([c, n]) => c + ' ' + Math.round((100 * n) / dots) + '%').join(', '));
  say('Gradients', top(grads, 2).map((e) => e[0]).join(' ; '));
  say('Text colors', top(inks, 5).map((e) => e[0]).join(', '));
  const loud = new Map();
  for (const { s, r } of list) for (const c of [s.backgroundColor, s.color, s.borderTopColor]) { const v = rgba(c); if (v[3] > 0.5 && Math.max(v[0], v[1], v[2]) - Math.min(v[0], v[1], v[2]) > 60) add(loud, hex(v), c === s.backgroundColor ? Math.min(40, 1 + (r.width * r.height) / 4000) : 1); }
  say('Accent colors', top(loud, 5).map((e) => e[0]).join(', '));
  say('Fonts', top(faces, 3).map((e) => e[0]).join(', ') + (document.querySelector('link[href*="fonts.googleapis"]') ? ' (from ' + document.querySelector('link[href*="fonts.googleapis"]').href.slice(0, 160) + ')' : ''));
  say('Text sizes', top(sizes, 5).map((e) => e[0]).join(' | '));
  for (const h of ['h1', 'h2', 'h3']) { const f = list.find((x) => x.el.matches(h) && x.el.innerText.trim()); if (f) say(h, type(f.s)); }
  const press = new Map();
  for (const { el, r, s } of list) {
    if (!el.matches('button, [role=button], input[type=submit], input[type=button], a') || r.height < 20 || r.height > 90 || r.width > 420) continue;
    const words = (el.innerText || el.value || '').trim();
    if (!words || words.length > 40 || el.matches('a') && fill(s) === 'none' && line(s) === 'none') continue;
    const k = 'background ' + fill(s) + ', text ' + hex(s.color) + ' ' + px(s.fontSize) + 'px weight ' + s.fontWeight + ', height ' + Math.round(r.height) + 'px, padding ' + pad(s) + ', corners ' + s.borderTopLeftRadius + ', border ' + line(s) + shade(s);
    const old = press.get(k);
    if (old) old.n += 1;
    else press.set(k, { n: 1, words });
  }
  Array.from(press.entries()).sort((a, b) => b[1].n - a[1].n).slice(0, 3).forEach(([k, v], i) => say(i ? 'Button ' + (i + 1) : 'Buttons', '“' + v.words.replace(/\\s+/g, ' ').slice(0, 24) + '” ' + k + (v.n > 1 ? ' (' + v.n + ' times)' : '')));
  const field = list.find((x) => x.el.matches('input:not([type=hidden]):not([type=checkbox]):not([type=submit]):not([type=button]), textarea, select'));
  if (field) say('Fields', 'height ' + Math.round(field.r.height) + 'px, background ' + fill(field.s) + ', border ' + line(field.s) + ', corners ' + field.s.borderTopLeftRadius + ', padding ' + pad(field.s) + ', text ' + px(field.s.fontSize) + 'px');
  const cards = new Map();
  for (const { el, r, s } of list) {
    if (!el.matches('div, article, section, li, a, form, table') || r.width < 150 || r.width > W * 0.92 || r.height < 60 || r.height > 1200) continue;
    if (parseFloat(s.borderTopLeftRadius) < 2 && s.boxShadow === 'none' || fill(s) === 'none' && line(s) === 'none' && s.boxShadow === 'none') continue;
    const k = 'background ' + fill(s) + ', border ' + line(s) + ', corners ' + s.borderTopLeftRadius + ', padding ' + pad(s) + shade(s);
    const old = cards.get(k);
    if (old) old.n += 1;
    else cards.set(k, { n: 1, r });
  }
  Array.from(cards.entries()).sort((a, b) => b[1].n * b[1].r.width - a[1].n * a[1].r.width).slice(0, 3).forEach(([k, v]) => say('Card', k + ' (' + v.n + ' times, about ' + Math.round(v.r.width) + ' x ' + Math.round(v.r.height) + 'px)'));
  const bar = list.find((x) => x.el.matches('header, nav, [role=banner], div') && x.r.top + scrollY < 60 && x.r.width > W * 0.75 && x.r.height > 36 && x.r.height < 130);
  if (bar) say('Top bar', Math.round(bar.r.height) + 'px high, background ' + fill(bar.s) + ', bottom border ' + (parseFloat(bar.s.borderBottomWidth) > 0 ? px(bar.s.borderBottomWidth) + 'px ' + hex(bar.s.borderBottomColor) : 'none') + (/sticky|fixed/.test(bar.s.position) ? ', stays on top while scrolling' : '') + (bar.s.backdropFilter && bar.s.backdropFilter !== 'none' ? ', ' + bar.s.backdropFilter : ''));
  const side = list.find((x) => x.el.matches('aside, nav, div') && x.r.width > 48 && x.r.width < 380 && x.r.height > H * 0.8 && (x.r.left < 4 || x.r.right > W - 4) && (fill(x.s) !== 'none' || parseFloat(x.s.borderRightWidth) > 0));
  if (side) say('Side bar', Math.round(side.r.width) + 'px wide on the ' + (side.r.left < 4 ? 'left' : 'right') + ', background ' + fill(side.s));
  const wide = new Map();
  for (const { r } of list) if (r.width > 560 && r.width < W - 60 && Math.abs(r.left - (W - r.right)) < 6) add(wide, Math.round(r.width), 1);
  if (wide.size) say('Content width', top(wide, 1)[0][0] + 'px, centered');
  let root = document.querySelector('main') || document.body;
  for (let i = 0; i < 8; i++) { const kids = Array.from(root.children).filter((c) => box(c).height > 40 && box(c).width > 100); if (kids.length === 1) root = kids[0]; else break; }
  const parts = Array.from(root.children).filter((c) => box(c).height > 40 && box(c).width > 100).slice(0, 9).map((c) => {
    const r = box(c);
    const h = c.matches('h1, h2, h3') ? c : c.querySelector('h1, h2, h3');
    let grid = '';
    for (const g of [c, ...Array.from(c.querySelectorAll('div, ul, section, ol')).slice(0, 80)]) {
      const s = getComputedStyle(g);
      if (!/grid|flex/.test(s.display) || s.flexDirection === 'column') continue;
      const kids = Array.from(g.children).map(box).filter((k) => k.width > 120 && k.height > 60);
      const row = kids.filter((k) => Math.abs(k.top - kids[0].top) < 8);
      if (row.length > 1) { grid = row.length + ' columns (' + row.slice(0, 5).map((k) => Math.round(k.width)).join(', ') + 'px, gap ' + (px(s.columnGap) || 0) + 'px)'; break; }
    }
    return Math.round(r.height) + 'px high' + (h && h.innerText.trim() ? ' “' + h.innerText.trim().replace(/\\s+/g, ' ').slice(0, 50) + '”' : '') + (grid ? ', ' + grid : '');
  });
  if (parts.length > 1) say('From top to bottom', parts.map((p, i) => (i + 1) + '. ' + p).join(' | '));
  const bad = [];
  if (own) {
    const gone = Array.from(document.images).filter((i) => i.complete && !i.naturalWidth);
    if (gone.length) bad.push('these images do not load: ' + gone.slice(0, 5).map((i) => i.getAttribute('src')).join(', '));
    const light = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const dim = new Map();
    for (const { el, s } of list) {
      if (!Array.from(el.childNodes).some((c) => c.nodeType === 3 && c.data.trim().length > 1)) continue;
      const u = under(el);
      if (!u.c) continue;
      const [a, b] = [light(rgba(s.color)), light(u.c)];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 3) dim.set(hex(s.color) + ' on ' + hex(u.c), el.innerText.trim().replace(/\\s+/g, ' ').slice(0, 30));
    }
    if (dim.size) bad.push('hard to read: ' + Array.from(dim.entries()).slice(0, 4).map(([k, t]) => '“' + t + '” is ' + k).join('; '));
    if (document.documentElement.scrollWidth > W + 4) { const far = list.filter((x) => x.r.right > W + 4).sort((a, b) => b.r.right - a.r.right)[0]; bad.push('the page is wider than the window' + (far ? ', because of <' + far.el.tagName.toLowerCase() + (far.el.className && typeof far.el.className === 'string' ? ' class="' + far.el.className.slice(0, 40) + '"' : '') + '>' : '')); }
    if (top(faces, 1)[0] && /^(times|times new roman|serif)$/i.test(top(faces, 1)[0][0])) bad.push('the text uses the plain default font of the browser');
    const raw = list.filter((x) => x.el.matches('button, input, select') && /outset|inset/.test(x.s.borderTopStyle));
    if (raw.length) bad.push(raw.length + ' controls still have the plain default look of the browser');
    const logo = Array.from(document.images).filter((i) => /logo|brand|icon/i.test((i.getAttribute('src') || '') + ' ' + i.alt)).map((i) => Math.round(box(i).width) + ' x ' + Math.round(box(i).height) + 'px')[0];
    if (logo) say('Logo', 'shown at ' + logo);
  }
  return out.join('\\n') + (own ? '\\nFaults: ' + (bad.length ? bad.join('. ') : 'none found') : '');
})`;
