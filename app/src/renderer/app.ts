import { Bench, HwReport, Plan, initEvents, on, request, send } from './api.js';
import { demoHw, demoPlan, withBits } from './tiers.js';
import { runMain } from './chat.js';
import { hasQwen4, initDownloads, nameFor, onDownloads } from './downloads.js';
import { h, icon, logo, pcMark, themeMark } from './dom.js';
import { overButtons } from './cover.js';
import { playIntro } from './intro.js';
import { lockScreen } from './lock.js';
import { askUpdate, inTime, showNewVersion } from './newver.js';
import { runOnboarding } from './onboarding.js';
import { imageName } from './images.js';
import { initTips } from './tips.js';
import * as store from './store.js';
import { applyTheme, effectiveTheme, onTheme, setThemePref } from './theme.js';

function titlebar(): HTMLElement {
  let loaded: string | null = null;
  let variant: string | null = null;
  let busy = false;
  let offline = false;
  let image = false;
  let more = 0;
  let imaging = false;
  const pcIc = pcMark(18);
  pcIc.classList.add('dim');
  const pcBtn = h('button', { class: 'tb-btn tb-pc', type: 'button', 'data-tip': 'PC Maxxer (Voice): talk, and Qwen 4 uses your computer', 'aria-label': 'PC Maxxer (Voice)', onclick: () => window.dispatchEvent(new CustomEvent('lmx:pcvoice')) }) as HTMLButtonElement;
  let picked = /^qwen4/i.test(store.load<string>('model', ''));
  const pcReady = () => {
    const ok = hasQwen4() && picked;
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
    return m?.short ?? m?.name ?? nameFor(id ?? '') ?? id ?? '';
  };
  const render = () => {
    const on = !!loaded || image;
    pill.classList.toggle('ok', on && !offline);
    pill.classList.toggle('bad', offline);
    pill.classList.toggle('busy', busy || imaging);
    label.textContent = offline ? 'Engine offline' : imaging ? 'Making an image…' : busy ? 'Loading…' : loaded ? `${withBits(nameOf(loaded), variant)}${more ? ` + ${more} more` : ''} loaded` : image ? `${imageName()} loaded` : 'No model loaded';
  };
  on((m) => {
    if (m.type === 'hello') offline = false;
    if (m.type === 'engine_status') offline = !m.running;
    if (m.type === 'model_state') {
      loaded = m.loaded ? (m.model as string) : null;
      more = Math.max(0, ((m.models as unknown[] | undefined)?.length ?? 0) - 1);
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
  const mark = h('span', { class: 'brand-mark' }, logo(20));
  const word = h('span', { class: 'brand-name' }, 'Local', h('b', null, 'Maxxer'));
  return h('header', { class: 'titlebar' }, h('div', { class: 'brand' }, mark, word), h('div', { class: 'tb-spacer' }), pill, pcBtn, themeBtn);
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
  overButtons(true);
  const intro = playIntro(() => {
    const seen = Array.from(document.querySelectorAll('.start-inner > .logo, .start-inner > .hero-mark > .logo, .iv-empty > .logo, .lock-logo .logo, .hero-logo .logo')).map((e) => e.getBoundingClientRect());
    return seen.find((r) => r.width > 0) ?? null;
  });
  void intro.finally(() => overButtons(false));
  setWindowIcon();
  const lock = await window.lmx.lockState();
  if (lock?.enabled) store.useVault(await lockScreen(root, lock.max, lock.fails));
  else await store.openBook();
  void initDownloads();

  const start = (step: 'welcome' | 'scan') =>
    runOnboarding(root, step, (r) => {
      runMain(root, r, () => start('scan'));
    });

  const chats = store.load<unknown>('chats', null);
  const returning = store.load<boolean>('onboarded', false) || (Array.isArray(chats) && chats.length > 0);
  if (window.lmx.onboard || !returning) {
    start('welcome');
    return;
  }

  const openChats = async () => {
    let hw = store.load<HwReport | null>('hw', null);
    let plan = store.load<Plan | null>('plan', null);
    if (!hw || !plan) {
      const status = h('p', { class: 'lead', role: 'status' }, 'Refreshing hardware settings…');
      const retry = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => void openChats() }, 'Try again');
      root.replaceChildren(h('div', { class: 'onb' }, h('div', { class: 'hero' }, status)));
      try {
        const report = await request<{ hw: HwReport; plan: Plan }>({ type: 'probe' }, ['probe_result'], undefined, 15_000);
        hw = report.hw;
        plan = report.plan;
      } catch {
        status.textContent = 'Couldn’t refresh hardware settings. Try again to open your chats.';
        status.after(retry);
        return;
      }
      store.save('hw', hw);
      store.save('plan', plan);
    }
    store.save('onboarded', true);
    const bench = store.load<Bench | null>('bench', null);
    runMain(root, { hw: demoHw(hw), bench, plan: demoPlan(plan), modelId: store.load<string | null>('model', null) }, () => start('scan'));
    if (!window.lmx.demo) void intro.then(() => inTime(early ?? askUpdate())).then(async (u) => {
      if (u && (await showNewVersion(u))) window.dispatchEvent(new CustomEvent('lmx:update-now', { detail: u }));
    });
  };
  await openChats();
}

void boot();
