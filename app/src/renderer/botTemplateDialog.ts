import type { Bot } from './bots.js';
import { botFromTemplate, parseTemplate, templateOf } from './botTemplate.js';
import { askBox } from './ask.js';
import { h, icon } from './dom.js';

function templateDialog(title: string, note: string, initial: string, action: string, go: (raw: string, close: () => void) => void, extra?: HTMLElement) {
  const area = h('textarea', { class: 'mb-area', rows: 10, 'aria-label': 'Template JSON', spellcheck: 'false' });
  area.value = initial;
  const close = () => { back.remove(); document.removeEventListener('keydown', key, true); };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const back = h('div', { class: 'modal-back', onmousedown: (e: Event) => { if (e.target === back) close(); } },
    h('div', { class: 'modal ask-box', role: 'dialog', 'aria-label': title },
      h('button', { class: 'modal-x', type: 'button', 'aria-label': 'Close', onclick: close }, icon('close', 15)),
      h('h3', null, title), h('p', null, note), extra, area,
      h('div', { class: 'ask-row' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: close }, 'Cancel'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => go(area.value, close) }, action))));
  document.addEventListener('keydown', key, true);
  document.body.append(back);
  area.focus();
  return area;
}

export function exportBotTemplate(bot: Bot, toast: (text: string) => void): void {
  const include = h('input', { type: 'checkbox', 'aria-label': 'Include job text' });
  const extra = h('label', null, include, ' Include job text (review for private information)');
  const area = templateDialog('Share bot template',
    'Only portable settings are included. Job text is excluded by default; names, labels and any job text may contain private information. Review and edit the JSON before copying. No history, schedules, folders, skills or permissions are exported.',
    JSON.stringify(templateOf(bot), null, 2), 'Copy reviewed template', (raw, close) => {
      try {
        const safe = parseTemplate(raw);
        void window.lmx.copy(JSON.stringify(safe, null, 2)).then((ok) => {
          toast(ok ? 'Template copied. Share it only with people you trust.' : 'Could not copy the template.');
          if (ok) close();
        }).catch(() => toast('Could not copy the template.'));
      } catch (e) { toast((e as Error).message); }
    }, extra);
  include.addEventListener('change', () => {
    try {
      const safe = parseTemplate(area.value);
      area.value = JSON.stringify({ ...safe, prompt: include.checked ? bot.prompt : '' }, null, 2);
    } catch (e) { include.checked = !include.checked; toast((e as Error).message); }
  });
}

export function importBotTemplate(createId: () => string, put: (bot: Bot) => void, toast: (text: string) => void): void {
  templateDialog('Import bot template', 'Paste a version 1 template from someone you trust. Review all text. The new bot starts with no schedule, no inherited folder or grants, and asks before actions.',
    '', 'Review import', (raw, close) => {
      try {
        const template = parseTemplate(raw);
        close();
        askBox('Create disabled bot?', `Name: ${template.name}\nLabel: ${template.label || '(none)'}\nJob: ${template.prompt || '(none — add a job in Settings)'}\nThe bot will not run automatically.`, [
          { label: 'Cancel', go: () => {} },
          { label: 'Create disabled bot', main: true, go: () => put(botFromTemplate(template, createId(), Date.now())) },
        ]);
      } catch (e) { toast((e as Error).message); }
    });
}
