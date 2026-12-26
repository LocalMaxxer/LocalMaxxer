import { HubRepo } from './api.js';
import { fmt, h, icon, PC } from './dom.js';
import { downloadPanel, refresh, variantsOf } from './downloads.js';

interface Row {
  repo: string;
  id: string;
  label: string;
  note: string;
  bytes: number;
  status: string;
  author: string;
}

const TIERS: { title: string; ram: number; vram: number }[] = [
  { title: 'Fits a 4 GB graphics card + 16 GB RAM', ram: 16, vram: 4 },
  { title: 'Fits an 8 GB graphics card + 16 GB RAM', ram: 16, vram: 8 },
  { title: 'Fits an 8 GB graphics card + 24 GB RAM', ram: 24, vram: 8 },
  { title: 'Needs 32 GB RAM', ram: 32, vram: 8 },
  { title: 'Needs 64 GB RAM', ram: 64, vram: 8 },
];

const budget = (ram: number, vram: number) => 0.7 * ram + vram - 1;
const PREFER = ['unsloth', 'ggml-org', 'google', 'openai', 'LiquidAI', 'Qwen', 'bartowski', 'lmstudio-community'];

function dialog(title: string, sub: string, list: HTMLElement, search?: HTMLElement): void {
  const back = h('div', { class: 'pal-back' }, h('div', { class: 'pal vr', role: 'dialog', 'aria-label': title },
    h('div', { class: 'vr-head' },
      h('div', null, h('div', { class: 'vr-title' }, title), h('div', { class: 'vr-sub' }, sub)),
      h('button', { class: 'modal-x', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('close', 15)),
    ),
    search,
    list,
  ));
  const close = () => {
    back.classList.add('leaving');
    window.setTimeout(() => back.remove(), 140);
    document.removeEventListener('keydown', esc, true);
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  back.addEventListener('mousedown', (e) => {
    if (e.target === back) close();
  });
  document.addEventListener('keydown', esc, true);
  document.body.append(back);
}

const DORY = 'Me-Daniel/NVIDIA-Nemotron-Labs-Dory2.0-4B-GGUF';
export const dorySetup = () => window.lmx.openLink('https://huggingface.co/nvidia/NVIDIA-Nemotron-Labs-Dory2.0-4B-GGUF#llamacpp');

export function openHub(): void {
  if (document.querySelector('.pal-back')) return;
  const input = h('input', { class: 'pal-input', placeholder: 'Model name, owner/repo or Hugging Face link', maxlength: 120, spellcheck: 'false' });
  const list = h('div', { class: 'vr-list' });
  const message = (text: string) => list.replaceChildren(h('div', { class: 'vr-empty' }, text));
  let seq = 0;
  const repoRow = (repo: string, note: string) => h('div', { class: 'vr-row' },
    h('div', { class: 'vr-main' }, h('div', { class: 'vr-label' }, repo), h('div', { class: 'vr-note' }, note)),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => void show(repo) }, 'Versions'),
  );
  const show = async (repo: string) => {
    const id = ++seq;
    message('Looking up versions…');
    const r = await window.lmx.hubRepo(repo);
    if (seq !== id) return;
    if (!r?.variants.length) return message(r?.error ?? 'No complete GGUF versions found.');
    list.replaceChildren(
      h('div', { class: 'vr-row' },
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { if (input.value.includes('/')) input.value = ''; void search(); input.focus(); } }, 'Back'),
        h('div', { class: 'vr-main' }, h('div', { class: 'vr-label' }, repo), h('div', { class: 'vr-note' }, [r.probe?.arch, 'llama.cpp'].filter(Boolean).join(' · '))),
        h('button', { class: 'link-btn', type: 'button', onclick: () => void window.lmx.openLink('https://huggingface.co/' + repo) }, 'Model card'),
      ),
      ...(r.probe?.arch === 'dory2' || repo === DORY ? [h('div', { class: 'vr-row' },
        h('div', { class: 'vr-main' }, h('div', { class: 'vr-label' }, 'Dory 2 · 2 loops · 512 thinking tokens'),
          h('div', { class: 'vr-note' }, 'Requires a llama-server build with Dory 2 support. Change loops in Settings after downloading.')),
        h('button', { class: 'link-btn', type: 'button', onclick: dorySetup }, 'Build instructions'),
      )] : []),
      ...r.variants.map((v) => {
        const slot = h('div', { class: 'vr-act' });
        const start = async () => {
          slot.replaceChildren(h('span', { class: 'spinner-sm' }));
          const res = await window.lmx.hubAdd(repo, v.id);
          if (!res.ok) return slot.replaceChildren(h('span', { class: 'vr-err' }, res.error ?? 'Could not start'));
          await refresh();
          slot.replaceChildren(downloadPanel(r.model, { variant: v.id }));
        };
        slot.append(v.status === 'missing' ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => void start() }, icon('download', 14), 'Download') : downloadPanel(r.model, { variant: v.id }));
        return h('div', { class: 'vr-row' }, h('div', { class: 'vr-main' },
          h('div', { class: 'vr-label' }, v.label, ' · ', v.bytes < 1e9 ? `${fmt(v.bytes / 1e6)} MB` : `${fmt(v.bytes / 1e9, 1)} GB`, v.parts > 1 ? ` · ${v.parts} parts` : ''),
          h('div', { class: 'vr-note' }, repo === DORY && v.label.includes('Q4_K_M') ? 'Recommended · ' + v.note : v.note),
        ), slot);
      }),
    );
  };
  const search = async () => {
    const id = ++seq;
    const q = input.value.trim().replace(/^https:\/\/huggingface\.co\//i, '').replace(/\/$/, '');
    if (!q) return list.replaceChildren(
      h('div', { class: 'vr-group-title' }, 'Try a repository'),
      repoRow(DORY, 'Dory 2 · Q4_K_M · 2 loops · 512 thinking tokens'),
      repoRow('AtomicChat/Muse-Glimmer-1.5-30B-Uncensored-GGUF', 'Muse Glimmer 1.5'),
      repoRow('AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', 'Qwen 4'),
    );
    if (/^[\w.-]+\/[\w.-]+$/.test(q)) return show(q);
    message('Searching Hugging Face…');
    const r = await window.lmx.hubSearch(q);
    if (id !== seq) return;
    if (!r?.hits?.length) return message(r?.error ?? 'No GGUF models found.');
    list.replaceChildren(...r.hits.map((hit) => repoRow(hit.repo, `${fmt(hit.downloads)} downloads · ${fmt(hit.likes)} likes`)));
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') void search(); });
  dialog('Hugging Face', 'Choose a GGUF chat model supported by your version of llama.cpp. Check the model card and file size before downloading.', list,
    h('div', { class: 'pal-head' }, icon('search', 17), input, h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => void search() }, 'Search')));
  input.focus();
  void search();
}

