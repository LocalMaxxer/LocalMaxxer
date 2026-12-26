import { fmt, h, icon } from './dom.js';
import { codePre, commandLines, outputLines, paint, stepLines } from './code.js';
import * as store from './store.js';

export type PanelTab = 'tasks' | 'terminal' | 'browser' | 'context' | 'media';

export interface PanelVideo {
  kind?: 'video' | 'image';
  path: string;
  url: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  bytes?: number;
  codec?: string;
  audio?: boolean;
}

export interface MediaItem {
  kind: 'video' | 'image';
  path: string;
  name: string;
  thumb?: string;
}

export interface PanelTask {
  id: string;
  title: string;
  kind: 'agent' | 'shell';
  started: number;
  ended?: number;
  state: string;
  chatId?: string;
  actions?: number;
  files?: number;
  added?: number;
  removed?: number;
  exit?: number;
  msgIndex?: number;
  last?: string;
  steps?: TaskStep[];
}

export interface TaskStep {
  title: string;
  kind: string;
  name?: string;
  status: string;
  added?: number;
  removed?: number;
  path?: string;
  command?: string;
  detail?: string;
  diff?: boolean;
}

export interface TermEntry {
  key: string;
  command: string;
  output: string;
  status: string;
  footer?: string;
  task?: string;
  kind?: string;
  name?: string;
  path?: string;
  diff?: boolean;
}

export interface CtxInfo {
  model: string;
  loaded: boolean;
  used: number;
  total: number;
  prompt?: number;
  reused?: number;
  speed?: number;
  ram_mb: number | null;
  vram_mb: number | null;
  messages: number;
  compacted: boolean;
  canCompact: boolean;
}

export interface BrowserInfo {
  tabs: { title: string; url: string; loading: boolean }[];
  active: number;
  busy?: string | null;
}

export interface PanelDeps {
  tasks(): PanelTask[];
  terminal(): TermEntry[];
  context(): CtxInfo;
  taskOutput(id: string): string | undefined;
  fetchOutput(id: string): void;
  stopTask(t: PanelTask): void;
  openChat(id: string, msgIndex?: number): void;
  showItem(path: string): void;
  preview?(path: string): void;
  playVideo?(path: string): void;
  media?(): MediaItem[];
  openMedia?(m: MediaItem): void;
  copyImage?(path: string): void;
  clearFinished(): void;
  compact(): void;
}

const TABS: [PanelTab, string, string][] = [
  ['tasks', 'layers', 'Tasks'],
  ['terminal', 'terminal', 'Terminal'],
  ['browser', 'globe', 'Browser'],
  ['media', 'image', 'Media'],
  ['context', 'gauge', 'Context'],
];

const clock = (s: number): string => {
  const v = Math.max(0, s);
  const m = Math.floor(v / 60);
  const r = v - m * 60;
  return `${m}:${r.toFixed(2).padStart(5, '0')}`;
};

const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

const gb = (mb: number | null) => (mb === null ? '—' : `${fmt(mb / 1024, 1)} GB`);

function empty(ic: string, title: string, text: string): HTMLElement {
  return h('div', { class: 'sp-empty' }, h('div', { class: 'sp-empty-ic' }, icon(ic, 22)), h('div', { class: 'sp-empty-title' }, title), h('div', { class: 'sp-empty-text' }, text));
}

function hostOf(url: string): { secure: boolean; host: string; rest: string } {
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') {
      const parts = decodeURIComponent(u.pathname).split('/').filter(Boolean);
      return { secure: true, host: 'Local file', rest: ` · ${parts.slice(-2).join('/')}` };
    }
    return { secure: u.protocol === 'https:', host: u.hostname.replace(/^www\./, ''), rest: `${u.pathname === '/' ? '' : u.pathname}${u.search}` };
  } catch {
    return { secure: false, host: url, rest: '' };
  }
}

