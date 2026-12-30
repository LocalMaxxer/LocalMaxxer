import { BaseWindow, BrowserWindow, Rectangle, WebContentsView, app, clipboard, session } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as fs from 'fs';
import * as path from 'path';
import { FarPage, farTargets } from './farPage';
import { reachesLocal } from './localNet';
import { DESIGN, aboutLooks } from './design';

const SEARCH = {
  google: 'https://www.google.com/search?hl=en&q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
  brave: 'https://search.brave.com/search?q=',
};
type Site = keyof typeof SEARCH;
export type SearchEngine = Site | 'mixed';
export const isEngine = (v: unknown): v is SearchEngine => v === 'mixed' || (typeof v === 'string' && Object.hasOwn(SEARCH, v));
const WRAPPED = /^https:\/\/www\.google\.[^/]+\/goto\?/;
const resting = new Map<Site, number>();
const REST = 15 * 60_000;

function searchOrder(first: SearchEngine): Site[] {
  const all = (Object.keys(SEARCH) as Site[]).map((s) => ({ s, at: (first === s ? -1 : Math.random()) + ((resting.get(s) ?? 0) > Date.now() ? 2 : 0) }));
  return all.sort((a, b) => a.at - b.at).map((x) => x.s);
}

const REJECT = `(() => {
  if (!/^consent\\./.test(location.hostname)) return false;
  const all = [...document.querySelectorAll('button, input[type=submit]')];
  const no = all.find((b) => /^(reject all|alle ablehnen|tout refuser|rechazar todo|rifiuta tutto|rejeitar tudo|alles afwijzen|odbij sve|odrzuc wszystko|odrzuć wszystko)$/i.test((b.innerText || b.value || '').trim())) ?? all[0];
  no?.click();
  return !!no;
})()`;

const PARTITION = 'persist:lmx-agent';
const MAX_TEXT = 4_000;
const MAX_ELEMENTS = 50;