export function openVersions(model: { id: string; name: string }, pc: { ram: number; vram: number }): void {
  if (document.querySelector('.pal-back')) return;
  const list = h('div', { class: 'vr-list' }, h('div', { class: 'vr-loading' }, h('span', { class: 'spinner-sm' }), 'Looking up every version on Hugging Face…'));
  dialog(model.name, `All versions, grouped by the PCs they run on. This ${PC}: ${fmt(pc.vram, 0)} GB graphics + ${fmt(pc.ram, 0)} GB RAM.`, list);

  void (async () => {
    const r = await window.lmx.modelRepos(model.id);
    const repos = r?.repos ?? [];
    if (!repos.length) {
      list.replaceChildren(h('div', { class: 'vr-empty' }, r?.error ? `Could not reach Hugging Face: ${r.error}` : 'No downloadable versions found for this model yet.'));
      return;
    }
    const infos = (await Promise.all(repos.map((repo) => window.lmx.hubRepo(repo, model.id)))).filter((x): x is HubRepo => !!x);
    const byLabel = new Map<string, Row>();
    for (const info of infos) {
      const author = info.repo.split('/')[0];
      for (const v of info.variants) {
        const key = v.label;
        const cur = byLabel.get(key);
        const rank = (a: string) => (PREFER.indexOf(a) < 0 ? 99 : PREFER.indexOf(a));
        if (!cur || rank(author) < rank(cur.author)) byLabel.set(key, { repo: info.repo, id: v.id, label: v.label, note: v.note, bytes: v.bytes, status: v.status, author });
      }
    }
    const rows = [...byLabel.values()].sort((a, b) => a.bytes - b.bytes);
    if (!rows.length) {
      list.replaceChildren(h('div', { class: 'vr-empty' }, infos.find((i) => i.error)?.error ?? 'No GGUF versions found.'));
      return;
    }
    const mine = budget(pc.ram, pc.vram);
    const groups = TIERS.map((t, i) => ({ ...t, rows: rows.filter((x) => x.bytes / 1e9 <= budget(t.ram, t.vram) && (i === 0 || x.bytes / 1e9 > budget(TIERS[i - 1].ram, TIERS[i - 1].vram))) }));
    const tooBig = rows.filter((x) => x.bytes / 1e9 > budget(64, 8));
    const row = (x: Row) => {
      const known = variantsOf(model.id).some((v) => v.variant === x.id);
      const slot = h('div', { class: 'vr-act' });
      const fits = x.bytes / 1e9 <= mine;
      const start = async () => {
        slot.replaceChildren(h('span', { class: 'spinner-sm' }));
        const res = await window.lmx.hubAdd(x.repo, x.id, model.id);
        if (!res.ok) {
          slot.replaceChildren(h('span', { class: 'vr-err' }, res.error ?? 'Could not start'));
          return;
        }
        await refresh();
        slot.replaceChildren(downloadPanel(model.id, { variant: x.id, removable: true }));
      };
      slot.replaceChildren(known ? downloadPanel(model.id, { variant: x.id, removable: true }) : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => void start() }, icon('download', 14), 'Download'));
      return h('div', { class: 'vr-row' },
        h('div', { class: 'vr-main' },
          h('div', { class: 'vr-label' }, x.label, fits ? h('span', { class: 'vr-fit' }, `Fits this ${PC}`) : null),
          h('div', { class: 'vr-note' }, `${fmt(x.bytes / 1e9, 1)} GB · from ${x.author}`),
        ),
        slot,
      );
    };
    list.replaceChildren(
      ...groups.filter((g) => g.rows.length).map((g) => h('div', { class: 'vr-group' }, h('div', { class: 'vr-group-title' }, g.title), ...g.rows.map(row))),
      ...(tooBig.length ? [h('div', { class: 'vr-group' }, h('div', { class: 'vr-group-title' }, 'Needs more than 64 GB RAM'), ...tooBig.map(row))] : []),
      h('div', { class: 'vr-foot' }, 'Smaller versions use fewer bits per weight: they fit smaller PCs and run faster, with slightly lower quality. "Original weights" (F16/BF16) are the full-quality files for very large PCs. Every download is checked against Hugging Face before use.'),
    );
  })();
}
