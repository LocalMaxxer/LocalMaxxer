import { HwReport, ModelRec } from './api.js';
import { fmt, h, PC } from './dom.js';
import { variantsOf } from './downloads.js';
import { primaryGpu } from './onboarding.js';

export function uncensoredBuilds(model: ModelRec | undefined, hw: HwReport, actions: (m: ModelRec, variant: string) => HTMLElement): HTMLElement | null {
  if (!model) return null;
  const builds = variantsOf(model.id).filter((v) => /^(sc117|abiray)-/.test(v.variant));
  if (!builds.length) return null;
  const room = 0.7 * (hw.ram.installed_gb ?? hw.ram.total_gb) + (primaryGpu(hw)?.vram_gb ?? 0) - 1;
  return h('div', { class: 'tier mine' },
    h('div', { class: 'm-group tier-head' }, 'Uncensored Qwen 4'),
    ...builds.map((v) => h('div', { class: 'card tier-row' },
      h('div', { class: 'tier-main' },
        h('div', { class: 'tier-name' }, h('span', null, model.name), h('span', { class: 'tier-ver' }, v.label)),
        h('div', { class: 'tier-sub' }, `${fmt(v.total / 1e9, 1)} GB${v.status === 'done' ? ' · downloaded' : ' download'} · fewer refusals than the original${v.total / 1e9 > room ? ` · may not fit this ${PC}` : ''}`),
      ),
      actions(model, v.variant),
    )),
  );
}
