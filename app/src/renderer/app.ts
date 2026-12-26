import { Bench, HwReport, Plan, initEvents, on, send } from './api.js';
import { demoHw, demoPlan, withBits } from './tiers.js';
import { runMain } from './chat.js';
import { initDownloads } from './downloads.js';
import { h, icon, logo, pcMark, themeMark } from './dom.js';
import { lockScreen, setupPin } from './lock.js';
import { runOnboarding } from './onboarding.js';
import { initTips } from './tips.js';
import * as store from './store.js';
import { applyTheme, effectiveTheme, onTheme, setThemePref } from './theme.js';

function titlebar(): HTMLElement {
  let loaded: string | null = null;
  let variant: string | null = null;
  let busy = false;
  let offline = false;
  let image = false;
  let imaging = false;
  let remoteOn = false;
  let remoteModel = '';
  void window.lmx.remoteConfig().then((s) => {
    if (s && typeof s === 'object') {
      remoteOn = (s as { enabled?: unknown }).enabled === true;
      remoteModel = String((s as { model?: unknown }).model ?? '');
      render();
    }
  });
  const pcIc = pcMark(18);
  pcIc.classList.add('dim');
  const pcBtn = h('button', { class: 'tb-btn tb-pc', type: 'button', 'data-tip': 'PC Maxxer (Voice): talk, and Qwen 4 uses your computer', 'aria-label': 'PC Maxxer (Voice)', onclick: () => window.dispatchEvent(new CustomEvent('lmx:pcvoice')) });
  const dot = h('span', { class: 'status-dot' });
  const label = h('span', { class: 'tb-label' }, 'No model loaded');

  const nameOf = (id: string | null) => {
    const plan = store.load<Plan | null>('plan', null);
    const m = plan?.models.find((x) => x.id === id);
    return m?.short ?? m?.name ?? id ?? '';
  };
  const render = () => {
    const on = !!loaded || image;
    pill.classList.toggle('ok', on && !offline);
    pill.classList.toggle('bad', offline);
    pill.classList.toggle('busy', busy || imaging);
    label.textContent = offline ? 'Engine offline' : imaging ? 'Making an image…' : busy ? 'Loading…' : loaded ? `${withBits(nameOf(loaded), variant)} loaded` : image ? 'Qwen-Image-2.1 loaded' : remoteOn ? `Remote: ${remoteModel}` : 'No model loaded';
  };
  on((m) => {
    if (m.type === 'hello') offline = false;
    if (m.type === 'engine_status') offline = !m.running;
    if (m.type === 'model_state') {
      loaded = m.loaded ? (m.model as string) : null;
      variant = m.loaded ? ((m.variant as string | null) ?? null) : null;
      image = !!m.image && !m.loaded;
      imaging = !!m.image_busy;
      busy = false;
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
  setWindowIcon();
  const lock = await window.lmx.lockState();
  if (lock?.enabled) store.useVault(await lockScreen(root, lock.max, lock.fails));
  void initDownloads();

  const start = (step: 'welcome' | 'scan') =>
    runOnboarding(root, step, (r) => {
      runMain(root, r, () => start('scan'));
    });

  const onboarded = store.load<boolean>('onboarded', false);
  const hw = store.load<HwReport | null>('hw', null);
  const plan = store.load<Plan | null>('plan', null);
  const bench = store.load<Bench | null>('bench', null);
  if (onboarded && hw && plan && !window.lmx.onboard) {
    runMain(root, { hw: demoHw(hw), bench, plan: demoPlan(plan), modelId: store.load<string | null>('model', null) }, () => start('scan'));
  } else {
    start('welcome');
  }
}

void boot();
