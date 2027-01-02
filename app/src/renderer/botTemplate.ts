import type { Bot } from './bots.js';

export interface BotTemplate {
  version: 1;
  name: string;
  label: string;
  color: number;
  thinking: boolean;
  prompt: string;
}

// Copy only portable fields. A job's free-form text is deliberately opt-in.
export function templateOf(bot: Bot, includePrompt = false): BotTemplate {
  return {
    version: 1, name: bot.name, label: bot.label ?? '', color: bot.look.color,
    thinking: bot.thinking, prompt: includePrompt ? bot.prompt : '',
  };
}

export function parseTemplate(raw: string): BotTemplate {
  if (raw.length > 128_000) throw new Error('This template is too large.');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('Paste valid template JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid bot template.');
  const data = value as Record<string, unknown>;
  const allowed = ['version', 'name', 'label', 'color', 'thinking', 'prompt'];
  if (Object.keys(data).some((k) => !allowed.includes(k)) || data.version !== 1 ||
      typeof data.name !== 'string' || !data.name.trim() || data.name.length > 40 ||
      typeof data.label !== 'string' || data.label.length > 60 ||
      typeof data.color !== 'number' || !Number.isInteger(data.color) || data.color < 0 || data.color > 7 ||
      typeof data.thinking !== 'boolean' || typeof data.prompt !== 'string' || data.prompt.length > 100_000) {
    throw new Error('Invalid version 1 bot template. Only name, label, color, thinking and job text are supported.');
  }
  return { version: 1, name: data.name.trim(), label: data.label, color: data.color, thinking: data.thinking, prompt: data.prompt };
}

export function botFromTemplate(template: BotTemplate, id: string, now: number): Bot {
  return {
    id, name: template.name, label: template.label, look: { color: template.color },
    prompt: template.prompt, thinking: template.thinking, perm: 'ask', enabled: false,
    schedule: { kind: 'manual' }, created: now, since: now, count: 0, runs: [], alert: 'note',
  };
}
