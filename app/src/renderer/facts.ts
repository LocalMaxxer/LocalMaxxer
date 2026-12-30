import { h, icon } from './dom.js';

export interface Facts {
  params?: string;
  experts?: string;
  context?: number;
  thinks?: boolean;
  sees?: boolean;
  size?: number;
  speed?: string;
}

const OF: Record<string, Facts> = {
  'qwen4-35b-a3b': { params: '35B', experts: '8 of 256', context: 1048576, thinks: true, sees: true },
  'qwen4-35b-a3b-uncensored': { params: '35B', experts: '8 of 256', context: 1048576, thinks: true, sees: true },
  'nemochonk-nano-95b': { params: '95B', experts: '10 of 512', context: 1048576, thinks: true, sees: true },
  'deepseek-v4.1-flash': { params: '552B', experts: '6 of 384', context: 1048576, thinks: true },
  'lfm2.5-8b-a1b': { params: '8B', experts: '4 of 32', context: 131072 },
  'muse-glimmer-1.5-30b': { params: '30B', context: 1048576, thinks: true, sees: true },
};

const FACES: [RegExp, string][] = [[/^qwen/i, 'Qwen'], [/^nemochonk/i, 'mistralai'], [/^deepseek/i, 'deepseek-ai'], [/^lfm/i, 'LiquidAI'], [/^muse/i, 'meta-models'], [/^whisper/i, 'openai'], [/^kokoro/i, 'hexgrad']];

export const factsOf = (id: string): Facts => OF[id] ?? {};
export const faceName = (id: string): string => (id.startsWith('own--') ? '' : FACES.find(([re]) => re.test(id))?.[1] ?? id);
export const ctxWord = (n: number): string => (n >= 1e6 ? `${Math.round(n / 1048576) || 1}M` : `${Math.round(n / 1024)}K`);
export const sizeWord = (b: number): string => (b >= 9.95e9 ? `${Math.round(b / 1e9)} GB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);

const FREED = /^(uncensored|unfiltered|abliterated|abliterix|heretic|decensored|derestricted|jailbroken|amoral|norefusals?)$/i;
const NOISE = /^(\d+(\.\d+)?[bm]|a\d+(\.\d+)?b|\d+(\.\d+)?b-a\d+(\.\d+)?b|instruct|it|chat|preview|gguf|hf|v\d+(\.\d+)*|q\d.*|iq\d.*|ud|ad|mxfp\d|fp\d+|bf16|qat|imatrix|i1|ultra|aggressive|balanced|mtp|\d{4})$/i;

export function plainName(name: string): string {
  const words = name.replace(/\u2026/g, '').split(/[\s_-]+/).filter(Boolean);
  const free = words.some((w) => FREED.test(w));
  const kept = words.filter((w, i) => i === 0 || (!FREED.test(w) && !NOISE.test(w))).slice(0, 3);
  const base = kept.join(' ').replace(/^(qwen|gemma|llama|phi|glm|mistral|deepseek)(\d)/i, '$1 $2').replace(/^[a-z]/, (c) => c.toUpperCase()).replace(/^Gpt\b/, 'GPT').replace(/\boss\b/, 'OSS');
  const only = kept.length === 1 && !/\d/.test(base) ? words.find((w) => /^\d+(\.\d+)?b$/i.test(w)) : undefined;
  return [base, only?.toUpperCase(), free ? 'Uncensored' : ''].filter(Boolean).join(' ');
}

export function factRow(f: Facts): HTMLElement {
  const one = (ic: string, text: string | undefined, tip: string) => (text ? h('span', { class: 'fact', title: tip }, icon(ic, 14), text) : null);
  return h('div', { class: 'facts' },
    one('nodes', f.params, 'Parameters'),
    one('crew', f.experts, 'Experts used for each word'),
    one('lines', f.context ? ctxWord(f.context) : undefined, 'Context in tokens'),
    one('brain', f.thinks ? 'Thinks' : undefined, 'Can think before it answers'),
    one('eye', f.sees ? 'Vision' : undefined, 'Understands pictures'),
    one('drive', f.size ? sizeWord(f.size) : undefined, 'Size on your drive'),
    one('gauge', f.speed, 'Expected speed'),
  );
}
