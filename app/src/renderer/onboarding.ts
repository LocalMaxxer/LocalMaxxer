import { Bench, HwReport, ModelRec, Plan, request } from './api.js';
import { clear, fmt, h, icon, logo, sleep, PC } from './dom.js';
import { t } from './i18n.js';
import { downloadPanel, variantsOf } from './downloads.js';
import { setupPin } from './lock.js';
import { imageKind, imageSize, startImageDownload } from './images.js';
import { setThemePref, effectiveTheme } from './theme.js';
import { bitsOf, demoHw, demoPlan, fromDrive, myTier, tiers } from './tiers.js';
import { NOBODY, meFace, nameInput, nameNote } from './me.js';
import * as store from './store.js';

export interface OnboardResult {
  hw: HwReport;
  bench: Bench | null;
  plan: Plan;
  modelId: string | null;
}

type Step = 'welcome' | 'name' | 'scan' | 'pc' | 'theme' | 'models' | 'lock' | 'access' | 'ready';
const STEPS: Step[] = ['welcome', 'name', 'scan', 'pc', 'theme', 'models', 'lock', ...(PC === 'Mac' ? ['access' as Step] : []), 'ready'];

export function runOnboarding(root: HTMLElement, startAt: Step, onDone: (r: OnboardResult) => void): void {
  let hw: HwReport | null = null;
  let bench: Bench | null = null;
  let plan: Plan | null = null;
  let modelId: string | null = store.load<string | null>('model', null);

  const shell = h('div', { class: 'onb' });
  const dots = h('div', { class: 'onb-dots' });
  const body = h('div', { class: 'onb-body' });
  shell.append(dots, body);
  clear(root);
  root.append(shell);

  const show = (step: Step) => {
    clear(dots);
    STEPS.forEach((s, i) => dots.append(h('span', { class: `dot ${s === step ? 'on' : STEPS.indexOf(step) > i ? 'done' : ''}` })));
    clear(body);
    body.classList.remove('enter');
    void body.offsetWidth;
    body.classList.add('enter');
    ({ welcome, name, scan, pc, theme, models, lock, access, ready })[step]();
  };

  function welcome() {
    body.append(
      h('div', { class: 'hero' },
        h('div', { class: 'hero-logo' }, logo(64)),
        h('h1', { class: 'hero-title' }, 'Welcome to LocalMaxxer'),
        h('p', { class: 'lead' },
          mac ? 'Run large AI models privately on the Mac you already have. LocalMaxxer adapts to your chip and how much memory it has.' : 'Run large AI models privately on the PC you already have. LocalMaxxer is tuned for the most common setup — an 8GB graphics card and 16GB of RAM — and adapts to yours.'),
        h('div', { class: 'feature-row' },
          feature('gpu', mac ? 'Built for your Mac' : 'Built for 8GB GPUs', 'Smart loading runs big models on everyday hardware.'),
          feature('gauge', 'Tuned to your hardware', 'A quick speed test finds the best setup for you.'),
          feature('layers', 'Private & offline', t('Models run on your {pc}, and your chats stay there.', { pc: PC })),
        ),
        h('div', { class: 'actions' },
          h('button', { class: 'btn btn-primary btn-lg', onclick: () => show('name') }, 'Get started', icon('arrowRight', 18)),
        ),
      ),
    );
  }

  function name() {
    const go = () => show('scan');
    const input = nameInput(go);
    body.append(
      h('div', { class: 'panel-head me-ask' }, meFace(72), h('h2', null, 'Choose a display name'), input,
        h('p', { class: 'sub me-default' }, h('span', { class: 'me-info', role: 'img', 'data-tip': nameNote, 'aria-label': nameNote }, icon('info', 16)), t('Default will say “{name}” if not selected', { name: NOBODY }))),
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => show('welcome') }, 'Back'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: go }, 'Continue', icon('arrowRight', 16))),
    );
    input.focus();
  }

  const mac = window.lmx.platform === 'darwin';
  const afterLock: Step = mac ? 'access' : 'ready';

  function feature(ic: string, title: string, text: string) {
    return h('div', { class: 'feature' }, h('div', { class: 'feature-icon' }, icon(ic, 20)), h('div', null, h('div', { class: 'feature-title' }, title), h('div', { class: 'feature-text' }, text)));
  }

  function scan() {
    const rows: Record<string, { row: HTMLElement; value: HTMLElement }> = {};
    const list = h('div', { class: 'scan-list' });
    const addRow = (key: string, ic: string, label: string) => {
      const value = h('div', { class: 'scan-value' }, 'Waiting…');
      const row = h('div', { class: 'scan-row pending' }, h('div', { class: 'scan-state' }, h('span', { class: 'spinner' }), icon('check', 16)), h('div', { class: 'scan-icon' }, icon(ic, 18)), h('div', { class: 'scan-label' }, label), value);
      rows[key] = { row, value };
      list.append(row);
    };
    addRow('cpu', 'cpu', 'Processor');
    addRow('ram', 'ram', 'Memory');
    addRow('gpu', 'gpu', mac ? 'Graphics' : 'Graphics card');
    addRow('rambw', 'gauge', 'RAM read speed');
    addRow('vrambw', 'layers', mac ? 'Graphics memory speed' : 'VRAM speed');
    addRow('pcie', 'link', mac ? 'Copy speed to graphics' : 'GPU link (PCIe upload)');
    const bar = h('div', { class: 'progress-fill' });
    const status = h('div', { class: 'scan-status' }, 'Reading your hardware…');
    body.append(
      h('div', { class: 'panel-head' }, h('h2', null, t('Getting to know your {pc}', { pc: PC })), h('p', { class: 'sub' }, 'A few seconds of quick measurements. Nothing leaves your computer.')),
      h('div', { class: 'card scan-card' }, list, h('div', { class: 'progress' }, bar), status),
    );

    const set = (key: string, text: string, ok = true) => {
      const r = rows[key];
      r.value.textContent = text;
      r.row.classList.remove('pending', 'active');
      r.row.classList.add(ok ? 'ok' : 'bad');
    };
    const active = (key: string) => rows[key].row.classList.add('active');
    const progress = (f: number) => bar.style.setProperty('width', `${Math.round(f * 100)}%`);

    (async () => {
      try {
        ['cpu', 'ram', 'gpu'].forEach(active);
        progress(0.08);
        const p = await request<{ hw: HwReport; plan: Plan }>({ type: 'probe' }, ['probe_result']);
        hw = demoHw(p.hw);
        plan = demoPlan(p.plan);
        const c = hw.cpu;
        await sleep(180);
        set('cpu', `${c.brand.replace(/\(R\)|\(TM\)|CPU|@.*$/g, '').replace(/\s+/g, ' ').trim()} · ${t('{n} cores', { n: c.physical_cores })}`);
        progress(0.18);
        await sleep(160);
        const r = hw.ram;
        set('ram', `${fmt(r.installed_gb ?? r.total_gb)} GB ${r.type !== 'unknown' ? r.type : ''}${r.speed_mts ? `-${r.speed_mts}` : ''}${r.sticks ? ` · ${t(r.sticks > 1 ? '{n} sticks' : '{n} stick', { n: r.sticks })}` : ''}`);
        progress(0.26);
        await sleep(160);
        const g = primaryGpu(hw);
        if (g) set('gpu', `${g.name} · ${fmt(g.vram_gb)} GB`);
        else set('gpu', hw.gpu_error ?? 'No GPU found — CPU mode', false);
        progress(0.32);

        status.textContent = t('Measuring memory and GPU bandwidth…');
        ['rambw', 'vrambw', 'pcie'].forEach(active);
        const b = await request<{ bench: Bench; plan: Plan }>({ type: 'bench' }, ['bench_result'], (m) => {
          if (m.type === 'bench_progress') progress(0.32 + 0.6 * (m.progress ?? 0));
        }, 45_000).catch(() => null);
        bench = b?.bench ?? null;
        if (b) plan = demoPlan(b.plan);
        if (bench) set('rambw', `${fmt(bench.ram.read_gbs, 1)} GB/s`);
        else set('rambw', 'Skipped', false);
        await sleep(140);
        if (bench?.gpu) {
          set('vrambw', `${fmt(bench.gpu.vram_bw_gbs)} GB/s`);
          await sleep(140);
          set('pcie', `${fmt(bench.gpu.h2d_gbs, 1)} GB/s`);
        } else {
          set('vrambw', 'Skipped', false);
          set('pcie', 'Skipped', false);
        }
        progress(1);
        status.textContent = t('Done.');
        store.save('hw', hw);
        store.save('bench', bench);
        store.save('plan', plan);
        await sleep(650);
        show('pc');
      } catch (e) {
        status.textContent = t('Scan failed: {error}', { error: (e as Error).message });
        status.classList.add('error');
        body.append(h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', onclick: () => show('scan') }, icon('refresh', 16), 'Try again')));
      }
    })();
  }

  function pc() {
    if (!hw || !plan) return show('scan');
    const g = primaryGpu(hw);
    const tier = plan.tier;
    const blurb: Record<string, string> = {
      '8gb': t('This is exactly the kind of {pc} LocalMaxxer is built for.', { pc: PC }),
      '6gb': t('A smaller GPU works fine: the always-on part of the model lives on it, experts stream from RAM.'),
      '4gb': t('A 4GB card still helps: LocalMaxxer keeps the core of the model on it and runs experts from RAM.'),
      cpu: t('No supported GPU found — LocalMaxxer will run models on your CPU. Expect slower, but usable, speeds.'),
      '12gb': t('Plenty of VRAM: more experts fit on the GPU, so you get extra speed and higher-quality packs.'),
      '16gb+': t('Lots of VRAM: most of the model can live on the GPU. Expect top speeds.'),
    };
    const b = plan.budget;
    body.append(
      h('div', { class: 'panel-head' },
        h('div', { class: `tier-badge ${tier.primary_target ? 'target' : ''}` }, icon(tier.gpu_class === 'cpu' ? 'cpu' : 'gpu', 16), tier.headline, tier.primary_target ? h('span', { class: 'tier-tag' }, 'Main target') : null),
        h('h2', null, t('Your {pc}', { pc: PC })),
        h('p', { class: 'sub' }, mac && g ? t('Your Mac shares its memory between the processor and the graphics, so LocalMaxxer keeps as much of the model as it can right on the GPU.') : blurb[tier.gpu_class] ?? ''),
      ),
      h('div', { class: 'hw-grid' },
        hwCard('cpu', 'Processor', hw.cpu.brand.replace(/\(R\)|\(TM\)|CPU|@.*$/g, '').replace(/\s+/g, ' ').trim(), [
          ['Cores', `${hw.cpu.physical_cores}${hw.cpu.efficiency_cores ? ` (${hw.cpu.perf_cores}P + ${hw.cpu.efficiency_cores}E)` : ''}`],
          ['Expert kernels', kernelName(hw.cpu.kernel_path)],
          hw.cpu.l3_mb > 0 ? ['L3 cache', `${fmt(hw.cpu.l3_mb)} MB`] : ['L2 cache', `${fmt(hw.cpu.l2_mb)} MB`],
        ]),
        hwCard('ram', 'Memory', `${fmt(hw.ram.installed_gb ?? hw.ram.total_gb)} GB ${hw.ram.type !== 'unknown' ? hw.ram.type : ''}`, [
          mac ? ['Type', 'Unified'] : ['Speed', hw.ram.speed_mts ? `${hw.ram.speed_mts} MT/s` : 'Unknown'],
          ['Measured read', bench ? `${fmt(bench.ram.read_gbs, 1)} GB/s` : '—'],
          ['For models', `≈ ${fmt(b.ram_budget_gb, 1)} GB`],
        ]),
        g
          ? hwCard('gpu', 'Graphics', g.name, [
              mac ? ['Graphics can use', `${fmt(g.usable_vram_gb, 1)} GB`] : ['VRAM', `${fmt(g.vram_gb, 1)} GB (${fmt(g.usable_vram_gb, 1)} free)`],
              [mac ? 'Measured speed' : 'Measured VRAM', bench?.gpu ? `${fmt(bench.gpu.vram_bw_gbs)} GB/s` : '—'],
              [mac ? 'Copy speed' : 'PCIe upload', bench?.gpu ? `${fmt(bench.gpu.h2d_gbs, 1)} GB/s` : '—'],
            ])
          : hwCard('gpu', 'Graphics', 'None detected', [['Mode', 'CPU only']]),
      ),
      h('div', { class: 'card how' },
        h('div', { class: 'how-title' }, icon('gauge', 16), 'How LocalMaxxer will use it'),
        h('ul', null,
          g ? h('li', null, h('b', null, 'GPU: '), `${g.backend} · ${gpuKernelName(g.kernel_path)}`) : h('li', null, h('b', null, 'GPU: '), 'not used'),
          h('li', null, h('b', null, 'CPU: '), t('{kernel} expert kernels on {cores} performance cores', { kernel: kernelName(hw.cpu.kernel_path), cores: hw.cpu.perf_cores })),
          g ? h('li', null, h('b', null, mac ? 'Graphics memory: ' : 'VRAM: '), `always-on layers + a cache of the most-used experts, re-shaped for each conversation`) : null,
          h('li', null, h('b', null, 'RAM: '), `the rest of the experts, computed in place by your CPU`),
        ),
      ),
      ...(plan.warnings.length
        ? [h('div', { class: 'tips' }, ...plan.warnings.map((w) => h('div', { class: `tip tip-${w.level}` }, icon(w.level === 'warn' ? 'alert' : 'info', 16), h('div', null, h('div', { class: 'tip-title' }, w.title), h('div', { class: 'tip-text' }, w.text)))))]
        : []),
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-ghost', onclick: () => show('scan') }, icon('refresh', 16), 'Re-scan'),
        h('button', { class: 'btn btn-primary', onclick: () => show('theme') }, 'Continue', icon('arrowRight', 16)),
      ),
    );
  }

  function hwCard(ic: string, title: string, name: string, rows: [string, string][]) {
    return h('div', { class: 'card hw-card' },
      h('div', { class: 'hw-head' }, h('div', { class: 'hw-icon' }, icon(ic, 20)), h('div', null, h('div', { class: 'hw-kind' }, title), h('div', { class: 'hw-name' }, name))),
      h('dl', { class: 'hw-rows' }, ...rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
    );
  }

  function theme() {
    let pick = effectiveTheme();
    const card = (v: 'dark' | 'light', label: string) =>
      h('button', {
        class: `theme-card ${pick === v ? 'on' : ''}`,
        type: 'button',
        onclick: () => {
          pick = v;
          setThemePref(v);
          body.querySelectorAll('.theme-card').forEach((n) => n.classList.toggle('on', n.getAttribute('data-v') === v));
        },
        'data-v': v,
      },
        h('div', { class: `theme-prev ${v}` },
          h('div', { class: 'tp-side' }, h('div', { class: 'tp-btn' }), h('div', { class: 'tp-line' }), h('div', { class: 'tp-line' }), h('div', { class: 'tp-line short' })),
          h('div', { class: 'tp-main' }, h('div', { class: 'tp-bubble' }), h('div', { class: 'tp-text' }), h('div', { class: 'tp-text short' }), h('div', { class: 'tp-box' })),
        ),
        h('div', { class: 'theme-name' }, label, h('span', { class: 'theme-check' }, icon('check', 14))),
      );
    body.append(
      h('div', { class: 'panel-head' }, h('h2', null, 'Pick a look'), h('p', { class: 'sub' }, 'You can switch any time in Settings.')),
      h('div', { class: 'theme-grid' }, card('dark', 'Dark'), card('light', 'Light')),
      h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', onclick: () => show('pc') }, 'Back'), h('button', { class: 'btn btn-primary', onclick: () => show('models') }, 'Continue', icon('arrowRight', 16))),
    );
  }

  function models() {
    if (!plan || !hw) return show('scan');
    const ram = hw.ram.installed_gb ?? hw.ram.total_gb;
    const mine = myTier(ram);
    const label = (id: string, vid: string | null) => {
      const m = plan!.models.find((x) => x.id === id);
      const v = variantsOf(id).find((x) => x.variant === vid);
      const pv = m?.variants?.find((x) => x.id === vid);
      return { name: m?.name ?? id, ver: bitsOf(vid) ? `${bitsOf(vid)}-bit` : '', gb: v ? v.total / 1e9 : pv?.download_gb ?? 0 };
    };
    let pick: [string, string | null] | null = null;
    const saved = store.load<string | null>('model', null);
    for (const t of tiers()) {
      if (t.ram !== mine) continue;
      pick = t.picks.find(([id]) => id === saved) ?? t.picks[0] ?? null;
    }
    const list = h('div', { class: 'onb-tiers' });
    let imgPick: string | null = null;
    const imageRow = (v: string) => {
      const info = imageKind(v)!;
      const on = imgPick === v;
      return h('button', { class: `onb-pick onb-img ${on ? 'on' : ''}`, type: 'button', onclick: () => { imgPick = on ? null : v; render(); } },
        h('span', { class: 'onb-pick-main' },
          h('span', { class: 'onb-pick-name' }, info.name, h('span', { class: 'tier-ver' }, info.bits)),
          h('span', { class: 'onb-pick-sub' }, t('Optional · {gb} GB download · makes pictures from your words', { gb: fmt(imageSize(v) / 1e9, 1) })),
        ),
        h('span', { class: `onb-box ${on ? 'on' : ''}` }, on ? icon('check', 13) : null),
      );
    };
    const render = () => {
      list.replaceChildren(...tiers().map((tier) => {
        return h('div', { class: `onb-tier ${tier.ram === mine ? 'mine' : ''}` },
          h('div', { class: 'onb-tier-head' }, tier.title, tier.ram === mine ? h('span', { class: 'badge accent' }, t('This {pc}', { pc: PC })) : null),
          ...tier.picks.filter(([, vid]) => vid).map(([id, vid]) => {
            const l = label(id, vid);
            const on = !!pick && pick[0] === id && pick[1] === vid;
            return h('button', {
              class: `onb-pick ${on ? 'on' : ''}`,
              type: 'button',
              onclick: () => {
                pick = [id, vid];
                render();
              },
            },
              h('span', { class: 'onb-pick-main' }, h('span', { class: 'onb-pick-name' }, l.name, h('span', { class: 'tier-ver' }, l.ver)), h('span', { class: 'onb-pick-sub' }, `${t('{gb} GB download', { gb: fmt(l.gb, 1) })}${fromDrive(id, vid, ram) ? t(' · partly from the SSD, slower') : ''}`)),
              on ? h('span', { class: 'om-check' }, icon('check', 15)) : null,
            );
          }),
          imageRow(tier.image),
        );
      }));
    };
    render();
    requestAnimationFrame(() => list.querySelector('.onb-tier.mine')?.scrollIntoView({ block: 'start' }));
    body.append(
      h('div', { class: 'panel-head' }, h('h2', null, 'Choose a model'), h('p', { class: 'sub' }, t('We picked the best fit for {ram} GB of RAM. You can add or switch models any time in Settings.', { ram: fmt(ram) }))),
      list,
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-ghost', onclick: () => show('theme') }, 'Back'),
        h('button', { class: 'btn btn-primary', onclick: () => {
          if (pick) {
            modelId = pick[0];
            store.save('model', pick[0]);
            if (pick[1]) store.save(`variant.${pick[0]}`, pick[1]);
          }
          if (imgPick) startImageDownload(imgPick);
          show('lock');
        } }, 'Continue', icon('arrowRight', 16)),
      ),
    );
  }

  function lock() {
    const on = store.vaultOn();
    const status = h('div', { class: 'lock-status' }, on ? t('App lock is on. Your chats and bots are encrypted on this {pc}.', { pc: PC }) : '');
    body.append(
      h('div', { class: 'panel-head' }, h('div', { class: 'lock-hero' }, icon('lock', 28)), h('h2', null, 'Lock it with a PIN'), h('p', { class: 'sub' }, t('Optional. With a PIN, your chats and bots are encrypted on this {pc} (AES-256), and LocalMaxxer asks for the PIN when it starts. Three wrong PINs erase everything.', { pc: PC }))),
      h('div', { class: 'card lock-points' },
        h('div', null, icon('shield', 16), 'Encrypted chats and bots, decrypted only in memory'),
        h('div', null, icon('lock', 16), 'Lock instantly from the sidebar'),
        h('div', null, icon('alert', 16), 'Panic button in Settings erases everything'),
      ),
      status,
      h('div', { class: 'actions' },
        h('button', { class: 'btn btn-ghost', onclick: () => show(afterLock) }, on ? 'Continue' : 'Skip for now'),
        on ? null : h('button', { class: 'btn btn-primary', onclick: async () => {
          const ok = await setupPin(async (pin) => {
            const data = store.secureData();
            const done = await window.lmx.lockEnable(pin, data, store.plainSnapshot());
            if (done) store.useVault(data);
            return done;
          });
          if (ok) show(afterLock);
        } }, icon('lock', 16), 'Set a PIN'),
      ),
    );
  }

  function access() {
    const rows = h('div', { class: 'pcp-rows' });
    const go = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => leave() }, 'Skip for now');
    let left = false;
    const leave = () => {
      left = true;
      show('ready');
    };
    const row = (title: string, sub: string, ok: boolean, label: string, kind: 'accessibility' | 'microphone') =>
      h('div', { class: 'pcp-row' },
        h('span', { class: `pcp-dot ${ok ? 'ok' : ''}` }),
        h('div', { class: 'pcp-text' }, h('b', null, title), h('small', null, sub)),
        ok ? h('span', { class: 'pcp-ok' }, 'Allowed') : h('button', { class: 'btn btn-sm', type: 'button', onclick: async () => { await window.lmx.pcPermissionAsk(kind); void check(); } }, label),
      );
    let last = '';
    const check = async () => {
      const st = await window.lmx.pcPermission();
      if (!st || left) return;
      const mic = st.microphone === 'granted';
      const now = `${st.accessibility}|${st.microphone}`;
      if (now === last) return;
      last = now;
      rows.replaceChildren(
        row('Accessibility', 'For PC Maxxer: lets Qwen 4 read app windows, click and type when you ask it to. Also lets Esc stop it.', st.accessibility, 'Open Settings', 'accessibility'),
        row('Microphone', 'For voice typing and PC Maxxer (Voice). Your voice is turned into text on this Mac.', mic, st.microphone === 'denied' ? 'Open Settings' : 'Allow', 'microphone'),
      );
      go.textContent = st.accessibility && mic ? 'Continue' : 'Skip for now';
    };
    const poll = async () => {
      while (!left && rows.isConnected) {
        await check();
        await sleep(1200);
      }
    };
    body.append(
      h('div', { class: 'panel-head' }, h('h2', null, 'Let LocalMaxxer help on your Mac'), h('p', { class: 'sub' }, 'Optional. Chat, code, images and videos work without this. macOS asks once, and you can change it any time in System Settings.')),
      h('div', { class: 'card onb-access' }, rows, h('p', { class: 'pcp-note' }, 'For Accessibility, switch LocalMaxxer on in the list that opens, then come back here.')),
      h('div', { class: 'actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { left = true; show('lock'); } }, 'Back'), go),
    );
    requestAnimationFrame(() => void poll());
  }

  function ready() {
    const m = plan?.models.find((x) => x.id === modelId) ?? null;
    const vid = m ? store.load<string | null>(`variant.${m.id}`, null) : null;
    const st = m ? variantsOf(m.id).find((x) => x.variant === vid) ?? variantsOf(m.id)[0] : null;
    const have = st?.status === 'done';
    store.save('onboarded', true);
    body.append(
      h('div', { class: 'hero ready' },
        h('div', { class: 'hero-logo' }, logo(56)),
        h('h1', { class: 'hero-title' }, 'Welcome to LocalMaxxer'),
        h('p', { class: 'lead' }, !m ? t('Pick a model any time in Settings.') : have ? t('{name} is downloaded and ready. Say hi.', { name: m.name }) : t('Your model is {name}{label}. It downloads once, stays on this {pc} and is checked for integrity before use.', { name: m.name, label: st ? ` (${st.label})` : '', pc: PC })),
        m && st ? h('div', { class: 'card dl-card' }, downloadPanel(m.id, { variant: st.variant })) : null,
        m && !have ? h('p', { class: 'sub' }, 'You can open LocalMaxxer while it downloads. Chat starts as soon as it finishes.') : null,
        h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary btn-lg', onclick: () => hw && plan && onDone({ hw, bench, plan, modelId }) }, 'Open LocalMaxxer', icon('arrowRight', 18))),
      ),
    );
  }
  show(startAt);
}

export function primaryGpu(hw: HwReport) {
  return hw.primary_gpu === null ? null : hw.gpus.find((g) => g.index === hw.primary_gpu) ?? null;
}

function kernelName(k: string): string {
  return ({ 'avx512-vnni': 'AVX-512 VNNI', 'avx-vnni': 'AVX-VNNI', avx2: 'AVX2', neon: 'NEON', scalar: 'Scalar' } as Record<string, string>)[k] ?? k;
}

function gpuKernelName(k: string): string {
  return ({ 'coopmat+int8dot': 'matrix cores + int8 dot product', int8dot: 'int8 dot-product kernels (no matrix cores)', 'fp16/fp32': 'FP16 kernels' } as Record<string, string>)[k] ?? k;
}
