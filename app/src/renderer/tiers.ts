import { PC } from './dom.js';
import { HwReport, Plan } from './api.js';
import { variantsOf } from './downloads.js';

export interface HubPick {
  repo: string;
  version: string;
  name: string;
  maker: string;
  params: string;
  context: number;
  size: number;
  sees?: boolean;
}

const BOLT: HubPick = { repo: 'turintech/Nemotron-3.5-Bolt-E4B-Artemis-GGUF', version: 'turintech-Q4_K_XL', name: 'Nemotron 3.5 Bolt', maker: 'nvidia', params: 'E4B', context: 131072, size: 5059042304 + 398892032, sees: true };

export interface Tier {
  ram: number;
  title: string;
  picks: [string, string | null][];
  hub?: HubPick[];
  image: string;
}

const NEMO = 'nemochonk-nano-95b';
const FREE = 'qwen4-35b-a3b-uncensored';
const DEEP: [string, string] = ['deepseek-v4.1-flash', 'ud_iq1_s'];

export function tiers(): Tier[] {
  const lfm = variantsOf('lfm2.5-8b-a1b').find((x) => x.status === 'done')?.variant ?? 'LiquidAI-Q4_K_M';
  return [
    { ram: 128, title: '128 GB RAM or more', picks: [['qwen4-35b-a3b', 'q8_0'], [FREE, 'q8_0'], [NEMO, 'ud_q4_k_xl'], DEEP, ['lfm2.5-8b-a1b', lfm]], hub: [BOLT], image: 'dit-q8' },
    { ram: 64, title: '64 GB RAM', picks: [['qwen4-35b-a3b', 'q8_0'], [FREE, 'q8_0'], [NEMO, 'ud_q4_k_xl'], DEEP, ['lfm2.5-8b-a1b', lfm]], hub: [BOLT], image: 'dit-q8' },
    { ram: 32, title: '32 GB RAM', picks: [['qwen4-35b-a3b', 'ud_q4_k_xl_35'], [FREE, 'q5_k_m'], [NEMO, 'ud_iq2_xxs'], DEEP, ['lfm2.5-8b-a1b', lfm]], hub: [BOLT], image: 'dit-q8' },
    { ram: 24, title: '24 GB RAM', picks: [['qwen4-35b-a3b', 'q4_k_m'], [FREE, 'q4_k_m'], [NEMO, 'ud_iq2_xxs'], DEEP, ['lfm2.5-8b-a1b', lfm]], hub: [BOLT], image: 'dit' },
    { ram: 16, title: '16 GB RAM', picks: [['qwen4-35b-a3b', 'ud_iq2_xxs_35'], [FREE, 'iq2_xxs'], [NEMO, 'ud_iq2_xxs'], DEEP, ['lfm2.5-8b-a1b', lfm]], hub: [BOLT], image: 'dit' },
    { ram: 8, title: '8 GB RAM', picks: [['qwen4-35b-a3b', 'ud_iq2_xxs_35'], [FREE, 'iq2_xxs'], ['lfm2.5-8b-a1b', lfm]], hub: [BOLT], image: 'dit' },
  ];
}

export const hubId = (repo: string): string => `hf--${repo.replace('/', '--')}`;

export const inTurbo = (id: string): boolean => tiers().some((t) => t.picks.some(([i]) => i === id) || t.hub?.some((x) => hubId(x.repo) === id));

const FIRST: Record<string, number> = { iq2_xxs: 16, ud_iq2_xxs: 16, ud_iq2_xxs_35: 16, q4_k_m: 24, ud_q5_k_m: 32 };

export function needRam(id: string, vid: string | null): number {
  if (id.startsWith('qwen4-35b-a3b') && vid && FIRST[vid]) return FIRST[vid];
  const rams = tiers().filter((t) => t.picks.some(([i, v]) => i === id && v === vid)).map((t) => t.ram);
  return rams.length ? Math.min(...rams) : 8;
}

export const fromDrive = (id: string, vid: string | null, ram: number): boolean => ram + 1 < needRam(id, vid);

export function bitsOf(variant: string | null | undefined): number | null {
  const m = /i?q(\d)/i.exec(variant ?? '');
  return m ? Number(m[1]) : null;
}

export function withBits(name: string, variant: string | null | undefined): string {
  const b = bitsOf(variant);
  return b && b > 1 ? `${name} (${b} Bit)` : name;
}

export function myTier(ramGb: number): number {
  return tiers().find((t) => ramGb + 1 >= t.ram)?.ram ?? 8;
}

export function demoHw(hw: HwReport): HwReport {
  if (!window.lmx.demo) return hw;
  const gpus = hw.gpus.map((g) => (g.index === hw.primary_gpu ? { ...g, name: 'Radeon RX 7600', vram_gb: 8, usable_vram_gb: 7.4 } : g));
  return { ...hw, cpu: { ...hw.cpu, brand: 'AMD Ryzen 5 5600', physical_cores: 6, l3_mb: 32 }, ram: { ...hw.ram, total_gb: 32, type: 'DDR4', speed_mts: 3200, sticks: 2 }, gpus };
}

export function demoPlan(plan: Plan): Plan {
  if (!window.lmx.demo) return plan;
  return { ...plan, tier: { ...plan.tier, headline: plan.tier.headline.replace(/\d+\s?GB RAM/i, '32GB RAM') }, budget: { ...plan.budget, ram_total_gb: 32, ram_budget_gb: 24.5 } };
}