function chromeUA(): string {
  const v = process.versions.chrome ?? '140.0.0.0';
  const major = v.split('.')[0];
  const os = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

const SNAPSHOT = `((maxText, maxEls, focus, from) => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  document.querySelectorAll('[data-lmx-ref]').forEach((e) => e.removeAttribute('data-lmx-ref'));
  const sel = 'a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=combobox], [contenteditable=true]';
  const said = (el) => (el.innerText || '').replace(/\\s+/g, ' ').trim();
  const roles = /^(row|option|switch|radio|treeitem|textbox|searchbox|menuitemradio|menuitemcheckbox)$/;
  const plain = (el) => {
    const tag = el.tagName;
    if (/^(HTML|HEAD|BODY|SCRIPT|STYLE|OPTION|IFRAME|TEXTAREA)$/.test(tag) || el instanceof SVGElement) return false;
    const up = el.parentElement ? getComputedStyle(el.parentElement).cursor : '';
    const cur = getComputedStyle(el).cursor;
    const clicks = tag === 'SUMMARY' || el.hasAttribute('onclick') || cur === 'pointer' && (up !== 'pointer' || roles.test(el.getAttribute('role') || ''));
    const types = !clicks && (el.isContentEditable ? !(el.parentElement && el.parentElement.isContentEditable) : cur === 'text' && up !== 'text');
    if (!clicks && !types || el.parentElement && el.parentElement.closest('[data-lmx-ref]:not([data-lmx-ref=""])')) return false;
    const words = said(el);
    if (types) return el.isContentEditable || words.length > 0 && words.length <= 60;
    if (!words) return !!(el.getAttribute('aria-label') || el.getAttribute('title'));
    let inner = 0;
    for (const c of el.querySelectorAll(sel)) inner += said(c).length;
    return !inner || words.length - inner > 2;
  };
  const els = [];
  let n = 0;
  let more = 0;
  const all = document.querySelectorAll('*');
  for (const el of all.length <= 12000 ? all : document.querySelectorAll(sel)) {
    if (n >= 800) break;
    const real = el.matches(sel);
    if (!real && !plain(el) || !vis(el)) continue;
    n += 1;
    el.setAttribute('data-lmx-ref', String(n));
    const r = el.getBoundingClientRect();
    if (els.length >= maxEls || r.bottom < -200 || r.top > innerHeight * 3) {
      more += 1;
      continue;
    }
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? (type || 'text') + ' field' : tag === 'textarea' || el.isContentEditable ? 'text area' : tag === 'select' ? 'dropdown' : real ? tag : 'item');
    const name = (el.getAttribute('aria-label') || el.innerText || (type === 'password' ? '' : el.value) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    const val = (tag === 'input' || tag === 'textarea') && type !== 'password' && el.value ? ' = "' + String(el.value).slice(0, 40) + '"' : '';
    if (name || tag !== 'a') els.push('[' + n + '] ' + role + (name ? ' "' + name + '"' : '') + val);
  }
  if (more) els.push('(' + more + ' more, use find to get them)');
  let pick = null;
  let best = 0;
  for (const c of document.querySelectorAll('main, [role="main"], article')) { const n = (c.innerText || '').length; if (n > best) { best = n; pick = c; } }
  const bodyN = document.body ? (document.body.innerText || '').length : 0;
  if (!pick || (best < 1500 && bodyN > best * 2)) pick = document.body;
  let text = '';
  if (pick) {
    const out = [];
    const few = pick.getElementsByTagName('*').length <= 15000;
    const size = (pick.innerText || '').length;
    const line = () => { if (out.length && !out[out.length - 1].endsWith('\\n')) out.push('\\n'); };
    const go = (node, pre) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) {
          if (c.data) out.push(pre ? c.data : c.data.replace(/\\s+/g, ' '));
          continue;
        }
        if (c.nodeType !== 1) continue;
        const tag = c.tagName.toUpperCase();
        if (/^(SCRIPT|STYLE|NOSCRIPT|SVG|IFRAME|NAV|FOOTER|TEMPLATE)$/.test(tag) || c.getAttribute('aria-hidden') === 'true') continue;
        if (tag === 'FORM' && (c.innerText || '').length < size * 0.4) continue;
        if (tag === 'BR') {
          out.push('\\n');
          continue;
        }
        const css = few ? getComputedStyle(c) : null;
        if (css && /^(absolute|fixed)$/.test(css.position) && (css.display === 'none' || css.visibility === 'hidden')) continue;
        const show = css ? css.display : /^(A|ABBR|B|BDI|CITE|CODE|EM|FONT|I|KBD|LABEL|MARK|Q|S|SMALL|SPAN|STRONG|SUB|SUP|TIME|U)$/.test(tag) ? 'inline' : /^(TD|TH)$/.test(tag) ? 'table-cell' : 'block';
        const cell = show === 'table-cell';
        const block = !cell && !show.startsWith('inline') && show !== 'contents';
        if (block) line();
        go(c, css ? /^(pre|break-spaces)/.test(css.whiteSpace) : pre || tag === 'PRE');
        if (block) line();
        else if (cell && c.nextElementSibling) out.push(' | ');
        else if (show !== 'inline' && show !== 'contents') out.push(' ');
      }
    };
    go(pick, false);
    text = out.join('').replace(/[ \\t]{2,}/g, ' ').replace(/ ?\\n ?/g, '\\n').replace(/\\|\\n(\\| ?)*/g, '| ').replace(/(\\| )+(?=\\| )/g, '').replace(/\\n(\\| ?)+/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  }
  const blocked = /unusual traffic|captcha|are you a robot|verify you are human|press and hold/i.test((document.body && document.body.innerText || '').slice(0, 4000));
  const total = text.length;
  if (from > 0) {
    text = text.slice(from);
    return { title: document.title, url: location.href, text: text.slice(0, maxText), cut: text.length > maxText, elements: els, blocked, total, from };
  }
  if (text.length > maxText && focus) {
    const stop = new Set('the and for what how does with from that this are you your need there which when where who why can get about into have has was were will would should could much many more most than then them they their its also any all not but our out use using used like just only some such into over under after before between both each other same very what whats does did done find tell give list show make best'.split(' '));
    const terms = Array.from(new Set((focus.toLowerCase().match(/[\\p{L}\\p{N}]{3,}/gu) || []).filter((w) => !stop.has(w)).map((w) => w.slice(0, 6))));
    if (terms.length) {
      const blocks = text.split(/\\n+/).map((s) => s.trim()).filter(Boolean);
      const keep = new Set();
      let used = 0;
      for (let i = 0; i < blocks.length && used < maxText * 0.12; i++) { keep.add(i); used += blocks[i].length + 1; }
      const scored = blocks.map((b, i) => { const l = b.toLowerCase(); let s = 0; for (const t of terms) if (l.includes(t)) s += 1; if (s && /\\d/.test(b)) s += 0.5; return { i, s: s / Math.sqrt(1 + b.length / 500) }; }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
      for (const x of scored) {
        if (used >= maxText) break;
        for (const j of [x.i, x.i + 1]) {
          if (j < blocks.length && !keep.has(j) && used < maxText) { keep.add(j); used += blocks[j].length + 1; }
        }
      }
      const parts = [];
      let prev = -1;
      for (const i of Array.from(keep).sort((a, b) => a - b)) { if (prev >= 0 && i > prev + 1) parts.push('…'); parts.push(blocks[i]); prev = i; }
      return { title: document.title, url: location.href, text: parts.join('\\n').slice(0, maxText + 400), cut: true, focused: true, elements: els, blocked, total, from: 0 };
    }
  }
  return { title: document.title, url: location.href, text: text.slice(0, maxText), cut: text.length > maxText, elements: els, blocked, total, from: 0 };
})`;

const CONSENT = `(() => {
  const ids = ['#onetrust-accept-btn-handler', '#accept-recommended-btn-handler', '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll', '#CybotCookiebotDialogBodyButtonAccept', '#didomi-notice-agree-button', '.fc-cta-consent', '#L2AGLb', 'button[data-testid="uc-accept-all-button"]', '.cky-btn-accept', '#truste-consent-button', '.qc-cmp2-summary-buttons button[mode="primary"]', 'button.sp_choice_type_11', '#wt-cli-accept-all-btn', '.osano-cm-accept-all', '#axeptio_btn_acceptAll', '.iubenda-cs-accept-btn', '#hs-eu-confirmation-button', '.cc-allow', '.cc-accept-all', '.cc-dismiss', '[data-cookiefirst-action="accept"]', '.js-accept-cookies', '.cookie-accept', '#cookie-accept', '#acceptAllButton', '[data-action="accept-all"]'];
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== 'hidden'; };
  for (const s of ids) { const el = document.querySelector(s); if (el && shown(el)) { el.click(); return s; } }
  const words = /^(accept|accept all|accept all cookies|accept cookies|accept and close|accept and continue|accept & close|accept & continue|allow|allow all|allow all cookies|allow cookies|agree|i agree|agree and close|agree and continue|agree & close|agree & continue|i accept|yes, i agree|got it|ok|okay|i understand|continue|alle akzeptieren|akzeptieren|alle zulassen|zustimmen|tout accepter|accepter|accepter et fermer|j'accepte|aceptar|aceptar todo|aceptar todas|accetta|accetta tutto|accetta tutti|aceitar|aceitar todos|alles accepteren|accepteren|zaakceptuj|zaakceptuj wszystko|prihvati|prihvati sve|прихвати|прихвати све|принять|принять все|souhlasím|elfogadom|kabul et)$/i;
  const hint = /cookie|consent|gdpr|privacy|cmp|terms|tos|banner|notice/i;
  const inBox = (el) => {
    for (let p = el.parentElement, d = 0; p && p !== document.body && d < 14; p = p.parentElement, d++) {
      const tag = ((p.id || '') + ' ' + (typeof p.className === 'string' ? p.className : '') + ' ' + (p.getAttribute('aria-label') || '')).toLowerCase();
      if (hint.test(tag)) return true;
      const cs = getComputedStyle(p);
      if ((cs.position === 'fixed' || cs.position === 'sticky' || p.getAttribute('role') === 'dialog' || p.tagName === 'DIALOG') && /cookie|privacy|consent|terms|personal data|partners|tracking/i.test((p.innerText || '').slice(0, 2000))) return true;
    }
    return false;
  };
  for (const el of document.querySelectorAll('button, [role=button], input[type=button], input[type=submit], a')) {
    const t = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().replace(/[.!]$/, '');
    if (!t || t.length > 40 || !words.test(t) || !shown(el) || !inBox(el)) continue;
    el.click();
    return t;
  }
  return '';
})()`;

const RESULTS = `(() => {
  const out = [];
  const seen = new Set();
  const host = location.hostname.replace(/^www\\./, '');
  const real = (href) => {
    try {
      const u = new URL(href);
      const q = u.searchParams;
      const b = /(^|\\.)bing\\.com$/.test(u.hostname) && u.pathname.startsWith('/ck/') ? q.get('u') : null;
      if (b && b.startsWith('a1')) return new TextDecoder().decode(Uint8Array.from(atob(b.slice(2).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
      if (/(^|\\.)google\\./.test(u.hostname) && u.pathname === '/url') return q.get('q') || q.get('url') || href;
      if (/(^|\\.)duckduckgo\\.com$/.test(u.hostname) && u.pathname.startsWith('/l/')) return q.get('uddg') || href;
    } catch {}
    return href;
  };
  const add = (a, s, name, site) => {
    const href = a ? real(a.href) : '';
    if (!/^https?:/.test(href) || seen.has(href)) return;
    try { const u = new URL(href); if (u.hostname.endsWith(host) && u.pathname !== '/goto') return; } catch { return; }
    const title = (name || a.innerText || '').trim();
    if (title.length < 3) return;
    seen.add(href);
    out.push({ title, url: href, site: site || '', snippet: s ? (s.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 260) : '' });
  };
  document.querySelectorAll('article[data-testid="result"]').forEach((r) => add(r.querySelector('a[data-testid="result-title-a"]'), r.querySelector('[data-result="snippet"]')));
  document.querySelectorAll('li.b_algo').forEach((r) => add(r.querySelector('h2 a'), r.querySelector('.b_caption p, p')));
  document.querySelectorAll('#results .snippet, [data-type="web"]').forEach((r) => add(r.querySelector('a[href^="http"]'), r.querySelector('.snippet-description, .generic-snippet, p')));
  document.querySelectorAll('#search h3, #rso h3').forEach((t) => {
    const a = t.closest('a[href]');
    if (!a || a.closest('#tads, #bottomads')) return;
    let box = a;
    for (let i = 0; i < 6 && box.parentElement && (box.innerText || '').length < t.innerText.length + 120; i++) box = box.parentElement;
    const rest = (box.innerText || '').replace(a.innerText || '', '').trim();
    const site = /(?:[a-z0-9-]+\\.)+[a-z]{2,}/i.exec(a.querySelector('cite')?.innerText || box.querySelector('cite')?.innerText || '');
    if (site) add(a, { innerText: rest }, t.innerText, site[0].toLowerCase());
  });
  if (out.length < 3) document.querySelectorAll('a[href^="http"]').forEach((a) => { if (out.length < 6 && (a.innerText || '').trim().length > 25) add(a, null); });
  const blocked = !out.length && (location.pathname.startsWith('/sorry') || /unusual traffic|captcha|are you a robot|verify you are human|one last step|solve the challenge|confirm this search was made by a human|request has been refused/i.test((document.body && document.body.innerText || '').slice(0, 4000)));
  return { results: out.slice(0, 6), blocked };
})()`;

interface Tab {
  view: WebContentsView;
  parent: BaseWindow | null;
  cdp: boolean;
  notes: string[];
  far?: FarPage;
}

const urlOf = (t: Tab): string => t.far?.url ?? t.view.webContents.getURL();
const titleOf = (t: Tab): string => t.far?.title ?? t.view.webContents.getTitle();

export interface BrowserState {
  tabs: { title: string; url: string; loading: boolean }[];
  active: number;
  busy: string | null;
}

export interface BrowserResult {
  ok: boolean;
  text: string;
  title: string;
  path?: string;
}

const VERB: Record<string, string> = { search: 'searching the web', open: 'opening a page', newtab: 'opening a page', read: 'reading the page', find: 'searching the page', click: 'clicking', rightclick: 'right-clicking', hover: 'hovering', type: 'typing', select: 'choosing an option', key: 'pressing a key', copy: 'copying', scroll: 'scrolling', back: 'going back', download: 'downloading', upload: 'uploading a file', tab: 'switching tabs', close: 'closing a tab', tabs: 'checking tabs' };

const KEYS: Record<string, [string, string, number]> = {
  enter: ['Enter', 'Enter', 13], return: ['Enter', 'Enter', 13], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
  backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40],
  left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39], arrowup: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40],
  arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39], space: [' ', 'Space', 32], pageup: ['PageUp', 'PageUp', 33],
  pagedown: ['PageDown', 'PageDown', 34], home: ['Home', 'Home', 36], end: ['End', 'End', 35],
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function hostName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

