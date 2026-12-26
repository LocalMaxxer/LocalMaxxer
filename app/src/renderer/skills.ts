import { h, icon } from './dom.js';
import { pixelArt } from './empty.js';
import { Skill } from './api.js';

export const MAX_ACTIVE = 8;
const SHARE = 0.35;

export interface SkillDeps {
  picked(): string[];
  pick(ids: string[]): void;
  context(): number;
  locked(): boolean;
  toast(text: string): void;
}

export interface SkillUse {
  note: string | null;
  names: { id: string; name: string }[];
  dirs: string[];
  left: string[];
}

const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}K tokens` : `${Math.max(10, Math.round(n / 10) * 10)} tokens`);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createSkills(deps: SkillDeps) {
  let all: Skill[] = [];
  let query = '';
  let importing = false;

  const btn = h('button', { class: 'ctl-icon off sk-btn', type: 'button', 'data-tip': 'Skills', 'aria-label': 'Skills', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, icon('book', 17)) as HTMLButtonElement;
  const menu = h('div', { class: 'ipop-menu sk-menu hidden', role: 'dialog', 'aria-label': 'Skills' });
  const wrap = h('div', { class: 'ipop sk-wrap' }, btn, menu);
  const dim = h('div', { class: 'pop-dim' });
  const search = h('input', { class: 'sk-search-input', type: 'text', placeholder: 'Search skills', spellcheck: 'false' }) as HTMLInputElement;
  const searchRow = h('div', { class: 'sk-search' }, icon('search', 14), search);
  const list = h('div', { class: 'sk-list' });
  const foot = h('div', { class: 'sk-foot' });

  const isOpen = () => !menu.classList.contains('hidden');
  const active = () => deps.picked().filter((id) => all.some((s) => s.id === id));

  const refresh = async () => {
    all = (await window.lmx.skills()) ?? [];
    sync();
  };

  function toggle(s: Skill) {
    if (deps.locked()) {
      deps.toast('Wait for the answer to finish, then change the skills.');
      return;
    }
    const cur = active();
    if (cur.includes(s.id)) deps.pick(cur.filter((x) => x !== s.id));
    else if (cur.length >= MAX_ACTIVE) deps.toast(`Up to ${MAX_ACTIVE} skills can be on at once. Turn one off first.`);
    else deps.pick([...cur, s.id]);
    sync();
  }

  async function remove(s: Skill) {
    if (!(await window.lmx.skillRemove(s.id))) {
      deps.toast('That skill could not be removed.');
      return;
    }
    if (deps.picked().includes(s.id)) deps.pick(deps.picked().filter((x) => x !== s.id));
    await refresh();
    deps.toast(`Removed ${s.name}. The file you imported is still where it was.`);
  }

  function renderList() {
    const on = active();
    const q = query.trim().toLowerCase();
    const found = all.filter((s) => !q || `${s.name} ${s.description}`.toLowerCase().includes(q));
    searchRow.classList.toggle('hidden', all.length < 5);
    if (!all.length) {
      list.replaceChildren(h('div', { class: 'sk-empty' }, h('div', { class: 'blank-art' }, pixelArt('skill') as unknown as Node), h('b', null, 'No skills yet'), h('span', null, 'A skill is a text file that teaches the AI how to do something, like writing in your style or following a checklist.')));
    } else if (!found.length) {
      list.replaceChildren(h('div', { class: 'sk-empty' }, h('span', null, `Nothing matches “${query.trim()}”.`)));
    } else {
      list.replaceChildren(...found.map((s) => {
        const sel = on.includes(s.id);
        return h('div', { class: `sk-row ${sel ? 'on' : ''}` },
          h('button', { class: 'sk-pick', type: 'button', role: 'checkbox', 'aria-checked': String(sel), onclick: () => toggle(s) },
            h('span', { class: 'sk-box' }, sel ? icon('check', 12) : null),
            h('span', { class: 'sk-text' }, h('span', { class: 'sk-name', title: s.name }, s.name), s.description ? h('span', { class: 'sk-desc' }, s.description) : null, h('span', { class: 'sk-size' }, tokens(s.tokens))),
          ),
          h('button', { class: 'sk-del', type: 'button', title: `Remove ${s.name}`, 'aria-label': `Remove ${s.name}`, onclick: () => void remove(s) }, icon('trash', 13)),
        );
      }));
    }
    const sum = all.filter((s) => on.includes(s.id)).reduce((n, s) => n + s.tokens, 0);
    foot.replaceChildren(
      h('span', { class: 'sk-sum' }, on.length ? `${on.length} on · ${tokens(sum)}` : 'None on in this chat'),
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => openImport() }, icon('plus', 14), 'Import skill'),
    );
  }

  function sync() {
    const on = active();
    const tip = on.length === 0 ? 'Skills' : on.length === 1 ? `Skill: ${all.find((s) => s.id === on[0])?.name ?? 'on'}` : `Skills: ${on.length} on`;
    btn.setAttribute('data-tip', tip);
    btn.setAttribute('aria-label', tip);
    btn.classList.toggle('on', on.length > 0);
    btn.classList.toggle('off', !on.length);
    if (isOpen()) renderList();
  }

  const outside = (e: Event) => {
    if (!importing && !wrap.contains(e.target as Node)) close();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || importing) return;
    e.stopPropagation();
    close();
  };
  function close() {
    menu.classList.add('hidden');
    wrap.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
    dim.remove();
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', esc, true);
  }
  function open() {
    query = '';
    search.value = '';
    menu.replaceChildren(h('div', { class: 'ipop-title' }, 'Skills in this chat'), searchRow, list, foot);
    menu.classList.remove('hidden');
    wrap.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    document.body.append(dim);
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', esc, true);
    renderList();
    void refresh().then(() => all.length >= 5 && search.focus());
  }
  btn.addEventListener('click', () => (isOpen() ? close() : open()));
  search.addEventListener('input', () => {
    query = search.value;
    renderList();
  });

  function openImport() {
    if (importing) return;
    importing = true;
    let busy = false;
    const body = h('div', { class: 'sk-imp-body' });
    const done = () => {
      if (busy) return;
      importing = false;
      back.remove();
      document.removeEventListener('keydown', key, true);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      done();
    };
    const drop = h('button', { class: 'sk-drop', type: 'button', onclick: () => void window.lmx.skillPick().then((p) => { if (p?.length) void load(p); }) },
      h('span', { class: 'sk-drop-ic' }, icon('file', 22)),
      h('b', null, 'Choose a skill file'),
      h('span', null, 'or drop a .md file here'),
    );
    const fail = h('div', { class: 'sk-fail hidden' });
    const start = () => body.replaceChildren(drop, fail, h('p', { class: 'sk-note' }, 'A skill tells the AI what to do, so only import files from people you trust. Skills work with every model.'));
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('over');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      drop.classList.remove('over');
      const paths = Array.from(e.dataTransfer?.files ?? []).map((f) => window.lmx.filePath(f)).filter(Boolean);
      if (paths.length) void load(paths);
    });

    async function load(paths: string[]) {
      busy = true;
      const name = h('span', { class: 'sk-imp-name' });
      const stage = h('span', { class: 'sk-imp-stage' });
      const pct = h('span', { class: 'sk-imp-pct' }, '0%');
      const fill = h('div', { class: 'progress-fill' });
      const mark = h('span', { class: 'sk-imp-ic' }, h('span', { class: 'spinner-sm' }));
      body.replaceChildren(h('div', { class: 'sk-imp-row' }, mark, h('div', { class: 'sk-imp-text' }, name, stage), pct), h('div', { class: 'progress sk-imp-bar' }, fill));
      const at = (f: number, text: string) => {
        fill.style.setProperty('width', `${Math.round(f * 100)}%`);
        pct.textContent = `${Math.round(f * 100)}%`;
        stage.textContent = text;
      };
      const added: Skill[] = [];
      const errors: string[] = [];
      for (let i = 0; i < paths.length; i++) {
        const file = paths[i].split(/[\\/]/).pop() ?? paths[i];
        name.textContent = paths.length > 1 ? `${file} (${i + 1} of ${paths.length})` : file;
        at((i + 0.3) / paths.length, 'Reading the file…');
        const [r] = await Promise.all([window.lmx.skillImport(paths[i]), pause(280)]);
        at((i + 0.8) / paths.length, 'Saving it to your skills…');
        await pause(220);
        if (r?.skill) added.push(r.skill);
        else errors.push(`${file}: ${r?.error ?? 'could not be imported.'}`);
      }
      busy = false;
      if (!added.length) {
        start();
        fail.textContent = errors.join(' ');
        fail.classList.remove('hidden');
        return;
      }
      name.textContent = added.length === 1 ? added[0].name : `${added.length} skills`;
      mark.replaceChildren(icon('check', 16));
      mark.classList.add('ok');
      at(1, 'Imported and turned on for this chat');
      await refresh();
      if (!deps.locked()) deps.pick([...new Set([...active(), ...added.map((s) => s.id)])].slice(0, MAX_ACTIVE));
      sync();
      await pause(750);
      done();
      if (errors.length) deps.toast(errors.join(' '));
    }

    start();
    const back = h('div', { class: 'modal-back' }, h('div', { class: 'modal sk-imp' },
      h('button', { class: 'modal-x', type: 'button', 'aria-label': 'Close', onclick: done }, icon('close', 15)),
      h('div', { class: 'sk-imp-head' }, h('h3', null, 'Import a skill')),
      body,
    ));
    document.addEventListener('keydown', key, true);
    document.body.append(back);
  }

  async function use(ids: string[], canRead: boolean): Promise<SkillUse> {
    const full = (await window.lmx.skillTexts(ids.slice(0, MAX_ACTIVE))) ?? [];
    let room = deps.context() * SHARE;
    const whole: string[] = [];
    const later: string[] = [];
    const left: string[] = [];
    const dirs: string[] = [];
    const names: { id: string; name: string }[] = [];
    for (const s of full) {
      const fits = s.tokens <= room;
      if (!fits && !canRead) {
        left.push(s.name);
        continue;
      }
      names.push({ id: s.id, name: s.name });
      if (fits) {
        room -= s.tokens;
        const more = s.extras && canRead ? `\n\nFiles that belong to this skill are in ${s.dir}` : '';
        whole.push(`<skill name="${s.name.replace(/"/g, "'")}">\n${s.text}${more}\n</skill>`);
      } else later.push(`- ${s.name}: ${s.description || 'no description'} Read it first: ${s.file}`);
      if (canRead && (!fits || s.extras)) dirs.push(s.dir);
    }
    const parts: string[] = [];
    if (whole.length) parts.push(`The user turned on the skills below for this chat. When a message is about what a skill covers, follow that skill. Otherwise ignore it. What the user says always comes first.\n\n${whole.join('\n\n')}`);
    if (later.length) parts.push(`These skills are also on, but long. Before you do something one of them covers, open its file with read and follow it:\n${later.join('\n')}`);
    return { note: parts.length ? parts.join('\n\n') : null, names, dirs, left };
  }

  void refresh();
  return { el: wrap, sync, use, close };
}