export function createPanel(deps: PanelDeps) {
  let open = false;
  let suspended = false;
  let tab: PanelTab = (() => {
    const t = store.load<string>('panelTab', 'tasks');
    return t === 'video' ? 'media' : TABS.some(([id]) => id === t) ? (t as PanelTab) : 'tasks';
  })();
  let width = store.load<number>('panelWidth', 460);
  let browser: BrowserInfo = { tabs: [], active: -1, busy: null };
  let followTerm = true;

  const tabsEl = h('div', { class: 'sp-tabs', role: 'tablist' });
  const closeBtn = h('button', { class: 'sp-close', type: 'button', title: 'Close panel', onclick: () => setOpen(false) }, icon('close', 15));
  const body = h('div', { class: 'sp-body' });
  const grip = h('div', { class: 'sp-grip', title: 'Drag to resize' });
  const el = h('aside', { class: 'side-panel hidden' }, grip, h('div', { class: 'sp-head' }, tabsEl, closeBtn), body);
  el.style.setProperty('--sp-w', `${width}px`);

  const bpView = h('div', { class: 'bp-view' });
  const bpTabs = h('div', { class: 'bp-tabs' });
  const bpBar = h('div', { class: 'bp-bar' });
  const bpWrap = h('div', { class: 'bp' }, bpTabs, bpBar, bpView);

  let lastBounds = '';
  const sigs = new WeakMap<Element, string>();
  const norm = (s: string) => s.replace(/ style="animation-delay:[^"]*"/g, '');
  function swap(host: Element, nodes: (Node | null)[]): boolean {
    const tmp = document.createElement('div');
    for (const n of nodes) if (n) tmp.append(n);
    const sig = norm(tmp.innerHTML);
    if (sigs.get(host) === sig) return false;
    sigs.set(host, sig);
    host.replaceChildren(...Array.from(tmp.childNodes));
    return true;
  }
  function tickTimes() {
    for (const n of body.querySelectorAll<HTMLElement>('[data-since]')) n.textContent = ago(Date.now() - Number(n.dataset.since));
  }
  setInterval(() => {
    if (open && tab === 'tasks') tickTimes();
  }, 1000);
  let queued: ReturnType<typeof setTimeout> | null = null;
  function queueRender() {
    if (queued) return;
    queued = setTimeout(() => {
      queued = null;
      render();
    }, 160);
  }
  function syncBounds() {
    const show = open && !suspended && tab === 'browser' && browser.tabs.length > 0 && bpView.isConnected;
    let r: { x: number; y: number; width: number; height: number } | null = null;
    if (show) {
      const b = bpView.getBoundingClientRect();
      if (b.width > 40 && b.height > 40) r = { x: Math.round(b.left), y: Math.round(b.top), width: Math.round(b.width), height: Math.round(b.height) };
    }
    const key = JSON.stringify(r);
    if (key === lastBounds) return;
    lastBounds = key;
    void window.lmx.browserBounds(r);
  }
  const ro = new ResizeObserver(() => syncBounds());
  ro.observe(bpView);
  ro.observe(el);
  window.addEventListener('resize', () => {
    syncBounds();
    window.setTimeout(syncBounds, 120);
    window.setTimeout(syncBounds, 400);
  });
  window.setInterval(() => {
    if (open && tab === 'browser') syncBounds();
  }, 500);

  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const w0 = width;
    el.classList.add('resizing');
    const move = (ev: PointerEvent) => {
      width = Math.max(340, Math.min(Math.round(window.innerWidth * 0.62), w0 + (x0 - ev.clientX)));
      el.style.setProperty('--sp-w', `${width}px`);
      syncBounds();
    };
    const up = () => {
      el.classList.remove('resizing');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      store.save('panelWidth', width);
      syncBounds();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
  });

  function renderTabs() {
    const running = deps.tasks().filter((t) => t.state === 'running').length;
    const term = deps.terminal().length;
    swap(tabsEl,
      TABS.map(([id, ic, label]) => {
        const badge = id === 'tasks' && running ? h('span', { class: 'sp-badge live' }, String(running)) : id === 'terminal' && term ? h('span', { class: 'sp-badge' }, String(term)) : id === 'browser' && browser.busy ? h('span', { class: 'sp-dot' }) : null;
        return h('button', { class: `sp-tab ${tab === id ? 'on' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(tab === id), onclick: () => setTab(id), 'data-tip': label }, icon(ic, 14), h('span', { class: 'sp-tab-label' }, label), badge);
      }),
    );
  }

  const expanded = new Set<string>();
  const openSteps = new Set<string>();
  const KIND_IC: Record<string, string> = { read: 'file', edit: 'edit', exec: 'terminal', web: 'globe', ask: 'info', video: 'film', other: 'agent' };
  function renderTasks(): HTMLElement {
    const list = deps.tasks().sort((a, b) => b.started - a.started);
    if (!list.length) return empty('layers', 'No tasks yet', 'When the AI works with your files, runs commands or browses, the work shows up here. You can stop anything that is still running.');
    const running = list.filter((t) => t.state === 'running');
    const done = list.filter((t) => t.state !== 'running');
    const row = (t: PanelTask) => {
      const live = t.state === 'running';
      const meta = t.kind === 'agent'
        ? `${t.actions ?? 0} action${t.actions === 1 ? '' : 's'}${t.files ? ` · ${t.files} file${t.files === 1 ? '' : 's'}` : ''}`
        : live ? 'Running in the background' : t.state === 'stopped' ? 'Stopped' : `Exit code ${t.exit ?? '?'}`;
      const delta = t.kind === 'agent' && ((t.added ?? 0) + (t.removed ?? 0) > 0) ? h('span', { class: 'tool-delta' }, h('span', { class: 'plus' }, `+${t.added ?? 0}`), h('span', { class: 'minus' }, `−${t.removed ?? 0}`)) : null;
      const open = expanded.has(t.id);
      const stop = (e: Event) => e.stopPropagation();
      const card = h('div', { class: `sp-task ${live ? 'live' : t.state} ${open ? 'open' : ''}` },
        h('div', { class: 'sp-task-top', role: 'button', tabindex: '0', title: t.kind === 'agent' ? 'Show what the AI did' : 'Show output',
          onclick: () => {
            if (t.kind === 'shell') {
              deps.fetchOutput(t.id);
              setTab('terminal');
              return;
            }
            if (open) expanded.delete(t.id);
            else expanded.add(t.id);
            render();
          } },
          h('div', { class: 'sp-task-ic' }, live ? h('span', { class: 'spinner-sm' }) : icon(t.kind === 'agent' ? KIND_IC[['edit', 'exec', 'web', 'read', 'ask'].find((k) => t.steps?.some((s) => s.kind === k)) ?? 'other'] ?? 'agent' : 'terminal', 15)),
          h('div', { class: 'sp-task-main' },
            h('div', { class: 'sp-task-title', title: t.title }, t.title),
            t.last ? h('div', { class: 'sp-task-last', title: t.last }, t.last) : null,
            h('div', { class: 'sp-task-meta' }, h('span', null, meta), delta, live ? h('span', { class: 'sp-task-time', 'data-since': String(t.started) }) : (t.ended ?? 0) - t.started >= 1000 ? h('span', { class: 'sp-task-time' }, ago((t.ended ?? Date.now()) - t.started)) : h('span', { class: 'sp-task-time' }, new Date(t.started).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))),
          ),
          h('div', { class: 'sp-task-acts', onclick: stop },
            t.kind === 'agent' && t.chatId ? h('button', { class: 'sp-icon-btn', type: 'button', title: 'Open this reply in the chat', onclick: () => deps.openChat(t.chatId!, t.msgIndex) }, icon('chat', 14)) : null,
            live ? h('button', { class: 'sp-stop', type: 'button', title: 'Stop', onclick: () => deps.stopTask(t) }, icon('stop', 12), h('span', null, 'Stop')) : null,
          ),
          t.kind === 'agent' ? h('span', { class: 'sp-task-chev' }, icon('chevron', 13)) : null,
        ),
        open && t.steps?.length
          ? h('div', { class: 'sp-steps' },
              ...t.steps.flatMap((s, i) => {
                const k = `${t.id}:${i}`;
                const has = !!s.detail?.trim();
                const shown = has && openSteps.has(k);
                const halt = (e: Event) => e.stopPropagation();
                const row = h('div', { class: `sp-step s-${s.status} ${has ? 'has-detail' : ''} ${shown ? 'open' : ''}`, title: has ? 'Show what this step did' : s.title,
                  onclick: has ? () => { if (shown) openSteps.delete(k); else openSteps.add(k); render(); } : undefined },
                  h('span', { class: 'sp-step-ic' }, s.status === 'running' || s.status === 'pending' || s.status === 'prep' ? h('span', { class: 'spinner-xs' }) : icon(KIND_IC[s.kind] ?? 'agent', 13)),
                  h('span', { class: 'sp-step-title' }, s.title),
                  (s.added ?? 0) + (s.removed ?? 0) > 0 ? h('span', { class: 'tool-delta' }, h('span', { class: 'plus' }, `+${s.added ?? 0}`), h('span', { class: 'minus' }, `−${s.removed ?? 0}`)) : null,
                  s.path && /\.html?$/i.test(s.path) ? h('button', { class: 'sp-icon-btn sm', type: 'button', title: 'Preview in the browser tab', onclick: (e: Event) => { halt(e); void window.lmx.browserNav('preview', s.path!).then(() => setTab('browser')); } }, icon('globe', 12)) : null,
                  s.path && /\.(mp4|webm|mov|m4v)$/i.test(s.path) && deps.playVideo ? h('button', { class: 'sp-icon-btn sm', type: 'button', title: 'Play in the Media tab', onclick: (e: Event) => { halt(e); deps.playVideo!(s.path!); } }, icon('play', 12)) : null,
                  s.path ? h('button', { class: 'sp-icon-btn sm', type: 'button', title: 'Show in folder', onclick: (e: Event) => { halt(e); deps.showItem(s.path!); } }, icon('folder', 12)) : null,
                  s.status === 'error' || s.status === 'denied' ? h('span', { class: 'sp-step-bad' }, icon('close', 11)) : null,
                  has ? h('span', { class: 'sp-step-chev' }, icon('chevron', 12)) : null,
                );
                if (!shown) return [row];
                const text = (s.detail ?? '').length > 60_000 ? `${(s.detail ?? '').slice(0, 60_000)}\n…` : s.detail ?? '';
                return [row, codePre(stepLines(s, text, !!s.diff), 'sp-step-pre', { 'data-k': k })];
              }),
            )
          : null,
      );
      return card;
    };
    return h('div', { class: 'sp-scroll' },
      running.length ? h('div', { class: 'sp-section' }, h('div', { class: 'sp-label' }, `Running · ${running.length}`), ...running.map(row)) : null,
      done.length ? h('div', { class: 'sp-section' }, h('div', { class: 'sp-label' }, h('span', null, `Finished · ${done.length}`), h('button', { class: 'link-btn', type: 'button', onclick: () => deps.clearFinished() }, 'Clear')), ...done.map(row)) : null,
    );
  }

  const termScroll = h('div', { class: 'term-scroll' });
  const termWrap = h('div', { class: 'term' }, termScroll);
  termScroll.addEventListener('scroll', () => {
    followTerm = termScroll.scrollHeight - termScroll.scrollTop - termScroll.clientHeight < 40;
  });
  function renderTerminal(): HTMLElement {
    const list = deps.terminal();
    if (!list.length) return empty('terminal', 'Nothing here yet', 'Everything the AI does in this chat shows up here like a terminal log: commands with their output, files it reads and writes, and pages it opens.');
    const out = (e: TermEntry) => (e.kind === 'exec' ? codePre(outputLines(e.output, e.command), 'term-out') : codePre(stepLines(e, e.output, !!e.diff), 'term-out'));
    const termText = (e: TermEntry) => {
      const el = h('span', { class: 'term-text code-lines' });
      if (e.kind === 'exec') paint(el, commandLines(e.command));
      else el.append(e.command);
      return el;
    };
    const changed = swap(termScroll,
      list.map((e) => {
        const live = e.status === 'running' || e.status === 'pending';
        return h('div', { class: `term-entry ${e.status} k-${e.kind ?? 'exec'}` },
          h('div', { class: 'term-cmd' },
            h('span', { class: 'term-prompt' }, e.kind && e.kind !== 'exec' ? '›' : '❯'),
            termText(e),
            live ? h('span', { class: 'spinner-sm' }) : null,
            e.task && live ? h('button', { class: 'term-stop', type: 'button', title: 'Stop this command', onclick: () => deps.stopTask({ id: e.task!, title: e.command, kind: 'shell', started: 0, state: 'running' }) }, icon('stop', 11)) : null,
          ),
          e.output ? out(e) : e.status === 'ask' ? h('div', { class: 'term-note' }, 'Waiting for your OK in the chat…') : e.status === 'denied' ? h('div', { class: 'term-note' }, 'You declined this command.') : null,
          e.footer ? h('div', { class: 'term-foot' }, e.footer) : null,
        );
      }),
    );
    if (changed && followTerm) requestAnimationFrame(() => (termScroll.scrollTop = termScroll.scrollHeight));
    return termWrap;
  }

  function renderBrowser(): HTMLElement {
    const cur = browser.tabs[browser.active];
    swap(bpTabs, [
      ...browser.tabs.map((t, i) =>
        h('div', { class: `bp-tab ${i === browser.active ? 'on' : ''}`, title: `${t.title}\n${t.url}`, onclick: () => void window.lmx.browserNav('switch', i) },
          t.loading ? h('span', { class: 'spinner-xs' }) : icon('globe', 12),
          h('span', { class: 'bp-tab-title' }, t.title || hostOf(t.url).host || 'New tab'),
          h('button', { class: 'bp-tab-x', type: 'button', title: 'Close tab', onclick: (e: Event) => { e.stopPropagation(); void window.lmx.browserNav('close', i); } }, icon('close', 11)),
        ),
      ),
      h('button', { class: 'bp-newtab', type: 'button', title: 'New tab', onclick: () => void window.lmx.browserNav('newtab') }, icon('plus', 13)),
    ]);
    bpTabs.classList.toggle('hidden', browser.tabs.length < 1);
    if (editingUrl) return bpWrap;
    const u = cur ? hostOf(cur.url) : null;
    const status = browser.busy
      ? h('span', { class: 'bp-status live' }, h('span', { class: 'sp-dot' }), `AI is ${browser.busy}`)
      : cur ? h('span', { class: 'bp-status', title: 'Click into the page to use it yourself, for example to sign in' }, 'You can take over') : h('span');
    swap(bpBar, [
      h('button', { class: 'sp-icon-btn', type: 'button', title: 'Back', disabled: !cur, onclick: () => void window.lmx.browserNav('back') }, h('span', { class: 'mirror-x' }, icon('arrowRight', 14))),
      h('button', { class: 'sp-icon-btn', type: 'button', title: 'Forward', disabled: !cur, onclick: () => void window.lmx.browserNav('forward') }, icon('arrowRight', 14)),
      h('button', { class: 'sp-icon-btn', type: 'button', title: 'Reload', disabled: !cur, onclick: () => void window.lmx.browserNav('reload') }, icon('refresh', 14)),
      urlPill(cur?.url ?? '', u),
      status,
    ]);
    swap(bpView, browser.tabs.length ? [] : [empty('globe', 'Nothing open yet', 'When the AI uses the web, the page shows up here live. Click into it any time to take over, for example to sign in or finish a check.')]);
    return bpWrap;
  }

  let editingUrl = false;
  function urlPill(url: string, u: { secure: boolean; host: string; rest: string } | null): HTMLElement {
    const pill = h('div', { class: 'bp-url', title: url ? `${url}\nClick to type an address or search` : 'Type an address or search', role: 'button', tabindex: '0' },
      u ? h('span', { class: `bp-lock ${u.secure ? 'ok' : ''}` }, icon(u.secure ? 'check' : 'info', 11)) : icon('search', 12),
      u ? h('span', { class: 'bp-host' }, u.host) : h('span', { class: 'bp-host muted' }, 'Search or type an address'),
      u?.rest ? h('span', { class: 'bp-rest' }, u.rest) : null,
    );
    const edit = () => {
      editingUrl = true;
      sigs.delete(bpBar);
      const input = h('input', { class: 'bp-url-input', type: 'text', spellcheck: 'false', value: url, placeholder: 'Search or type an address' }) as HTMLInputElement;
      const done = (go: boolean) => {
        if (!editingUrl) return;
        editingUrl = false;
        if (go && input.value.trim()) void window.lmx.browserNav('go', input.value.trim());
        render();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') done(true);
        if (e.key === 'Escape') done(false);
      });
      input.addEventListener('blur', () => done(false));
      pill.replaceWith(h('div', { class: 'bp-url editing' }, icon('search', 12), input));
      input.focus();
      input.select();
    };
    pill.addEventListener('click', edit);
    pill.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') edit();
    });
    return pill;
  }

  function ring(frac: number, size: number, stroke: number): SVGElement {
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('class', `ctx-ring ${frac >= 0.95 ? 'full' : frac >= 0.8 ? 'warn' : ''}`);
    svg.innerHTML = `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-bg" stroke-width="${stroke}"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-fg" stroke-width="${stroke}" stroke-dasharray="${(Math.max(0.002, frac) * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>`;
    return svg;
  }

  function renderContext(): HTMLElement {
    const c = deps.context();
    const frac = c.total ? Math.min(1, c.used / c.total) : 0;
    const k = (n: number) => (n >= 1000 ? `${fmt(n / 1000, n >= 100_000 ? 0 : 1)}K` : String(n));
    const reuse = c.prompt ? Math.round((100 * (c.reused ?? 0)) / c.prompt) : null;
    const stat = (label: string, value: string, sub?: string) => h('div', { class: 'cx-stat' }, h('div', { class: 'cx-stat-label' }, label), h('div', { class: 'cx-stat-val' }, value), sub ? h('div', { class: 'cx-stat-sub' }, sub) : null);
    return h('div', { class: 'sp-scroll cx' },
      h('div', { class: 'cx-hero' },
        h('div', { class: 'cx-ring-wrap' }, ring(frac, 112, 9), h('div', { class: 'cx-ring-mid' }, h('div', { class: 'cx-pct' }, `${fmt(frac * 100)}%`), h('div', { class: 'cx-pct-sub' }, 'used'))),
        h('div', { class: 'cx-hero-text' },
          h('div', { class: 'cx-big' }, `${k(c.used)} of ${k(c.total)} tokens`),
          h('div', { class: 'cx-small' }, c.compacted && !c.used ? 'This chat was compacted. The summary carries over.' : `${fmt(Math.max(0, c.total - c.used))} tokens free for this chat`),
        ),
      ),
      h('div', { class: 'cx-grid' },
        stat('Model', c.model, c.loaded ? 'Loaded' : 'Loads on your next message'),
        stat('Prompt cache', reuse === null ? '—' : `${reuse}%`, reuse === null ? 'After the next reply' : `${fmt(c.reused ?? 0)} of ${fmt(c.prompt ?? 0)} tokens reused`),
        stat('Speed', c.speed ? `${fmt(c.speed, 1)} tok/s` : '—', 'Last reply'),
        stat('Messages', String(c.messages), c.compacted ? 'Older ones compacted' : 'In this chat'),
        stat('RAM in use', gb(c.ram_mb)),
        stat('VRAM in use', gb(c.vram_mb)),
      ),
      h('div', { class: 'cx-compact' },
        h('div', { class: 'cx-compact-text' }, h('div', { class: 'cx-compact-title' }, 'Compact this chat'), h('div', { class: 'cx-small' }, 'Older messages become a short summary, so long chats keep going fast with room to spare.')),
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', disabled: !c.canCompact, onclick: () => deps.compact() }, icon('compress', 14), 'Compact'),
      ),
    );
  }

  let video: PanelVideo | null = null;
  const vidEl = h('video', { class: 'vp-video', controls: true, playsinline: true, preload: 'auto' }) as HTMLVideoElement;
  const vpTime = h('span', { class: 'vp-time' }, '0:00.00');
  const vpPlay = h('button', { class: 'sp-icon-btn', type: 'button', title: 'Play or pause (Space)' }, icon('play', 14)) as HTMLButtonElement;
  const vpLoop = h('button', { class: 'sp-icon-btn', type: 'button', title: 'Loop' }, icon('repeat', 14)) as HTMLButtonElement;
  const vpSpeed = h('select', { class: 'vp-speed', title: 'Playback speed' }, ...[0.25, 0.5, 1, 1.5, 2].map((r) => h('option', { value: String(r), selected: r === 1 }, `${r}×`))) as HTMLSelectElement;
  const vpInfo = h('div', { class: 'vp-info' });
  const step = (dir: number) => {
    if (!video) return;
    vidEl.pause();
    const f = 1 / Math.max(1, video.fps || 30);
    vidEl.currentTime = Math.max(0, Math.min(vidEl.duration || video.duration, vidEl.currentTime + dir * f));
  };
  const syncPlay = () => vpPlay.replaceChildren(icon(vidEl.paused ? 'play' : 'pause', 14));
  const syncTime = () => {
    vpTime.textContent = `${clock(vidEl.currentTime)} / ${clock(vidEl.duration || video?.duration || 0)}`;
  };
  vpPlay.addEventListener('click', () => void (vidEl.paused ? vidEl.play() : vidEl.pause()));
  vpLoop.addEventListener('click', () => {
    vidEl.loop = !vidEl.loop;
    vpLoop.classList.toggle('on', vidEl.loop);
  });
  vpSpeed.addEventListener('change', () => {
    vidEl.playbackRate = Number(vpSpeed.value) || 1;
  });
  for (const ev of ['play', 'pause', 'ended']) vidEl.addEventListener(ev, syncPlay);
  for (const ev of ['timeupdate', 'seeked', 'loadedmetadata']) vidEl.addEventListener(ev, syncTime);
  vidEl.addEventListener('loadedmetadata', () => {
    if (!video || (video.width && video.duration)) return;
    video = { ...video, width: video.width || vidEl.videoWidth, height: video.height || vidEl.videoHeight, duration: video.duration || vidEl.duration || 0 };
    if (open && tab === 'media') renderVideo();
  });
  vidEl.addEventListener('error', () => {
    if (video) vpInfo.replaceChildren(h('div', { class: 'vp-name' }, video.name), h('div', { class: 'vp-meta bad' }, 'This video could not be played. The file may have been moved or deleted.'));
  });
  const imgEl = h('img', { class: 'vp-img', alt: '' }) as HTMLImageElement;
  const vpStage = h('div', { class: 'vp-stage' }, vidEl, imgEl);
  const folderBtn = h('button', { class: 'sp-icon-btn', type: 'button', title: 'Show in folder', onclick: () => video && deps.showItem(video.path) }, icon('folder', 14));
  const vpBar = h('div', { class: 'vp-bar' },
    h('button', { class: 'sp-icon-btn', type: 'button', title: 'Previous frame (←)', onclick: () => step(-1) }, icon('stepback', 14)),
    vpPlay,
    h('button', { class: 'sp-icon-btn', type: 'button', title: 'Next frame (→)', onclick: () => step(1) }, icon('stepfwd', 14)),
    vpTime,
    h('span', { class: 'vp-spacer' }),
    vpSpeed,
    vpLoop,
    folderBtn,
  );
  const imBar = h('div', { class: 'vp-bar' },
    h('span', { class: 'vp-spacer' }),
    h('button', { class: 'sp-icon-btn', type: 'button', title: 'Copy image', onclick: () => video && deps.copyImage?.(video.path) }, icon('copy', 14)),
    h('button', { class: 'sp-icon-btn', type: 'button', title: 'Show in folder', onclick: () => video && deps.showItem(video.path) }, icon('folder', 14)),
  );
  const vpRecent = h('div', { class: 'vp-recent' });
  const vpWrap = h('div', { class: 'vp', tabindex: '0' }, vpStage, vpBar, imBar, vpInfo, vpRecent);
  const vpRecentWrap = h('div', { class: 'vp' });
  const thumbCache = new Map<string, Promise<string | null>>();
  const thumbOf = (p: string) => {
    let u = thumbCache.get(p);
    if (!u) {
      u = window.lmx.mediaUrl(p).catch(() => null);
      thumbCache.set(p, u);
    }
    return u;
  };
  function renderRecent() {
    const list = (deps.media?.() ?? []).slice(0, 24);
    const sig = list.map((m) => `${m.path}|${m.thumb ?? ''}|${video?.path === m.path ? 1 : 0}`).join('\n');
    if (sigs.get(vpRecent) === sig) return;
    sigs.set(vpRecent, sig);
    if (!list.length) {
      vpRecent.replaceChildren();
      return;
    }
    vpRecent.replaceChildren(
      h('div', { class: 'sp-label' }, 'Recent'),
      h('div', { class: 'vp-grid' },
        ...list.map((m) => {
          const img = h('img', { alt: '' }) as HTMLImageElement;
          const src = m.thumb ?? (m.kind === 'image' ? m.path : null);
          const cell = h('button', { class: `vp-cell ${video?.path === m.path ? 'on' : ''}`, type: 'button', title: m.name, 'data-path': m.path, onclick: () => deps.openMedia?.(m) }, img, m.kind === 'video' ? h('span', { class: 'vp-cell-ic' }, icon('play', 11)) : null);
          img.addEventListener('error', () => cell.remove());
          if (src) void thumbOf(src).then((u) => (u ? (img.src = u) : cell.remove()));
          else cell.remove();
          return cell;
        }),
      ),
    );
    const paths = list.map((m) => m.path);
    void window.lmx.existing?.(paths).then((found) => {
      const ok = new Set(found);
      vpRecent.querySelectorAll<HTMLElement>('.vp-cell').forEach((el) => {
        if (!ok.has(el.dataset.path ?? '')) el.remove();
      });
    }).catch(() => {});
  }
  vpWrap.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLSelectElement || video?.kind === 'image') return;
    if (e.key === ' ') {
      e.preventDefault();
      void (vidEl.paused ? vidEl.play() : vidEl.pause());
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      step(1);
    }
  });

  function renderVideo(): HTMLElement {
    if (!video) {
      const recent = deps.media?.() ?? [];
      if (!recent.length) return empty('image', 'No media yet', 'Images and videos you make show up here. Videos play with frame-by-frame stepping.');
      renderRecent();
      if (vpRecent.parentNode !== vpRecentWrap) vpRecentWrap.append(vpRecent);
      return vpRecentWrap;
    }
    if (vpRecent.parentNode !== vpWrap) vpWrap.append(vpRecent);
    const isImg = video.kind === 'image';
    const mb = video.bytes ? `${(video.bytes / 1024 / 1024).toFixed(1)} MB` : '';
    vidEl.classList.toggle('hidden', isImg);
    imgEl.classList.toggle('hidden', !isImg);
    vpBar.classList.toggle('hidden', isImg);
    imBar.classList.toggle('hidden', !isImg);
    vpInfo.replaceChildren(
      h('div', { class: 'vp-name', title: video.path }, video.name),
      h('div', { class: 'vp-meta' }, (isImg ? [`${video.width}×${video.height}`, mb] : [`${video.width}×${video.height}`, `${video.fps} fps`, `${video.duration.toFixed(1)} s`, mb, video.codec ?? '', video.audio === false ? 'No sound' : video.audio ? 'With music' : '']).filter(Boolean).join(' · ')),
    );
    vpStage.style.aspectRatio = video.width && video.height ? `${video.width} / ${video.height}` : isImg ? '1 / 1' : '16 / 9';
    vpStage.classList.toggle('tall', video.height > video.width);
    if (!isImg) {
      syncPlay();
      syncTime();
    }
    renderRecent();
    return vpWrap;
  }

  function render() {
    if (!open) return;
    renderTabs();
    if (queued) {
      clearTimeout(queued);
      queued = null;
    }
    const keep = [...body.querySelectorAll('.sp-scroll, .term-scroll')].map((n) => (n as HTMLElement).scrollTop);
    const keepPre = new Map([...body.querySelectorAll<HTMLElement>('.sp-step-pre')].map((n) => [n.dataset.k ?? '', n.scrollTop] as const));
    const view = tab === 'tasks' ? renderTasks() : tab === 'terminal' ? renderTerminal() : tab === 'browser' ? renderBrowser() : tab === 'media' ? renderVideo() : renderContext();
    const fixed = view === termWrap || view === bpWrap || view === vpWrap || view === vpRecentWrap;
    if (fixed) {
      if (body.firstChild !== view) {
        body.replaceChildren(view);
        sigs.delete(body);
      }
    } else {
      const sig = `${tab}|${norm(view.outerHTML)}`;
      if (sigs.get(body) !== sig || body.firstChild === null) {
        sigs.set(body, sig);
        body.replaceChildren(view);
        [...body.querySelectorAll('.sp-scroll')].forEach((n, i) => ((n as HTMLElement).scrollTop = keep[i] ?? 0));
        body.querySelectorAll<HTMLElement>('.sp-step-pre').forEach((n) => (n.scrollTop = keepPre.get(n.dataset.k ?? '') ?? 0));
        tickTimes();
      }
    }
    syncBounds();
  }

  function setTab(t: PanelTab) {
    tab = t;
    store.save('panelTab', t);
    followTerm = true;
    render();
  }

  function setOpen(v: boolean, t?: PanelTab) {
    open = v;
    if (t) {
      tab = t;
      store.save('panelTab', t);
    }
    el.classList.toggle('hidden', !open);
    store.save('panelOpen', open);
    onToggle?.(open);
    render();
    syncBounds();
  }

  let onToggle: ((open: boolean) => void) | null = null;

  return {
    el,
    get open() {
      return open;
    },
    get tab() {
      return tab;
    },
    show: (t?: PanelTab) => setOpen(true, t),
    hide: () => setOpen(false),
    toggle: (t?: PanelTab) => setOpen(!open, t),
    onToggle: (f: (open: boolean) => void) => (onToggle = f),
    suspend(v: boolean) {
      suspended = v;
      el.classList.toggle('suspended', v);
      syncBounds();
    },
    render,
    renderIf(t: PanelTab | PanelTab[]) {
      if (open && (Array.isArray(t) ? t.includes(tab) : t === tab)) queueRender();
      else if (open) renderTabs();
    },
    browser(s: BrowserInfo) {
      browser = { ...browser, ...s };
      if (open) {
        renderTabs();
        if (tab === 'browser') render();
      }
    },
    playVideo(v: PanelVideo, autoplay = true) {
      if (v.kind === 'image') {
        vidEl.pause();
        video = v;
        imgEl.src = v.url;
        setOpen(true, 'media');
        return;
      }
      const same = video?.url === v.url;
      video = v;
      if (!same) {
        vidEl.src = v.url;
        vidEl.load();
      } else {
        vidEl.currentTime = 0;
      }
      setOpen(true, 'media');
      if (autoplay) void vidEl.play().catch(() => {});
      vpWrap.focus({ preventScroll: true });
    },
    get video() {
      return video;
    },
    clearVideo() {
      video = null;
      vidEl.pause();
      vidEl.removeAttribute('src');
      vidEl.load();
      if (open && tab === 'media') render();
    },
    wasOpen: () => store.load<boolean>('panelOpen', false),
  };
}

export type Panel = ReturnType<typeof createPanel>;
