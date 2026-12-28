import { HwReport } from './api.js';
import { fmt, h, PC } from './dom.js';
import { downloadPanel, variantsOf } from './downloads.js';
import { primaryGpu } from './onboarding.js';

const MODEL = 'qwen4-35b-a3b';

export function uncensoredBuilds(hw: HwReport): HTMLElement | null {
  const builds = variantsOf(MODEL).filter((v) => /^(sc117|abiray)-/.test(v.variant));
  if (!builds.length) return null;
  const room = 0.7 * (hw.ram.installed_gb ?? hw.ram.total_gb) + (primaryGpu(hw)?.vram_gb ?? 0) - 1;
  return h('div', null,
    h('div', { class: 'm-group' }, 'Uncensored Qwen 4'),
    ...builds.map((v) => h('div', { class: 'card tier-row', style: { flexDirection: 'column', alignItems: 'stretch', gap: '8px', marginBottom: '8px' } },
      h('div', { class: 'tier-main' },
        h('div', { class: 'tier-name' }, h('span', null, v.label)),
        h('div', { class: 'tier-sub' }, v.total / 1e9 > room ? `${v.note} · may not fit this ${PC} (${fmt(v.total / 1e9, 0)} GB)` : v.note),
      ),
      downloadPanel(MODEL, { variant: v.variant, removable: true }),
    )),
  );
}