export function onThisPc(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'file:' || /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(u.hostname) || u.hostname.endsWith('.localhost');
  } catch {
    return false;
  }
}

function localFile(raw: string, workspace?: string): string | null {
  const t = raw.trim().replace(/^["']|["']$/g, '');
  let p = t;
  if (/^file:/i.test(t)) {
    try {
      p = fileURLToPath(t);
    } catch {
      p = decodeURIComponent(t.replace(/^file:\/*/i, process.platform === 'win32' ? '' : '/'));
    }
  } else if (/^[a-z][a-z0-9+.-]+:/i.test(t)) return null;
  const full = path.isAbsolute(p) ? p : workspace ? path.resolve(workspace, p) : null;
  if (!full) return null;
  if (fs.existsSync(full)) return full;
  const near = workspace ? path.join(workspace, path.basename(p)) : '';
  if (near && path.extname(near) && fs.existsSync(near)) return near;
  return path.isAbsolute(p) ? full : null;
}

export const agentSessions = new Set<Electron.Session>();

export class AgentBrowser {
  engine: SearchEngine = 'mixed';
  private links = new Map<string, string>();
  private linked = 0;
  used = Date.now();
  private clip = '';
  private tabs: Tab[] = [];
  private active = -1;
  private host: BrowserWindow | null = null;
  private shadow: BaseWindow | null = null;
  private bounds: Rectangle | null = null;
  private busy: string | null = null;
  private onState: (s: BrowserState) => void;
  private sesReady = false;
  private downloadDir = '';
  private lastDownload: { url: string; resolve: (p: string | null) => void } | null = null;
  private pageDownload = false;
  /** Addresses the user typed or the AI opened. Everything else a page asks for must not be a local device. */
  private asked = new Set<string>();
  private from = 0;
  private failed = '';
  private status = 0;
  private typed: { ref: number; text: string } | null = null;

  constructor(onState: (s: BrowserState) => void, private readonly partition = PARTITION) {
    this.onState = onState;
  }

  private ses() {
    const s = session.fromPartition(this.partition);
    if (this.sesReady) return s;
    this.sesReady = true;
    agentSessions.add(s);
    s.setUserAgent(chromeUA(), 'en-US,en;q=0.9');
    s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    s.setPermissionCheckHandler(() => false);
    s.on('will-download', (e, item) => {
      const want = this.lastDownload;
      const name = item.getFilename().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'download';
      if (!want || item.getURLChain()[0] !== want.url) {
        // The page started this one, so the user decides in a save dialog. One at a time, so a page cannot flood the screen.
        if (this.pageDownload) {
          e.preventDefault();
          return;
        }
        this.pageDownload = true;
        item.setSaveDialogOptions({ title: 'A web page wants to save a file', defaultPath: path.join(app.getPath('downloads'), name) });
        item.once('done', () => (this.pageDownload = false));
        return;
      }
      fs.mkdirSync(this.downloadDir, { recursive: true });
      let target = path.join(this.downloadDir, name);
      for (let i = 1; fs.existsSync(target); i++) target = path.join(this.downloadDir, `${path.parse(name).name} (${i})${path.parse(name).ext}`);
      item.setSavePath(target);
      item.once('done', (_ev, state) => {
        this.lastDownload = null;
        want.resolve(state === 'completed' ? target : null);
      });
    });
    // Links, redirects and page scripts must not reach local devices either. Pages of this PC may use this PC, so an own project keeps working.
    s.webRequest.onBeforeRequest((d, cb) => {
      const from = d.resourceType === 'mainFrame' ? '' : ((d.resourceType === 'subFrame' ? d.frame?.parent : d.frame)?.url ?? '');
      const own = onThisPc(from);
      const near = !from || own || (URL.canParse(from) && this.asked.has(new URL(from).host));
      if (!/^(https?|wss?):/i.test(d.url) || (own && onThisPc(d.url)) || (near && this.asked.has(new URL(d.url).host))) cb({});
      else void this.local(d.url).then((cancel) => cb({ cancel }));
    });
    return s;
  }

  private local(url: string): Promise<boolean> {
    return reachesLocal(url, async (host) => (await this.ses().resolveHost(host)).endpoints.map((x) => x.address));
  }

  state(): BrowserState {
    return { tabs: this.tabs.map((t) => ({ title: titleOf(t) || 'New tab', url: urlOf(t), loading: t.view.webContents.isLoading() })), active: this.active, busy: this.busy };
  }

  private emit() {
    this.onState(this.state());
  }

  private shadowHost(): BaseWindow {
    if (!this.shadow || this.shadow.isDestroyed()) {
      this.shadow = new BaseWindow({ show: false, width: 1280, height: 860, skipTaskbar: true, focusable: false, title: 'LocalMaxxer browser' });
    }
    return this.shadow;
  }

  private place(t: Tab, visible: boolean) {
    const target: BaseWindow = visible && this.host && !this.host.isDestroyed() ? this.host : this.shadowHost();
    if (t.parent && t.parent !== target && !t.parent.isDestroyed()) t.parent.contentView.removeChildView(t.view);
    target.contentView.addChildView(t.view);
    t.parent = target;
    if (target === this.host && this.bounds) t.view.setBounds(this.bounds);
    else {
      const [w, h] = target.getContentSize();
      t.view.setBounds({ x: 0, y: 0, width: w, height: h });
    }
  }

  private layout() {
    const shown = !!(this.bounds && this.bounds.width > 40 && this.bounds.height > 40 && this.host && !this.host.isDestroyed() && !this.host.isMinimized());
    this.tabs.forEach((t, i) => this.place(t, shown && i === this.active));
  }

  private async cdp(t: Tab, method: string, params: Record<string, unknown> = {}): Promise<any> {
    if (t.far) return t.far.send(method, params);
    const d = t.view.webContents.debugger;
    if (!t.cdp) {
      try {
        if (!d.isAttached()) d.attach('1.3');
        t.cdp = true;
        await d.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
      } catch {
        t.cdp = false;
      }
    }
    if (!t.cdp) throw new Error('browser control is unavailable while DevTools is open on this page');
    return d.sendCommand(method, params);
  }

  private newTab(): Tab {
    this.ses();
    const view = new WebContentsView({ webPreferences: { partition: this.partition, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false, autoplayPolicy: 'user-gesture-required' } });
    view.setBackgroundColor('#ffffff');
    const wc = view.webContents;
    wc.setAudioMuted(true);
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) {
        if (onThisPc(url) && onThisPc(wc.getURL())) this.asked.add(new URL(url).host);
        const t = this.newTab();
        void t.view.webContents.loadURL(url);
        this.switchTo(this.tabs.length - 1);
      }
      return { action: 'deny' };
    });
    for (const ev of ['did-start-loading', 'did-stop-loading', 'page-title-updated', 'did-navigate', 'did-navigate-in-page'] as const) wc.on(ev as 'did-stop-loading', () => this.emit());
    const tab: Tab = { view, parent: null, cdp: false, notes: [] };
    wc.on('will-navigate', (e) => {
      if (onThisPc(e.url) && onThisPc(wc.getURL())) this.asked.add(new URL(e.url).host);
    });
    wc.on('did-navigate', (_e, _url, code) => {
      this.status = code;
    });
    wc.on('did-start-navigation', (e) => {
      if (e.isMainFrame && !e.isSameDocument) tab.notes = [];
    });
    wc.on('console-message', (e) => {
      if (e.level !== 'error' || tab.notes.length >= 12) return;
      const at = e.sourceId ? ` (${e.sourceId.split('/').pop()}:${e.lineNumber})` : '';
      const line = `${e.message.replace(/%c/g, '').replace(/\s+/g, ' ').slice(0, 300)}${at}`;
      if (!tab.notes.includes(line)) tab.notes.push(line);
    });
    this.tabs.push(tab);
    this.place(tab, false);
    return tab;
  }

  private cur(): Tab {
    if (this.active < 0 || !this.tabs[this.active]) {
      this.newTab();
      this.switchTo(this.tabs.length - 1);
    }
    return this.tabs[this.active];
  }

  private switchTo(i: number) {
    if (!this.tabs[i]) return;
    this.active = i;
    this.layout();
    this.emit();
  }

  setHost(host: BrowserWindow | null) {
    this.host = host;
  }

  relayout() {
    if (this.tabs.length) this.layout();
  }

  idle(): boolean {
    return !this.busy && this.tabs.length > 0;
  }

  async wipe() {
    this.close();
    const s = session.fromPartition(this.partition);
    await Promise.allSettled([s.clearStorageData(), s.clearCache()]);
  }

  show(bounds: Rectangle | null) {
    this.bounds = bounds;
    this.layout();
  }

  userNav(action: string, arg?: number | string) {
    const wc = this.tabs[this.active]?.view.webContents;
    if (action === 'back') {
      if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    } else if (action === 'forward') {
      if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    } else if (action === 'reload') wc?.reload();
    else if (action === 'go' && typeof arg === 'string' && arg.trim()) {
      let url = arg.trim();
      const file = localFile(url);
      if (file && fs.existsSync(file)) url = pathToFileURL(file).toString();
      else if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(url)) url = `http://${url}`;
      else if (!/^https?:\/\//i.test(url)) url = /^[^\s/]+\.[^\s/]{2,}(\/.*)?$/.test(url) ? `https://${url}` : `https://duckduckgo.com/?q=${encodeURIComponent(url)}`;
      if (/^https?:/i.test(url) && URL.canParse(url)) this.asked.add(new URL(url).host);
      void this.cur().view.webContents.loadURL(url).catch(() => undefined);
    } else if (action === 'newtab') {
      this.newTab();
      this.switchTo(this.tabs.length - 1);
      void this.cur().view.webContents.loadURL('https://duckduckgo.com/').catch(() => undefined);
    } else if (action === 'preview' && typeof arg === 'string') {
      const full = path.resolve(arg);
      if (/\.html?$/i.test(full) && fs.existsSync(full)) {
        this.newTab();
        this.switchTo(this.tabs.length - 1);
        void this.cur().view.webContents.loadURL(pathToFileURL(full).toString()).catch(() => undefined);
      }
    } else if (action === 'switch' && typeof arg === 'number') this.switchTo(arg);
    else if (action === 'close' && typeof arg === 'number') this.closeTab(arg);
    this.emit();
    return this.state();
  }

  private closeTab(i: number) {
    const t = this.tabs[i];
    if (!t) return;
    if (t.parent && !t.parent.isDestroyed()) t.parent.contentView.removeChildView(t.view);
    t.far?.close();
    t.view.webContents.close();
    this.tabs.splice(i, 1);
    if (this.active >= this.tabs.length) this.active = this.tabs.length - 1;
    if (this.tabs.length) this.switchTo(Math.max(0, this.active));
    else this.active = -1;
    this.emit();
  }

  private async reach(url: string): Promise<BrowserResult | null> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    if (!onThisPc(url) || !/^https?:$/.test(u.protocol) || !u.port || !/^\/?(json.*)?$/.test(u.pathname)) return null;
    const list = await farTargets(u.origin);
    if (!list.length) return null;
    const near = this.tabs.findIndex((t) => t.far?.open && list.some((x) => x.webSocketDebuggerUrl === t.far?.address));
    if (near >= 0) this.switchTo(near);
    else {
      this.tabs.map((t, i) => (t.far && !t.far.open ? i : -1)).filter((i) => i >= 0).reverse().forEach((i) => this.closeTab(i));
      const far = await FarPage.attach(u.origin, list[0]);
      const tab = this.newTab();
      tab.far = far;
      void tab.view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<body style="font:15px system-ui;color:#888;display:grid;place-items:center;height:90vh;margin:0">The model is using the window of the program itself</body>')}`).catch(() => undefined);
      this.switchTo(this.tabs.length - 1);
    }
    await sleep(300);
    const more = list.length > 1 ? `\nThis program has ${list.length} windows: ${list.map((x) => x.title || x.url).join(' | ')}` : '';
    return { ok: true, text: `This is the window of the running program itself. click, type, key, read and find work in it like on a page, and what you do there is real.${more}\n\n${await this.snapshot(true, '', 2_600, 30)}`, title: `Opened the window of ${titleOf(this.cur()) || 'the program'}` };
  }

  private async load(url: string) {
    if (this.cur().far) {
      this.newTab();
      this.switchTo(this.tabs.length - 1);
    }
    const wc = this.cur().view.webContents;
    this.from = 0;
    this.failed = '';
    const ready = new Promise<void>((resolve) => {
      const lost = (_e: unknown, code: number, why: string, _url: string, main: boolean) => {
        if (!main || code === -3) return;
        this.failed = why || `error ${code}`;
        done();
      };
      const done = () => {
        wc.off('dom-ready', done);
        wc.off('did-fail-load', lost);
        wc.off('did-stop-loading', done);
        resolve();
      };
      wc.on('dom-ready', done);
      wc.on('did-fail-load', lost);
      wc.on('did-stop-loading', done);
    });
    void wc.loadURL(url).catch(() => undefined);
    await Promise.race([ready, sleep(15_000)]);
    await this.settle();
    await this.consent();
  }

  private async settle(ms = 400) {
    if (this.cur().far) return sleep(ms);
    const wc = this.cur().view.webContents;
    const t0 = Date.now();
    while (wc.isLoading() && Date.now() - t0 < 8_000) {
      if (Date.now() - t0 > 2_000) {
        const n = await this.js<number>('(document.body && document.body.innerText || "").length').catch(() => 0);
        if (n > 1_500) break;
      }
      await sleep(150);
    }
    await sleep(ms);
  }

  private async consent() {
    if (this.cur().far) return;
    const wc = this.cur().view.webContents;
    let hit = '';
    try {
      const frames = [wc.mainFrame, ...wc.mainFrame.framesInSubtree.filter((f) => f !== wc.mainFrame)].slice(0, 8);
      for (const f of frames) {
        hit = String((await Promise.race([f.executeJavaScript(CONSENT, true).catch(() => ''), sleep(1_500).then(() => '')])) ?? '');
        if (hit) break;
      }
    } catch {
      hit = '';
    }
    if (hit) await sleep(500);
  }

  private js<T>(code: string, ms = 10_000): Promise<T> {
    const { far } = this.cur();
    if (far) return far.js<T>(code, ms);
    const run = this.cur().view.webContents.executeJavaScript(code, true) as Promise<T>;
    return Promise.race([run, sleep(ms).then(() => Promise.reject(new Error('The page stopped responding. Try another page.')))]);
  }

  private async snapshot(withText = true, focus = '', maxText = MAX_TEXT, maxEls = MAX_ELEMENTS) {
    const s = await this.js<{ title: string; url: string; text: string; cut: boolean; focused?: boolean; elements: string[]; blocked: boolean; total: number; from: number }>(`${SNAPSHOT}(${withText ? maxText : 600}, ${maxEls}, ${JSON.stringify(withText ? focus.slice(0, 600) : '')}, ${withText ? this.from : 0})`);
    const human = s.blocked ? '\n\nThe page is asking for a human check. Use ask so the user can complete it in the browser panel, then continue.' : '';
    const more = s.focused ? `\n… (showing the parts of this ${Math.round(s.total / 1000)}K-character page that match the question; use find for anything else)` : s.cut ? '\n… (scroll down for the next part, or use find)' : '';
    if (s.from > 0 && !s.text) {
      this.from = Math.max(0, s.total - maxText);
      return `${s.title}\n${s.url}\n\n(This is the end of the page. Answer with what you found.)`;
    }
    const where = s.from > 0 ? `[Characters ${s.from}–${s.from + s.text.length} of ${s.total}]\n` : '';
    const { far } = this.cur();
    if (far) far.title = s.title;
    const notes = far ? far.notes.splice(0) : onThisPc(s.url) ? this.cur().notes : [];
    const errors = notes.length ? `\n\nErrors in the console of this page:\n${notes.map((n) => `- ${n}`).join('\n')}` : far || onThisPc(s.url) ? '\n\nNo errors in the console of this page.' : '';
    return `${s.title}\n${s.url}\n\n${where}${s.text}${more}${errors}\n\nElements:\n${s.elements.join('\n') || '(none)'}${human}`;
  }

  private async looks(ask: string): Promise<string> {
    if (!aboutLooks(ask)) return '';
    const own = !!this.cur().far || onThisPc(urlOf(this.cur()));
    const d = await this.js<string>(`${DESIGN}(${own})`).catch(() => '');
    return d ? `\n\nDesign of this page, measured:\n${d}` : '';
  }

  private async point(ref: number): Promise<{ x: number; y: number; free: boolean } | null> {
    return this.js<{ x: number; y: number; free: boolean } | null>(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const spots = [el.getBoundingClientRect(), ...el.getClientRects()].filter((r) => r.width > 0 && r.height > 0).flatMap((r) => [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5], [0.5, 0.2], [0.5, 0.8]].map(([a, b]) => ({ x: Math.round(r.left + r.width * a), y: Math.round(r.top + r.height * b) }))); const on = (p) => { const h = document.elementFromPoint(p.x, p.y); return !!h && (h === el || el.contains(h) || !!h.shadowRoot && h.contains(el)); }; const good = spots.find(on); return good ? { ...good, free: true } : spots[0] ? { ...spots[0], free: false } : null; })()`);
  }

  private async mouse(ref: number, button: 'left' | 'right' | 'none'): Promise<boolean> {
    const p = await this.point(ref);
    if (!p) return false;
    const t = this.cur();
    await this.cdp(t, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    if (button === 'none') return true;
    if (!p.free && button === 'left') return this.js<boolean>(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); if (!el) return false; el.focus?.(); el.click(); return true; })()`);
    await sleep(30 + Math.random() * 50);
    await this.cdp(t, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button, clickCount: 1 });
    await sleep(30 + Math.random() * 40);
    await this.cdp(t, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button, clickCount: 1 });
    return true;
  }

  private async key(combo: string) {
    const t = this.cur();
    const parts = combo.split('+').map((s) => s.trim()).filter(Boolean);
    const name = parts.pop() ?? 'Enter';
    let mods = 0;
    for (const m of parts.map((x) => x.toLowerCase())) mods |= m === 'alt' ? 1 : m === 'ctrl' || m === 'control' ? 2 : m === 'meta' || m === 'cmd' ? 4 : m === 'shift' ? 8 : 0;
    const k = KEYS[name.toLowerCase()];
    const key = k ? k[0] : name.length === 1 ? name : name;
    const code = k ? k[1] : name.length === 1 ? (/[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : /\d/.test(name) ? `Digit${name}` : '') : name;
    const vk = k ? k[2] : name.length === 1 ? name.toUpperCase().charCodeAt(0) : 0;
    const text = key === 'Enter' ? '\r' : name.length === 1 && !(mods & 6) ? name : undefined;
    await this.cdp(t, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: mods, text, unmodifiedText: text });
    await this.cdp(t, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: mods });
  }

  private async labelOf(ref: number): Promise<string> {
    const s = await this.js<string | null>(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); if (!el) return null; return (el.getAttribute('aria-label') || el.innerText || (el.type === 'password' ? '' : el.value) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '').replace(/\\s+/g, ' ').trim().slice(0, 48); })()`).catch(() => null);
    return s ? `“${s}”` : `element ${ref}`;
  }

  private async notFound(ref: string | undefined): Promise<BrowserResult> {
    return { ok: false, text: `There is no element [${ref}]. Use only the numbers in this list:\n\n${await this.snapshot(false).catch(() => '')}`, title: `Element ${ref} not found` };
  }

  async run(args: Record<string, string>, ctx: { workspace?: string; focus?: string } = {}): Promise<BrowserResult> {
    const action = String(args.action ?? '').trim().toLowerCase();
    const ref = Number(args.ref);
    const focus = String(ctx.focus ?? '');
    if (!['scroll', 'read', 'find', 'copy'].includes(action)) this.from = 0;
    if (ctx.workspace) this.downloadDir = path.join(ctx.workspace, 'Downloads');
    this.busy = VERB[action] ?? 'browsing';
    this.used = Date.now();
    this.emit();
    try {
      if (action === 'search') {
        const q = String(args.query ?? args.text ?? '').trim();
        if (!q) return { ok: false, text: 'search needs a query.', title: 'Search' };
        type Found = { results: { title: string; url: string; site: string; snippet: string }[]; blocked: boolean };
        let r: Found = { results: [], blocked: false };
        let checks = 0;
        for (const site of searchOrder(this.engine)) {
          r = { results: [], blocked: false };
          try {
            await this.load(SEARCH[site] + encodeURIComponent(q));
            if (await this.js<boolean>(REJECT).catch(() => false)) await sleep(1200);
            for (let i = 0; i < 10 && !r.results.length && !r.blocked && !this.failed; i++) {
              if (i) await sleep(400);
              r = await this.js<Found>(RESULTS).catch(() => r);
            }
            if (r.results.length && r.results.length < 6) {
              await sleep(500);
              const more = await this.js<Found>(RESULTS).catch(() => r);
              if (more.results.length > r.results.length) r = more;
            }
            for (const x of r.results) {
              if (!WRAPPED.test(x.url)) continue;
              const short = `https://${x.site}/#result-${++this.linked}`;
              this.links.set(short, x.url);
              x.url = short;
            }
            for (const k of this.links.keys()) {
              if (this.links.size <= 300) break;
              this.links.delete(k);
            }
          } catch {
            r = { results: [], blocked: false };
          }
          if (r.results.length) {
            resting.delete(site);
            break;
          }
          resting.set(site, Date.now() + REST);
          if (r.blocked) checks += 1;
        }
        if (!r.results.length && checks) return { ok: false, text: 'The search pages want a human check. Use ask so the user can complete it in the browser panel.', title: `Search blocked for “${q}”` };
        if (!r.results.length) return { ok: false, text: 'No results found.', title: `No results for “${q}”` };
        return { ok: true, text: r.results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}${x.snippet ? `\n   ${x.snippet}` : ''}`).join('\n'), title: `Searched the web for “${q}”` };
      }
      if (action === 'open' || action === 'newtab') {
        let url = String(args.url ?? args.text ?? '').trim();
        const file = localFile(url, ctx.workspace);
        if (file) {
          if (!fs.existsSync(file)) return { ok: false, text: `There is no file ${file} yet. Make it first with the write tool (path and content), then open it.`, title: 'File not found' };
          if (fs.statSync(file).isDirectory()) return { ok: false, text: `${file} is a folder on this PC, not a web page. Use the read tool with this path to see what is in it.`, title: 'That is a folder' };
          url = pathToFileURL(file).toString();
        } else {
          if (url && !/^https?:\/\//i.test(url)) url = `${/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(url) ? 'http' : 'https'}://${url}`;
          if (!onThisPc(url) && (await this.local(url))) return { ok: false, text: 'That address is not allowed. Web pages, files on this PC and servers on localhost work, other devices in the local network do not.', title: 'Blocked address' };
          if (onThisPc(url)) this.asked.add(new URL(url).host);
        }
        const inside = file ? null : await this.reach(url);
        if (inside) return { ...inside, text: inside.text + (await this.looks(focus)) };
        if (action === 'newtab' || this.active < 0) {
          this.newTab();
          this.switchTo(this.tabs.length - 1);
        }
        const via = this.links.get(url);
        await this.load(via ?? url);
        const at = () => this.cur().view.webContents.getURL();
        for (let i = 0; via && WRAPPED.test(at()) && i < 24; i++) {
          resting.set('google', Date.now() + REST);
          await sleep(500);
        }
        if (via && WRAPPED.test(at())) return { ok: false, text: 'The search page wants a human check before it opens this result. Open another result, search again, or use ask so the user can complete it in the browser panel.', title: `${hostName(url)} did not open` };
        if (via) {
          await this.settle();
          await this.consent();
        }
        if (this.failed || this.cur().view.webContents.getURL().startsWith('chrome-error:')) {
          const hint = /REFUSED/.test(this.failed) ? ' Nothing answers at that address. If it is your own server, check that it is running.' : '';
          return { ok: false, text: `The page did not load: ${this.failed || 'unknown error'}.${hint}`, title: `${file ? path.basename(file) : hostName(url)} did not load` };
        }
        if (onThisPc(url)) await sleep(900);
        if (this.status >= 400 && !file) {
          const code = this.status;
          const h = this.cur().view.webContents.navigationHistory;
          if (h.canGoBack()) {
            h.goBack();
            await this.settle();
          }
          return { ok: false, text: `${url} does not exist (error ${code}). Do not guess addresses. Click a link, button or row of a page with click and its number to get further. You are back on the page before:\n\n${await this.snapshot(false)}`, title: `${hostName(url)} has no such page` };
        }
        return { ok: true, text: (await this.snapshot(true, focus, 2_600, 10)) + (await this.looks(focus)), title: `Opened ${file ? path.basename(file) : hostName(this.cur().view.webContents.getURL() || url)}` };
      }
      if (action === 'read') return { ok: true, text: (await this.snapshot(true, this.from > 0 ? '' : focus)) + (this.from > 0 ? '' : await this.looks(focus)), title: `Read ${titleOf(this.cur()) || 'the page'}` };
      if (action === 'find') {
        const q = String(args.text ?? args.query ?? '').trim();
        if (!q) return { ok: false, text: 'find needs text.', title: 'Find' };
        await this.snapshot(false);
        const r = await this.js<{ lines: string[]; refs: string[] }>(`((q) => {
          const ql = q.toLowerCase();
          const lines = (document.body ? document.body.innerText : '').split('\\n').map((s) => s.trim()).filter((s) => s && s.toLowerCase().includes(ql)).slice(0, 30).map((s) => s.slice(0, 300));
          const refs = Array.from(document.querySelectorAll('[data-lmx-ref]')).filter((el) => ((el.getAttribute('aria-label') || '') + ' ' + (el.innerText || '') + ' ' + (el.value || '') + ' ' + (el.getAttribute('placeholder') || '')).toLowerCase().includes(ql)).slice(0, 15).map((el) => '[' + el.getAttribute('data-lmx-ref') + '] ' + (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80));
          return { lines, refs };
        })(${JSON.stringify(q)})`);
        if (!r.lines.length && !r.refs.length) return { ok: true, text: `“${q}” does not appear on this page.`, title: `No “${q}” on the page` };
        return { ok: true, text: `${r.lines.join('\n')}${r.refs.length ? `\n\nMatching elements:\n${r.refs.join('\n')}` : ''}`, title: `Found “${q}” · ${r.lines.length} line${r.lines.length === 1 ? '' : 's'}` };
      }
      if (action === 'click' || action === 'rightclick' || action === 'hover') {
        const what = await this.labelOf(ref);
        if (!(await this.mouse(ref, action === 'rightclick' ? 'right' : action === 'hover' ? 'none' : 'left'))) return this.notFound(args.ref);
        await this.settle(action === 'hover' ? 300 : 700);
        return { ok: true, text: await this.snapshot(false), title: `${action === 'rightclick' ? 'Right-clicked' : action === 'hover' ? 'Hovered over' : 'Clicked'} ${what}` };
      }
      if (action === 'type') {
        const what = await this.labelOf(ref);
        if (!(await this.mouse(ref, 'left'))) return this.notFound(args.ref);
        await this.js(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); if (el && typeof el.select === 'function') el.select(); else if (el && el.isContentEditable) document.execCommand('selectAll'); })()`);
        await this.cdp(this.cur(), 'Input.insertText', { text: String(args.text ?? '') });
        const search = await this.js<boolean>(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); if (!el) return false; const s = [el.type, el.getAttribute('role'), el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.name, el.id].join(' ').toLowerCase(); return /search|suche|buscar|rechercher/.test(s); })()`).catch(() => false);
        this.typed = search ? null : { ref, text: String(args.text ?? '') };
        if (search) return { ok: true, text: `Typed into the search field [${ref}]. Text in this field only searches. It does not write or send a message. Use key with Enter to search.`, title: `Typed into ${what}` };
        return { ok: true, text: `Typed into [${ref}]. Use key with Enter to submit, or click a button.`, title: `Typed into ${what}` };
      }
      if (action === 'select') {
        const want = String(args.text ?? '').trim();
        const r = await this.js<{ ok: boolean; picked?: string; options?: string[]; custom?: boolean }>(`((ref, want) => {
          const el = document.querySelector('[data-lmx-ref="' + ref + '"]');
          if (!el) return { ok: false };
          if (el.tagName !== 'SELECT') return { ok: false, custom: true };
          const opts = Array.from(el.options);
          const w = want.toLowerCase();
          const o = opts.find((x) => x.text.trim().toLowerCase() === w) || opts.find((x) => x.value.toLowerCase() === w) || opts.find((x) => x.text.toLowerCase().includes(w));
          if (!o) return { ok: false, options: opts.slice(0, 60).map((x) => x.text.trim()) };
          el.value = o.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, picked: o.text.trim() };
        })(${ref}, ${JSON.stringify(want)})`);
        if (r.ok) return { ok: true, text: `Chose “${r.picked}”.`, title: `Chose “${r.picked}”` };
        if (r.custom) {
          if (!(await this.mouse(ref, 'left'))) return this.notFound(args.ref);
          await this.settle(500);
          return { ok: true, text: `That is a custom dropdown, so it was clicked open. Use find with “${want}” and click the matching option.\n\n${await this.snapshot(false)}`, title: `Opened dropdown ${ref}` };
        }
        if (r.options) return { ok: false, text: `No option matches “${want}”. Options:\n${r.options.join('\n')}`, title: `No option “${want}”` };
        return this.notFound(args.ref);
      }
      if (action === 'key') {
        if (this.clip && /^(ctrl|control|cmd|meta)\+v$/i.test(String(args.text ?? '').replace(/\s+/g, ''))) await this.cdp(this.cur(), 'Input.insertText', { text: this.clip });
        else {
          const was = this.typed && /^\s*(enter|return)?\s*$/i.test(String(args.text ?? 'Enter')) ? this.typed : null;
          const look = () => this.js<{ page: string; value: string }>(`(() => { const el = document.querySelector('[data-lmx-ref="${was?.ref}"]'); return { page: location.href + (document.body ? document.body.innerText : ''), value: el ? String(el.value ?? el.innerText ?? '') : '' }; })()`).catch(() => null);
          const before = was ? await look() : null;
          await this.key(String(args.text ?? 'Enter'));
          if (was && before) {
            await this.settle(700);
            const after = await look();
            if (after && after.value.trim() === was.text.trim() && after.page.replace(/\s+/g, ' ') === before.page.replace(/\s+/g, ' ')) return { ok: false, text: `Enter did not send anything: the text is still in the field [${was.ref}] and the page did not change. Click the button that sends it.\n\n${await this.snapshot(false)}`, title: 'Enter sent nothing' };
          }
        }
        await this.settle(700);
        return { ok: true, text: await this.snapshot(false), title: `Pressed ${args.text ?? 'Enter'}` };
      }
      if (action === 'copy') {
        const text = await this.js<string | null>(`(() => { const el = ${Number.isFinite(ref) ? `document.querySelector('[data-lmx-ref="${ref}"]')` : 'null'}; const s = el ? (el.value || el.innerText || '') : String(getSelection() || ''); return s; })()`);
        if (text === null) return this.notFound(args.ref);
        this.clip = text;
        if (this.partition === PARTITION) clipboard.writeText(text);
        return { ok: true, text: text.slice(0, 4000) || '(nothing to copy)', title: `Copied ${text.length} characters from the page` };
      }
      if (action === 'scroll') {
        const up = /up/i.test(String(args.text ?? ''));
        await this.js(`(() => { window.scrollTo({ top: Math.max(0, scrollY ${up ? '-' : '+'} Math.round(innerHeight * 0.85)), behavior: 'instant' }); return scrollY; })()`);
        this.from = up ? Math.max(0, this.from - 2_600) : this.from + 2_600;
        await sleep(200);
        return { ok: true, text: await this.snapshot(true, '', 2_600, 10), title: up ? 'Scrolled up' : 'Scrolled down' };
      }
      if (action === 'back') {
        const wc = this.cur().view.webContents;
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        await this.settle();
        return { ok: true, text: await this.snapshot(false), title: 'Went back' };
      }
      if (action === 'download') {
        if (!ctx.workspace) return { ok: false, text: 'No working folder to save into.', title: 'Download failed' };
        let url = String(args.url ?? '').trim();
        if (!url && Number.isFinite(ref)) url = (await this.js<string | null>(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); return el ? (el.href || el.src || null) : null; })()`)) ?? '';
        if (!url) return this.notFound(args.ref);
        if (!onThisPc(url) && (await this.local(url))) return { ok: false, text: 'That address is not allowed.', title: 'Blocked address' };
        url = new URL(url).href;
        if (onThisPc(url)) this.asked.add(new URL(url).host);
        const done = new Promise<string | null>((resolve) => (this.lastDownload = { url, resolve }));
        this.cur().view.webContents.downloadURL(url);
        const saved = await Promise.race([done, sleep(120_000).then(() => null)]);
        this.lastDownload = null;
        if (!saved) return { ok: false, text: 'The download did not finish.', title: 'Download failed' };
        const size = fs.statSync(saved).size;
        return { ok: true, text: `Saved to ${saved} (${(size / 1024).toFixed(0)} KB).`, title: `Downloaded ${path.basename(saved)}`, path: saved };
      }
      if (action === 'upload') {
        const p = String(args.path ?? '').trim();
        const full = path.isAbsolute(p) ? p : path.join(ctx.workspace ?? '', p);
        if (!p || !fs.existsSync(full)) return { ok: false, text: `File not found: ${full}`, title: 'Upload failed' };
        const t = this.cur();
        const doc = await this.cdp(t, 'DOM.getDocument', { depth: 0 });
        const q = await this.cdp(t, 'DOM.querySelector', { nodeId: doc.root.nodeId, selector: `[data-lmx-ref="${ref}"]` });
        if (!q?.nodeId) return this.notFound(args.ref);
        await this.cdp(t, 'DOM.setFileInputFiles', { files: [full], nodeId: q.nodeId });
        await this.settle(400);
        return { ok: true, text: `Attached ${path.basename(full)}. Click the page's submit or upload button next if there is one.`, title: `Attached ${path.basename(full)}` };
      }
      if (action === 'tabs') {
        const s = this.state();
        return { ok: true, text: s.tabs.map((t, i) => `${i}${i === s.active ? ' (active)' : ''}: ${t.title} · ${t.url}`).join('\n') || '(no tabs)', title: `Checked tabs · ${s.tabs.length} open` };
      }
      if (action === 'tab' || action === 'close') {
        const i = Number(args.index ?? args.ref);
        if (!this.tabs[i]) return { ok: false, text: `There is no tab ${args.index}.`, title: 'No such tab' };
        if (action === 'tab') {
          this.switchTo(i);
          return { ok: true, text: await this.snapshot(false), title: `Switched to ${titleOf(this.cur()) || `tab ${i}`}` };
        }
        this.closeTab(i);
        return { ok: true, text: `Closed tab ${i}.`, title: `Closed a tab` };
      }
      return { ok: false, text: `The browser has no action "${action}". It can search, open, newtab, read, find, click, type, select, key, scroll, back, download, upload and handle tabs. To make a page, save it as a file with the write tool, then show it with action open and url set to the path of that file.`, title: 'Unknown action' };
    } catch (e) {
      return { ok: false, text: String(e instanceof Error ? e.message : e), title: 'Browser error' };
    } finally {
      this.busy = null;
      this.used = Date.now();
      this.emit();
    }
  }

  close(): void {
    for (const t of this.tabs) {
      t.far?.close();
      try {
        if (t.view.webContents.debugger.isAttached()) t.view.webContents.debugger.detach();
      } catch {}
      t.view.webContents.close();
    }
    this.tabs = [];
    this.active = -1;
    if (this.shadow && !this.shadow.isDestroyed()) this.shadow.destroy();
    this.shadow = null;
  }
}
