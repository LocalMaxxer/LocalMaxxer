import { Bench, HwReport, Plan, initEvents, on, send } from './api.js';
import { demoHw, demoPlan, withBits } from './tiers.js';
import { runMain } from './chat.js';
import { hasQwen4, initDownloads, onDownloads } from './downloads.js';
import { h, icon, logo, pcMark, themeMark } from './dom.js';
import { playIntro } from './intro.js';
import { lockScreen, setupPin } from './lock.js';
import { askUpdate, inTime, showNewVersion } from './newver.js';
import { runOnboarding } from './onboarding.js';
import { initTips } from './tips.js';
import * as store from './store.js';
import { applyTheme, effectiveTheme, onTheme, setThemePref } from './theme.js';

function titlebar(): HTMLElement {
  let loaded: string | null = null;
  let remote: { host: string; model: string; state: string } | null = null;
  let variant: string | null = null;
  let busy = false;
  let offline = false;
  let image = false;
  let imaging = false;
  const pcIc = pcMark(18);
  pcIc.classList.add('dim');
  const pcBtn = h('button', { class: 'tb-btn tb-pc', type: 'button', 'data-tip': 'PC Maxxer (Voice): talk, and Qwen 4 uses your computer', 'aria-label': 'PC Maxxer (Voice)', onclick: () => window.dispatchEvent(new CustomEvent('lmx:pcvoice')) }) as HTMLButtonElement;
  let picked = /^qwen4/i.test(store.load<string>('model', ''));
  const pcReady = () => {
    const ok = !!remote || (hasQwen4() && picked);
    pcBtn.disabled = !ok;
    pcBtn.dataset.tip = ok ? 'PC Maxxer (Voice): talk, and Qwen 4 uses your computer' : hasQwen4() ? 'PC Maxxer works with Qwen 4 only. Pick Qwen 4 first.' : 'PC Maxxer needs Qwen 4. Download it in Settings.';
  };
  window.addEventListener('lmx:picked', (e) => {
    picked = (e as CustomEvent<boolean>).detail;
    pcReady();
  });
  onDownloads(pcReady);
  pcReady();
  const dot = h('span', { class: 'status-dot' });
  const label = h('span', { class: 'tb-label' }, 'No model loaded');

  const nameOf = (id: string | null) => {
    const plan = store.load<Plan | null>('plan', null);
    const m = plan?.models.find((x) => x.id === id);
    return m?.short ?? m?.name ?? id ?? '';
  };
  const render = () => {
    const on = !!loaded || image;
    if (remote && !offline && !imaging) {
      const name = remote.model || 'Model';
      const st = remote.state;
      pill.classList.toggle('ok', st === 'loaded' || st === 'available');
      pill.classList.toggle('bad', st === 'unreachable' || st === 'failed' || st === 'missing');
      pill.classList.toggle('busy', st === 'loading' || st === 'checking');
      label.textContent = st === 'loading' ? `Loading ${name} on ${remote.host}…` : st === 'unreachable' ? `Can’t reach ${remote.host}` : st === 'checking' ? `Checking ${remote.host}…`
        : st === 'loaded' || st === 'available' ? `${name} on ${remote.host}` : st === 'failed' ? `${name} failed on ${remote.host}` : st === 'missing' ? `No such model on ${remote.host}` : `${name} not loaded on ${remote.host}`;
      return;
    }
    pill.classList.toggle('ok', on && !offline);
    pill.classList.toggle('bad', offline);
    pill.classList.toggle('busy', busy || imaging);
    label.textContent = offline ? 'Engine offline' : imaging ? 'Making an image…' : busy ? 'Loading…' : loaded && remote ? `${remote.model || nameOf(loaded)} on ${remote.host}` : loaded ? `${withBits(nameOf(loaded), variant)} loaded` : image ? 'Qwen-Image-2.1 loaded' : 'No model loaded';
  };
  on((m) => {
    if (m.type === 'hello') offline = false;
    if (m.type === 'engine_status') offline = !m.running;
    if (m.type === 'model_state') {
      loaded = m.loaded ? (m.model as string) : null;
      remote = m.remote ? { host: String(m.remote.host ?? ''), model: String(m.remote.server_model || m.remote.model || ''), state: String(m.remote.state ?? 'checking') } : null;
      variant = m.loaded ? ((m.variant as string | null) ?? null) : null;
      image = !!m.image && !m.loaded;
      imaging = !!m.image_busy;
      busy = false;
      pcReady();
    }
    if (m.type === 'load_start') busy = true;
    if (m.type === 'image_progress') {
      imaging = true;
      image = true;
    }
    if (m.type === 'image_done') imaging = false;
    if (m.type === 'pc_voice') {
      pcIc.classList.toggle('dim', !m.on || !m.ready);
      pcBtn.classList.toggle('on', !!m.on && !!m.ready);
      pcBtn.classList.toggle('wait', !!m.on && !m.ready);
    }
    if (m.type === 'error') busy = false;
    render();
  });
  window.lmx.status().then((s) => {
    if (s && !s.running && s.error) {
      offline = true;
      render();
    }
  });
  const openMenu = () => window.dispatchEvent(new CustomEvent('lmx:model-menu', { detail: pill }));
  const pill = h('div', {
    class: 'status-pill', role: 'button', tabindex: '0', title: 'Load or offload a model',
    onclick: openMenu,
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu();
      }
    },
  }, dot, label, h('span', { class: 'tb-chev' }, icon('chevron', 12)));

  const themeBtn = h('button', { class: 'tb-btn', type: 'button' }) as HTMLButtonElement;
  const renderTheme = () => {
    const t = effectiveTheme();
    themeBtn.replaceChildren(themeMark(t === 'dark'));
    themeBtn.dataset.tip = t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    themeBtn.setAttribute('aria-label', themeBtn.dataset.tip);
  };
  themeBtn.addEventListener('click', () => setThemePref(effectiveTheme() === 'dark' ? 'light' : 'dark'));
  onTheme(renderTheme);
  renderTheme();
  render();
  void send({ type: 'hello' });
  pcBtn.append(pcIc);
  return h('header', { class: 'titlebar' }, h('div', { class: 'brand' }, logo(20), h('span', { class: 'brand-name' }, 'Local', h('b', null, 'Maxxer'))), h('div', { class: 'tb-spacer' }), pill, pcBtn, themeBtn);
}
document.documentElement.classList.add(`os-${window.lmx.platform === 'darwin' ? 'mac' : window.lmx.platform === 'win32' ? 'win' : 'linux'}`);

