import { McpServer, on } from './api.js';
import { PC, fmt, h, icon } from './dom.js';
import { modal } from './lock.js';

let servers: McpServer[] = [];
let box: HTMLElement | null = null;
let toolsOn = true;
const open = new Set<string>();
const EXAMPLE = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/folder"]
    }
  }
}`;

async function refresh() {
  servers = (await window.lmx.mcp({ action: 'list' }))?.servers ?? [];
  if (box?.isConnected) render();
}

on((m) => {
  if (m.type === 'mcp_state') void refresh();
});

function edit(name: string | null, text: string) {
  const input = h('textarea', { class: 'mcp-input', rows: 11, spellcheck: 'false', placeholder: EXAMPLE, 'aria-label': 'Server configuration' }) as HTMLTextAreaElement;
  input.value = text;
  const err = h('div', { class: 'mcp-err' });
  const save = h('button', { class: 'btn btn-sm btn-primary', type: 'button' }, name ? 'Save' : 'Add server') as HTMLButtonElement;
  const m = modal(h('div', { class: 'mcp-modal' },
    h('h3', null, name ? `Edit ${name}` : 'Add an MCP server'),
    h('p', null, 'Paste the JSON from the server’s instructions, the same one other AI apps use, or just its start command, like npx -y some-server.'),
    input,
    err,
    h('p', { class: 'mcp-warn' }, icon('alert', 14), `A server is a program that runs on this ${PC} with your rights. Only add ones you trust.`),
    h('div', { class: 'mcp-foot' }, save),
  ), () => {});
  save.addEventListener('click', async () => {
    save.disabled = true;
    const r = await window.lmx.mcp({ action: 'add', text: input.value });
    save.disabled = false;
    if (!r?.ok) {
      err.textContent = r?.error ?? 'The server could not be added.';
      return;
    }
    if (name && !r.names?.includes(name)) await window.lmx.mcp({ action: 'remove', name });
    m.close();
    void refresh();
  });
  input.focus();
}

function toggle(isOn: boolean, label: string, fn: (v: boolean) => void): HTMLElement {
  return h('button', { class: `switch ${isOn ? 'on' : ''}`, role: 'switch', 'aria-checked': String(isOn), 'aria-label': label, type: 'button', onclick: () => fn(!isOn) }, h('span', { class: 'knob' }));
}

function serverEl(s: McpServer): HTMLElement {
  const set = (patch: object) => void window.lmx.mcp({ action: 'set', name: s.name, ...patch });
  const used = s.tools.filter((t) => t.on);
  const state = { off: 'Off', starting: 'Starting…', error: 'Not running', ready: `${used.length} of ${s.tools.length} tools on · about ${fmt(used.reduce((n, t) => n + t.tokens, 0))} tokens` }[s.status];
  const btn = (ic: string, title: string, fn: () => void) => h('button', { class: 'icon-btn sm2', type: 'button', title, 'aria-label': `${title}: ${s.name}`, onclick: fn }, icon(ic, 15));
  const del = btn('trash', 'Remove', () => {
    if (del.classList.contains('armed')) return void window.lmx.mcp({ action: 'remove', name: s.name });
    del.classList.add('armed');
    del.title = 'Click again to remove';
    window.setTimeout(() => { del.classList.remove('armed'); del.title = 'Remove'; }, 3000);
  });
  const details = s.status === 'ready' ? h('details', { class: 'mcp-tools' },
    h('summary', null, icon('chevron', 13), 'Tools and permissions'),
    h('div', { class: 'mcp-tool' },
      h('div', { class: 'set-text' }, h('div', { class: 'set-title' }, 'Run without asking'), h('div', { class: 'set-sub' }, 'Off: the AI asks before every action of this server, even with “Bypass permissions”. Scheduled jobs can only use servers where this is on.')),
      toggle(s.trust, `Run ${s.name} without asking`, (trust) => set({ trust }))),
    ...s.tools.map((t) => h('div', { class: 'mcp-tool' },
      h('div', { class: 'set-text' }, h('div', { class: 'mcp-tool-name' }, t.name), t.description ? h('div', { class: 'set-sub' }, t.description) : null),
      toggle(t.on, t.name, (v) => set({ tool: t.name, on: v })))),
  ) as HTMLDetailsElement : null;
  if (details) {
    details.open = open.has(s.name);
    details.addEventListener('toggle', () => { if (details.open) open.add(s.name); else open.delete(s.name); });
  }
  return h('div', { class: 'mcp-server' },
    h('div', { class: 'mcp-head' },
      h('span', { class: `mcp-dot ${s.status}` }),
      h('div', { class: 'set-text' }, h('div', { class: 'set-title' }, s.name), h('div', { class: 'set-sub' }, state), h('div', { class: 'mcp-cmd', title: s.command }, s.command)),
      h('div', { class: 'row-acts' },
        s.enabled ? btn('refresh', 'Restart', () => void window.lmx.mcp({ action: 'restart', name: s.name })) : null,
        btn('edit', 'Edit', async () => { const c = (await window.lmx.mcp({ action: 'config', name: s.name }))?.config; if (c) edit(s.name, c); }),
        del,
        toggle(s.enabled, `Use ${s.name}`, (enabled) => set({ enabled })))),
    s.error ? h('pre', { class: 'mcp-err' }, s.error) : null,
    details,
  );
}

function render() {
  box!.replaceChildren(...[
    h('div', { class: 'set-row' },
      h('div', { class: 'set-text' }, h('div', { class: 'set-title' }, 'MCP servers'), h('div', { class: 'set-sub' }, 'Give the AI more tools by connecting it to other apps and services. Every tool that is on makes the first reply a little slower.')),
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => edit(null, '') }, icon('plus', 14), 'Add server')),
    servers.length && !toolsOn ? h('div', { class: 'set-note' }, icon('info', 14), 'Tools are off, so new chats do not use these servers. Turn on “Let the AI use tools” above.') : null,
    ...servers.map(serverEl),
  ].filter((x) => x !== null));
}

export function mcpSettings(tools: boolean): HTMLElement {
  toolsOn = tools;
  box = h('div', { class: 'card set-card mcp-card' });
  render();
  void refresh();
  return box;
}
