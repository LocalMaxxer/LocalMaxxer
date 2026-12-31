import { h, icon } from './dom.js';
import { Bot, Cycle } from './bots.js';
import { botAvatar } from './botface.js';

export interface MentionDeps {
  bots(): Bot[];
  cycles?(): Cycle[];
  pick(bot: Bot): void;
  pickCycle?(cycle: Cycle): void;
  newBot(): void;
  toast(text: string): void;
}

export function mentionMenu(deps: MentionDeps) {
  const menu = h('div', { class: 'mention-menu hidden' });
  let open = false;
  let query = '';
  let active = 0;

  const filteredBots = (): Bot[] => {
    const all = deps.bots();
    if (!query) return all;
    const q = query.toLowerCase();
    return all.filter((b) => b.name.toLowerCase().includes(q) || b.label?.toLowerCase().includes(q));
  };

  const filteredCycles = (): Cycle[] => {
    const all = deps.cycles?.() ?? [];
    if (!query) return all;
    const q = query.toLowerCase();
    return all.filter((c) => c.name.toLowerCase().includes(q));
  };

  const render = () => {
    const bots = filteredBots();
    const cycles = filteredCycles();
    const rows: HTMLElement[] = [];
    if (bots.length) {
      rows.push(...bots.map((b, i) => {
        const row = h('button', {
          class: `mention-row ${i === active ? 'active' : ''}`,
          type: 'button',
          onclick: () => {
            deps.pick(b);
            close();
          },
        },
          botAvatar(b.look, 'idle', 20) as unknown as Node,
          h('div', { class: 'mention-text' },
            h('div', { class: 'mention-name' }, b.name),
            b.label ? h('div', { class: 'mention-label' }, b.label) : null,
          ),
        );
        return row;
      }));
    }
    if (cycles.length) {
      rows.push(...cycles.map((c, i) => {
        const idx = bots.length + i;
        const row = h('button', {
          class: `mention-row mention-cycle ${idx === active ? 'active' : ''}`,
          type: 'button',
          onclick: () => {
            deps.pickCycle?.(c);
            close();
          },
        },
          icon('crew', 20),
          h('div', { class: 'mention-text' },
            h('div', { class: 'mention-name' }, c.name),
            h('div', { class: 'mention-label' }, `Cycle · ${c.steps.length} bot${c.steps.length !== 1 ? 's' : ''}`),
          ),
        );
        return row;
      }));
    }
    if (!bots.length && !cycles.length && query) {
      rows.push(h('div', { class: 'mention-empty' }, `No bot or cycle matches "${query}".`));
    }
    rows.push(h('button', {
      class: 'mention-row mention-new',
      type: 'button',
      onclick: () => {
        deps.newBot();
        close();
      },
    },
      icon('plus', 16),
      h('span', null, 'Create a new bot'),
    ));
    menu.replaceChildren(...rows);
  };

  const show = (q: string) => {
    query = q;
    active = 0;
    render();
    menu.classList.remove('hidden');
    open = true;
  };

  const close = () => {
    menu.classList.add('hidden');
    open = false;
    query = '';
    active = 0;
  };

  const move = (dir: 1 | -1) => {
    if (!open) return;
    const total = filteredBots().length + filteredCycles().length + 1;
    active = (active + dir + total) % total;
    render();
  };

  const pick = (): Bot | Cycle | null => {
    if (!open) return null;
    const bots = filteredBots();
    const cycles = filteredCycles();
    if (active < bots.length) return bots[active];
    if (active < bots.length + cycles.length) return cycles[active - bots.length];
    return null;
  };

  const isOpen = () => open;
  const hasQuery = () => !!query;

  return { el: menu, show, close, move, pick, isOpen, hasQuery };
}