function setWindowIcon(): void {
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const g = c.getContext('2d');
    if (!g) return;
    g.drawImage(img, 0, 0, 256, 256);
    void window.lmx.setIcon(c.toDataURL('image/png'));
  };
  img.src = 'logo.svg';
}

async function boot(): Promise<void> {
  const restore = await window.lmx.lsRestore();
  if (restore) store.restorePlain(restore);
  applyTheme();
  initTips();
  initEvents();
  const shell = document.getElementById('shell')!;
  const root = h('div', { class: 'root' });
  shell.append(titlebar(), root);
  const known = store.load<boolean>('onboarded', false) && !window.lmx.onboard && !window.lmx.demo;
  const early = known ? askUpdate() : null;
  const intro = playIntro(() => {
    const seen = Array.from(document.querySelectorAll('.start-inner > .logo, .iv-empty > .logo, .lock-logo .logo, .hero-logo .logo')).map((e) => e.getBoundingClientRect());
    return seen.find((r) => r.width > 0) ?? null;
  });
  setWindowIcon();
  const lock = await window.lmx.lockState();
  if (lock?.enabled) store.useVault(await lockScreen(root, lock.max, lock.fails));
  else await store.openBook();
  void initDownloads();

  const start = (step: 'welcome' | 'scan') =>
    runOnboarding(root, step, (r) => {
      runMain(root, r, () => start('scan'));
    });

  const hw = store.load<HwReport | null>('hw', null);
  const plan = store.load<Plan | null>('plan', null);
  const bench = store.load<Bench | null>('bench', null);
  if (store.load<boolean>('onboarded', false) && hw && plan && !window.lmx.onboard) {
    runMain(root, { hw: demoHw(hw), bench, plan: demoPlan(plan), modelId: store.load<string | null>('model', null) }, () => start('scan'));
    if (!window.lmx.demo) void intro.then(() => inTime(early ?? askUpdate())).then(async (u) => {
      if (u && (await showNewVersion(u))) window.dispatchEvent(new CustomEvent('lmx:update-now', { detail: u }));
    });
  } else {
    start('welcome');
  }
}

void boot();
