import { fmt, h, icon, PC } from './dom.js';
import { select, type Choice } from './select.js';
import { faceOf } from './explore.js';
import { ctxWord, faceName, sizeWord } from './facts.js';
import type { CatalogVariant, DeviceDownloadState, DeviceRecord, DevicesSnapshot, DeviceView, ModelRec, RemoteModelInfo } from './api.js';

export interface DevicesUiDeps {
  localSummary: () => { gpu: string; vram: string; ram: string; model: string; loaded: boolean };
  catalogModels: () => ModelRec[];
  toast: (msg: string) => void;
  onChange: () => void;
}

const STATUS_LABEL: Record<string, string> = {
  offline: 'Offline',
  idle: 'Off',
  downloading: 'Downloading…',
  loading: 'Loading…',
  loaded: 'Loaded',
  busy: 'Working…',
  error: 'Error',
};

function setRow(title: string, sub: string | null, control: HTMLElement | null): HTMLElement {
  return h('div', { class: 'set-row' },
    h('div', { class: 'set-text' },
      h('div', { class: 'set-title' }, title),
      sub ? h('div', { class: 'set-sub' }, sub) : null,
    ),
    control,
  );
}

function pcItem(ic: string, title: string, sub: string): HTMLElement {
  return h('div', { class: 'pc-item', title: `${title} · ${sub}` },
    h('span', { class: 'pc-icon' }, icon(ic, 16)),
    h('span', { class: 'pc-name' }, title),
    h('span', { class: 'pc-sub' }, sub),
  );
}

function memBar(label: string, usedGb: number | undefined, totalGb: number | undefined, note: string): HTMLElement {
  const pct = usedGb !== undefined && totalGb ? Math.min(100, (100 * usedGb) / totalGb) : 0;
  return h('div', { class: 'mem-row' },
    h('div', { class: 'mem-top' },
      h('span', { class: 'mem-label' }, label),
      h('span', { class: 'mem-val' }, usedGb !== undefined ? `${fmt(usedGb, 1)} GB` : '—'),
      totalGb ? h('span', { class: 'mem-of' }, `of ${fmt(totalGb, 1)} GB`) : null,
    ),
    h('div', { class: 'mem-bar' }, h('div', { class: 'mem-fill', style: { width: `${pct.toFixed(1)}%` } })),
    h('div', { class: 'mem-note' }, note),
  );
}

function formatRemoteModel(raw: string): { label: string; quant?: string; maker: string } {
  const clean = raw.replace(/\.gguf$/i, '').replace(/-0000\d-of-0000\d$/i, '');
  const qMatch = clean.match(/[-_]((?:UD-)?(?:IQ|Q)\d(?:_[A-Za-z0-9]+)*|MXFP\d|FP16|BF16|F16|q4|q5|q8)$/i);
  const quant = qMatch ? qMatch[1].toUpperCase() : undefined;
  const stem = quant ? clean.slice(0, -qMatch![0].length) : clean;
  const label = stem
    .replace(/[_-]+/g, ' ')
    .replace(/\b(qwen)(\d)/gi, '$1 $2')
    .replace(/\b(deepseek)\s*v?(\d)/gi, 'DeepSeek V$2')
    .replace(/\b(mimo)\b/gi, 'MiMo')
    .replace(/\b(gemma)(\d)/gi, 'Gemma $2')
    .replace(/\b(llama)(\d)/gi, 'Llama $2')
    .replace(/\s+/g, ' ')
    .trim() || raw;
  return { label, quant, maker: faceName(raw.toLowerCase()) };
}

function fmtSpeed(bps: number): string {
  if (!bps || bps < 1024) return '';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(1)} GB/s`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} MB/s`;
  return `${Math.round(bps / 1e3)} KB/s`;
}

function downloadBlock(dl: DeviceDownloadState, onCancel: () => void): HTMLElement {
  const el = h('div', { class: 'mem-row dev-dl-box' },
    h('div', { class: 'mem-top' },
      h('span', { class: 'mem-label' }),
      h('span', { class: 'mem-val' }),
      h('span', { class: 'mem-of' }),
      h('button', { class: 'btn btn-sm btn-ghost dev-dl-cancel', type: 'button', onclick: onCancel }, 'Cancel'),
    ),
    h('div', { class: 'mem-bar' }, h('div', { class: 'mem-fill' })),
    h('div', { class: 'mem-note' }),
  );
  patchDownloadBlock(el, dl);
  return el;
}

function patchDownloadBlock(el: HTMLElement, dl: DeviceDownloadState): void {
  const pct = dl.totalBytes > 0 ? Math.min(100, (100 * dl.doneBytes) / dl.totalBytes) : 0;
  const verb = dl.method === 'lan'
    ? 'Copying over LAN'
    : dl.method === 'relay'
      ? `Downloading via this ${PC}`
      : 'Downloading';
  const speed = fmtSpeed(dl.speedBps);
  const sub = dl.fileCount > 1
    ? `Part ${dl.fileIndex} of ${dl.fileCount} · ${dl.fileName}`
    : dl.fileName;
  const label = el.querySelector<HTMLElement>('.mem-label');
  const val = el.querySelector<HTMLElement>('.mem-val');
  const ofEl = el.querySelector<HTMLElement>('.mem-of');
  const fill = el.querySelector<HTMLElement>('.mem-fill');
  const note = el.querySelector<HTMLElement>('.mem-note');
  if (label) label.textContent = `${verb} · ${dl.label}`;
  if (val) val.textContent = `${Math.round(pct)}%`;
  if (ofEl) ofEl.textContent = `${sizeWord(dl.doneBytes)} of ${sizeWord(dl.totalBytes)}${speed ? ` · ${speed}` : ''}`;
  if (fill) fill.style.width = `${pct.toFixed(1)}%`;
  if (note) note.textContent = sub;
}

function syncChildren(parent: HTMLElement, desired: HTMLElement[]): void {
  const want = new Set(desired);
  for (const child of Array.from(parent.children)) {
    if (!want.has(child as HTMLElement)) child.remove();
  }
  for (let i = 0; i < desired.length; i += 1) {
    const node = desired[i];
    const cur = parent.children[i] as HTMLElement | undefined;
    if (cur !== node) parent.insertBefore(node, cur ?? null);
  }
}

export function createDevicesSection(deps: DevicesUiDeps) {
  let snap: DevicesSnapshot = { enabled: false, devices: [], tasks: [], catalog: [], hasDistragent: false };
  const busyIds = new Set<string>();
  const activeDownloads = new Map<string, string>();
  let editing: (Partial<DeviceRecord> & { isNew?: boolean }) | null = null;
  let formType: 'ssh' | 'http' = 'ssh';
  let formEl: HTMLElement | null = null;
  let mainEl: HTMLElement | null = null;
  let mainSig = '';
  let emptyEl: HTMLElement | null = null;
  const cardCache = new Map<string, { el: HTMLElement; sig: string; dlEl: HTMLElement | null }>();
  const root = h('div', { class: 'dev-wrap' });

  const rebuildForm = () => {
    formEl = editing ? renderForm() : null;
  };

  const loadInitial = async () => {
    const s = await window.lmx.devicesState();
    if (s) {
      snap = s;
      render();
      deps.onChange();
    }
  };
  void loadInitial();

  function openForm(dev?: DeviceView) {
    if (dev) {
      formType = dev.type;
      editing = {
        ...dev,
        ssh: dev.ssh ? { ...dev.ssh } : undefined,
        http: dev.http ? { ...dev.http } : undefined,
        isNew: false,
      };
    } else {
      formType = 'ssh';
      editing = {
        isNew: true,
        type: 'ssh',
        name: '',
        hostLabel: '',
        role: 'Code Reviewer & Worker',
        capabilities: ['review', 'bugfix'],
        gpu: '',
        vramGb: 8,
        ramGb: 16,
        selectedModel: '',
        ctxSize: 32768,
        turbo: true,
        ssh: {
          user: '',
          host: '',
          backend: 'llama',
          interfaceAlias: '',
          hostKeyAlias: '',
          mac: '',
          identityFile: '',
          knownHostsFile: '',
          remotePort: 8080,
          localPort: 18081 + snap.devices.length,
          remoteModelDir: '$HOME/.local/share/ai-workbench/models',
          remoteLlamaBin: 'llama-server',
          remoteLmxBin: '$HOME/.local/share/ai-workbench/lmx/lmx-engine',
          remoteLdPath: '',
        },
        http: {
          baseUrl: 'http://192.168.1.50:8080/v1',
          apiKey: '',
        },
      };
    }
    rebuildForm();
    render();
  }

  function renderForm(): HTMLElement | null {
    if (!editing) return null;
    const d = editing;
    const ssh = (d.ssh ??= {
      user: '',
      host: '',
      backend: 'llama',
      interfaceAlias: '',
      hostKeyAlias: '',
      mac: '',
      identityFile: '',
      knownHostsFile: '',
      remotePort: 8080,
      localPort: 18081 + snap.devices.length,
      remoteModelDir: '$HOME/.local/share/ai-workbench/models',
      remoteLlamaBin: 'llama-server',
      remoteLmxBin: '$HOME/.local/share/ai-workbench/lmx/lmx-engine',
      remoteLdPath: '',
    });
    const httpCfg = (d.http ??= { baseUrl: 'http://192.168.1.50:8080/v1', apiKey: '' });

    const inp = (val: string, ph: string, onSet: (v: string) => void, type = 'text') =>
      h('input', {
        class: 'dev-in',
        type,
        value: val,
        placeholder: ph,
        oninput: (e: Event) => onSet((e.target as HTMLInputElement).value),
      }) as HTMLInputElement;

    const save = async () => {
      const payload: Partial<DeviceRecord> & { name: string; type: 'ssh' | 'http' } = {
        id: d.isNew ? undefined : d.id,
        name: String(d.name ?? '').trim(),
        hostLabel: String(d.hostLabel ?? '').trim(),
        type: formType,
        role: String(d.role ?? '').trim() || 'Worker Agent',
        capabilities: Array.isArray(d.capabilities) ? d.capabilities : [],
        gpu: String(d.gpu ?? '').trim(),
        vramGb: Number(d.vramGb) || 0,
        ramGb: Number(d.ramGb) || 0,
        selectedModel: String(d.selectedModel ?? '').trim(),
        ctxSize: Number(d.ctxSize) || 32768,
        turbo: d.turbo !== false,
        ...(formType === 'ssh' ? { ssh } : { http: httpCfg }),
      };
      const res = await window.lmx.devicesSave(payload);
      if (!res) return;
      if (!res.ok) {
        deps.toast(res.error ?? 'Could not save device.');
        return;
      }
      snap = res.snapshot;
      editing = null;
      rebuildForm();
      deps.toast(`Saved ${res.device?.name ?? 'device'}. Scanning…`);
      render();
      deps.onChange();
      if (res.device) {
        const probed = await window.lmx.devicesProbe(res.device.id);
        if (probed) {
          snap = probed.snapshot;
          render();
          deps.onChange();
        }
      }
    };

    return h('div', { class: 'card set-card' },
      setRow(
        d.isNew ? 'Add a remote device' : `Edit ${d.name || d.id}`,
        'Connect another GPU computer over SSH or an OpenAI-compatible LAN server.',
        select(
          [
            { value: 'ssh', label: 'SSH Machine', sub: 'Manages llama-server over SSH + local tunnel' },
            { value: 'http', label: 'HTTP Endpoint', sub: 'Any OpenAI-compatible server on your network' },
          ],
          formType,
          (v) => { formType = v as 'ssh' | 'http'; d.type = formType; rebuildForm(); render(); },
          { cls: 'sel-plain', width: 280 },
        ),
      ),
      setRow('Device name', 'Shown in Settings and when LocalMaxxer delegates tasks.', inp(d.name ?? '', 'e.g. Dell Reviewer', (v) => { d.name = v; })),
      setRow('Machine label', 'Optional hardware name (e.g. OptiPlex 790, Razer Blade 15).', inp(d.hostLabel ?? '', 'OptiPlex 790', (v) => { d.hostLabel = v; })),
      setRow('Agent role', 'Tells LocalMaxxer what kind of subtasks to send here.', inp(d.role ?? '', 'Code review, bugfix, research', (v) => { d.role = v; })),
      setRow('Capabilities', 'Comma-separated tags (e.g. review, bugfix, vision, research).', inp((d.capabilities ?? []).join(', '), 'review, bugfix', (v) => {
        d.capabilities = v.split(',').map((x) => x.trim()).filter(Boolean);
      })),
      ...(formType === 'ssh'
        ? [
            setRow('SSH user', 'Linux username on the remote machine.', inp(ssh.user, 'ainode1', (v) => { ssh.user = v; })),
            setRow('Host or IP', 'IPv4, hostname, or Ethernet IPv6 link-local address.', inp(ssh.host, '192.168.1.50 or fe80::…', (v) => { ssh.host = v; })),
            setRow('Network interface', 'Windows adapter name for IPv6 link-local (optional, e.g. Ethernet).', inp(ssh.interfaceAlias ?? '', 'Ethernet', (v) => { ssh.interfaceAlias = v; })),
            setRow('MAC address', 'Optional. Automatically finds the machine if hotspot DHCP changes its IP.', inp(ssh.mac ?? '', '38-00-25-AA-44-B6', (v) => { ssh.mac = v; })),
            setRow('SSH HostKeyAlias', 'Optional known_hosts alias.', inp(ssh.hostKeyAlias ?? '', 'workbench-dell', (v) => { ssh.hostKeyAlias = v; })),
            setRow('SSH private key', 'Optional path to key file (leave blank for default ~/.ssh).', inp(ssh.identityFile ?? '', 'Default SSH key', (v) => { ssh.identityFile = v; })),
            setRow('SSH known_hosts', 'Optional path to known_hosts file.', inp(ssh.knownHostsFile ?? '', 'Default known_hosts', (v) => { ssh.knownHostsFile = v; })),
            setRow('Remote models folder', 'Directory containing .gguf models on the remote machine.', inp(ssh.remoteModelDir, '$HOME/.local/share/ai-workbench/models', (v) => { ssh.remoteModelDir = v; })),
            setRow(
              'Inference engine',
              'Use LocalMaxxer Engine for NVMe/RAM MoE streaming and Turbo (DFlash2), or llama-server for standard GGUFs.',
              select(
                [
                  { value: 'llama', label: 'llama-server', sub: 'Standard llama.cpp server over SSH tunnel' },
                  { value: 'lmx', label: 'LocalMaxxer Engine', sub: 'lmx-engine · NVMe MoE streaming + Turbo (DFlash2)' },
                ],
                ssh.backend === 'lmx' ? 'lmx' : 'llama',
                (v) => { ssh.backend = v === 'lmx' ? 'lmx' : 'llama'; rebuildForm(); render(); },
                { cls: 'sel-plain', width: 280 },
              ),
            ),
            ...(ssh.backend === 'lmx'
              ? [
                  setRow('Remote lmx-engine path', 'Path to the Linux lmx-engine binary on the remote machine.', inp(ssh.remoteLmxBin ?? '$HOME/.local/share/ai-workbench/lmx/lmx-engine', '$HOME/.local/share/ai-workbench/lmx/lmx-engine', (v) => { ssh.remoteLmxBin = v; })),
                ]
              : [
                  setRow('Remote llama-server path', 'Binary name or directory containing llama-server.', inp(ssh.remoteLlamaBin, 'llama-server', (v) => { ssh.remoteLlamaBin = v; })),
                  setRow('Remote LD_LIBRARY_PATH', 'Optional CUDA library path on the remote machine.', inp(ssh.remoteLdPath ?? '', 'Optional', (v) => { ssh.remoteLdPath = v; })),
                  setRow('Ports (remote / tunnel)', 'Remote server port and local forwarded port.', h('div', { class: 'dev-ports' },
                    inp(String(ssh.remotePort), '8080', (v) => { ssh.remotePort = Number(v) || 8080; }, 'number'),
                    inp(String(ssh.localPort), '18081', (v) => { ssh.localPort = Number(v) || 18081; }, 'number'),
                  )),
                ]),
          ]
        : [
            setRow('Base URL', 'OpenAI-compatible endpoint URL (e.g. http://192.168.1.50:8080/v1).', inp(httpCfg.baseUrl, 'http://192.168.1.50:8080/v1', (v) => { httpCfg.baseUrl = v; })),
            setRow('API key', 'Optional Bearer token for authenticated endpoints.', inp(httpCfg.apiKey ?? '', 'Leave blank for local LAN', (v) => { httpCfg.apiKey = v; }, 'password')),
          ]),
      setRow('', null, h('div', { class: 'row-acts' },
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { editing = null; rebuildForm(); render(); } }, 'Cancel'),
        h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => void save() }, icon('check', 14), 'Save device'),
      )),
    );
  }

  function modelChoicesFor(d: DeviceView): Choice[] {
    const out: Choice[] = [];
    const seen = new Set<string>();
    const installedLower = new Set<string>();
    const isLmx = d.type === 'ssh' && d.ssh?.backend === 'lmx';
    const turboCatalogModels = new Set(snap.catalog.filter((c) => c.turbo).map((c) => c.model));
    const addRemote = (m: RemoteModelInfo) => {
      if (seen.has(m.id)) return;
      seen.add(m.id);
      installedLower.add(m.id.toLowerCase());
      const parsed = formatRemoteModel(m.id);
      const matchedCat = snap.catalog.find((c) => c.primaryFile.toLowerCase() === m.id.toLowerCase());
      const hasTurbo = isLmx ? Boolean(matchedCat && turboCatalogModels.has(matchedCat.model)) : Boolean(m.turbo);
      const label = matchedCat ? `${matchedCat.name} · ${matchedCat.label}` : (parsed.quant ? `${parsed.label} · ${parsed.quant}` : parsed.label);
      const subParts = [m.sizeGb ? `${m.sizeGb} GB` : '', 'Installed on this device'].filter(Boolean);
      out.push({
        value: m.id,
        label,
        tag: hasTurbo ? 'Turbo' : undefined,
        sub: subParts.join(' · '),
        pic: () => faceOf(matchedCat ? faceName(matchedCat.model) : parsed.maker, 22),
        sees: matchedCat ? Boolean(matchedCat.vision) : m.vision,
      });
    };

    for (const m of d.availableModels) addRemote(m);

    // Downloadable LocalMaxxer catalog variants for SSH devices (click to download automatically)
    if (d.type === 'ssh' && snap.catalog?.length) {
      const vramTotal = d.hardware.vramTotalGb ?? (d.vramGb || 0);
      const ramTotal = d.hardware.ramTotalGb ?? (d.ramGb || 0);
      const sorted = snap.catalog.slice().sort((a, b) => a.totalBytes - b.totalBytes);
      const addCatalog = (c: CatalogVariant) => {
        if (installedLower.has(c.primaryFile.toLowerCase())) return;
        const val = `dl:${c.key}`;
        if (seen.has(val)) return;
        seen.add(val);
        const gb = c.totalBytes / 1e9;
        let fit = '';
        if (vramTotal > 0 && gb <= vramTotal - 0.5) fit = 'Fits in VRAM';
        else if (vramTotal > 0 && ramTotal > 0 && gb <= vramTotal + ramTotal - 1.5) fit = 'VRAM + RAM';
        else if (isLmx && ramTotal >= 14 && gb <= 45) fit = 'Streams via NVMe';
        else if (vramTotal > 0 && ramTotal > 0) fit = 'Larger than RAM';
        const subParts = [
          sizeWord(c.totalBytes),
          c.onMainPc ? 'Copy over LAN' : `Download to ${d.name}`,
          fit,
        ].filter(Boolean);
        out.push({
          value: val,
          label: `${c.name} · ${c.label}`,
          tag: isLmx && c.turbo ? 'Turbo' : undefined,
          sub: subParts.join(' · '),
          pic: () => faceOf(faceName(c.model), 22),
          sees: !!c.vision,
        });
      };
      for (const c of sorted) addCatalog(c);
    }

    if (d.selectedModel && !seen.has(d.selectedModel)) {
      const parsed = formatRemoteModel(d.selectedModel);
      out.unshift({
        value: d.selectedModel,
        label: parsed.quant ? `${parsed.label} · ${parsed.quant}` : parsed.label,
        sub: d.availableModels.length ? 'Selected model' : 'Click Scan to verify installed models',
        pic: () => faceOf(parsed.maker, 22),
      });
    }
    if (!out.length) {
      out.push({ value: '', label: 'No models scanned yet', sub: 'Click Scan to detect models on this device', disabled: true });
    }
    return out;
  }

  function renderDeviceCard(d: DeviceView): HTMLElement {
    const downloading = d.status === 'downloading' || Boolean(d.download);
    const busy = busyIds.has(d.id) || d.status === 'loading' || downloading;
    const loaded = d.status === 'loaded' || d.status === 'busy';
    const on = d.resumeOnStart ?? loaded;
    const gpuName = d.hardware.gpu || d.gpu || 'Not scanned yet';
    const vramTotal = d.hardware.vramTotalGb ?? (d.vramGb || undefined);
    const ramTotal = d.hardware.ramTotalGb ?? (d.ramGb || undefined);
    const isLmx = d.type === 'ssh' && d.ssh?.backend === 'lmx';
    const addr = d.type === 'ssh'
      ? `${d.ssh?.user ?? ''}@${d.ssh?.host ?? ''}${d.ssh?.interfaceAlias ? `%${d.ssh.interfaceAlias}` : ''}${isLmx ? ' · lmx-engine' : ` · :${d.ssh?.localPort ?? ''}`}`
      : (d.http?.baseUrl ?? '');

    const onProbe = async () => {
      busyIds.add(d.id);
      render();
      const res = await window.lmx.devicesProbe(d.id);
      busyIds.delete(d.id);
      if (res) {
        snap = res.snapshot;
        const fresh = snap.devices.find((x) => x.id === d.id);
        if (!res.ok && res.error) deps.toast(`${d.name}: ${res.error}`);
        else deps.toast(`${d.name}: ${fresh?.availableModels.length ?? 0} model${fresh?.availableModels.length === 1 ? '' : 's'} found.`);
      }
      render();
      deps.onChange();
    };

    const onDownloadModel = async (catalogKey: string) => {
      const entry = snap.catalog.find((c) => c.key === catalogKey);
      const label = entry ? `${entry.name} (${entry.label})` : catalogKey;
      const res = await window.lmx.devicesDownload(d.id, catalogKey);
      if (!res) return;
      snap = res.snapshot;
      if (!res.ok) {
        deps.toast(res.error ?? `Could not start download on ${d.name}.`);
      } else {
        activeDownloads.set(d.id, label);
        deps.toast(entry?.onMainPc ? `Copying ${label} over LAN to ${d.name}…` : `Downloading ${label} to ${d.name}…`);
      }
      render();
      deps.onChange();
    };

    const onCancelDownload = async () => {
      activeDownloads.delete(d.id);
      const next = await window.lmx.devicesCancelDownload(d.id);
      if (next) {
        snap = next;
        deps.toast(`Cancelled download on ${d.name}.`);
        render();
        deps.onChange();
      }
    };

    const onLoadToggle = async (turnOn = !on) => {
      busyIds.add(d.id);
      render();
      const res = turnOn
        ? await window.lmx.devicesLoad(d.id, d.selectedModel)
        : await window.lmx.devicesUnload(d.id);
      busyIds.delete(d.id);
      if (res) {
        snap = res.snapshot;
        if (!res.ok && res.error) deps.toast(`${d.name}: ${res.error}`);
        else deps.toast(turnOn ? `${d.name} is loaded and ready for parallel tasks.` : `Unloaded ${d.name}.`);
      }
      render();
      deps.onChange();
    };

    const savePatch = async (patch: Partial<DeviceRecord>) => {
      const res = await window.lmx.devicesSave({ ...d, ...patch });
      if (res?.ok) {
        snap = res.snapshot;
        render();
        deps.onChange();
      }
    };

    const onRemove = async () => {
      const res = await window.lmx.devicesRemove(d.id);
      if (res) {
        snap = res;
        deps.toast(`Removed ${d.name}.`);
        render();
        deps.onChange();
      }
    };

    const loadSw = h('button', {
      class: `switch ${on ? 'on' : ''}`,
      role: 'switch',
      'aria-checked': String(on),
      type: 'button',
      disabled: busy,
      title: on ? 'Unload model and free remote GPU memory' : 'Load the selected model on this machine',
      onclick: () => void onLoadToggle(),
    }, h('span', { class: 'knob' }));

    const turboOn = d.turbo !== false;
    const turboSw = h('button', {
      class: `switch ${turboOn ? 'on' : ''}`,
      role: 'switch',
      'aria-checked': String(turboOn),
      type: 'button',
      disabled: busy || loaded,
      title: loaded ? 'Unload to change Turbo setting' : 'Use speculative drafting / Turbo when a drafter is available on this device',
      onclick: () => void savePatch({ turbo: !turboOn }),
    }, h('span', { class: 'knob' }));

    const modelChoices = modelChoicesFor(d);
    const loadedNice = d.loadedModel ? formatRemoteModel(d.loadedModel).label : null;
    const headerSub = [
      d.hostLabel || '',
      STATUS_LABEL[d.status] ?? d.status,
      loadedNice ? `Running ${loadedNice}` : addr,
      loaded && d.lastTokS ? `${fmt(d.lastTokS, 1)} tok/s` : '',
    ].filter(Boolean).join(' · ');

    const headerActs = h('div', { class: 'row-acts' },
      on && !loaded && !busy ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => void onLoadToggle(true) }, 'Retry load') : null,
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', disabled: busy, title: 'Scan GPU, RAM, and installed models', onclick: () => void onProbe() }, busy ? h('span', { class: 'spinner-xs' }) : icon('refresh', 14), 'Scan'),
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', disabled: busy || loaded, onclick: () => openForm(d) }, 'Edit'),
      h('button', { class: 'icon-btn sm2', type: 'button', disabled: busy, title: 'Remove device', 'aria-label': `Remove ${d.name}`, onclick: () => void onRemove() }, icon('trash', 15)),
      loadSw,
    );

    const hasMemBars = d.hardware.vramTotalGb !== undefined || d.hardware.ramTotalGb !== undefined;
    const hwBlock = hasMemBars
      ? h('div', { class: 'mem-grid' },
          memBar('Graphics memory', d.hardware.vramUsedGb, d.hardware.vramTotalGb, gpuName),
          memBar('RAM', d.hardware.ramUsedGb, d.hardware.ramTotalGb, d.role || 'Remote worker'),
        )
      : h('div', { class: 'pc-strip flat' },
          pcItem('gpu', gpuName, vramTotal ? `${vramTotal} GB` : 'Not scanned'),
          pcItem('ram', ramTotal ? `${ramTotal} GB RAM` : 'RAM —', d.type.toUpperCase()),
          pcItem('agent', d.role || 'Worker', d.capabilities.slice(0, 2).join(', ') || 'Parallel agent'),
        );

    return h('div', { class: 'card set-card' },
      h('div', { class: 'set-row' },
        h('div', { class: 'set-text' },
          h('div', { class: 'set-title dev-title-line' },
            h('span', { class: `chip-dot ${loaded ? 'on' : busy ? 'loading' : 'off'}` }),
            d.name,
            d.status === 'busy' ? h('span', { class: 'badge accent' }, 'Working') : null,
          ),
          h('div', { class: 'set-sub' }, headerSub),
        ),
        headerActs,
      ),
      hwBlock,
      d.download ? downloadBlock(d.download, () => void onCancelDownload()) : null,
      setRow(
        'Model',
        d.download
          ? `Downloading ${d.download.label}…`
          : d.type === 'ssh'
            ? (d.availableModels.length
              ? `${d.availableModels.length} installed · select any other model to download automatically.`
              : `Select any model to download to ${d.name}, or click Scan.`)
            : (d.availableModels.length
              ? `${d.availableModels.length} ${d.availableModels.length === 1 ? 'model' : 'models'} available on this endpoint.`
              : 'Click Scan to list models on this endpoint.'),
        select(
          modelChoices,
          d.download ? `dl:${d.download.key}` : d.selectedModel,
          (v) => {
            if (v.startsWith('dl:')) void onDownloadModel(v.slice(3));
            else void savePatch({ selectedModel: v });
          },
          { cls: 'sel-plain', width: 320, disabled: busy || loaded },
        ),
      ),
      d.type === 'ssh'
        ? setRow(
            'Engine',
            isLmx
              ? 'LocalMaxxer Engine · streams cold MoE experts from NVMe/RAM and supports Turbo (DFlash2).'
              : 'llama-server · best for models that fit 100% inside remote VRAM.',
            select(
              [
                { value: 'llama', label: 'llama-server', sub: 'Standard llama.cpp server' },
                { value: 'lmx', label: 'LocalMaxxer Engine', sub: 'NVMe MoE streaming + Turbo (DFlash2)' },
              ],
              isLmx ? 'lmx' : 'llama',
              (v) => void savePatch({ ssh: { ...d.ssh!, backend: v === 'lmx' ? 'lmx' : 'llama' } }),
              { cls: 'sel-plain', width: 220, disabled: busy || loaded },
            ),
          )
        : null,
      d.type === 'ssh'
        ? setRow(
            'Context length',
            'How much conversation context this device keeps in VRAM.',
            select(
              [16384, 32768, 65536].map((n) => ({ value: String(n), label: `${ctxWord(n)} context` })),
              String(d.ctxSize || 32768),
              (v) => void savePatch({ ctxSize: Number(v) || 32768 }),
              { cls: 'sel-plain', width: 170, disabled: busy || loaded },
            ),
          )
        : null,
      setRow(
        'Turbo',
        isLmx
          ? 'Uses LocalMaxxer Turbo (DFlash2) automatically when a drafter is downloaded for the model.'
          : d.hardware.draftPath
            ? 'Speculative drafter detected on this machine.'
            : 'Automatically enables speculative drafting when a drafter is present on this device.',
        turboSw,
      ),
      d.error
        ? h('div', { class: 'set-note dev-err-note' }, icon('alert', 14), d.error)
        : null,
    );
  }

  function deviceCardSig(d: DeviceView, catSig: string): string {
    return JSON.stringify({
      id: d.id,
      name: d.name,
      hostLabel: d.hostLabel,
      type: d.type,
      role: d.role,
      capabilities: d.capabilities,
      gpu: d.gpu,
      vramGb: d.vramGb,
      ramGb: d.ramGb,
      selectedModel: d.selectedModel,
      ctxSize: d.ctxSize,
      turbo: d.turbo,
      ssh: d.ssh,
      http: d.http,
      status: d.status,
      loadedModel: d.loadedModel,
      availableModels: d.availableModels,
      hardware: d.hardware,
      lastTokS: d.lastTokS ?? null,
      error: d.error,
      busy: busyIds.has(d.id),
      hasDl: Boolean(d.download),
      dlKey: d.download?.key ?? null,
      catSig: d.type === 'ssh' ? catSig : '',
    });
  }

  function renderMainCard(local: ReturnType<DevicesUiDeps['localSummary']>, readyCount: number): HTMLElement {
    return h('div', { class: 'card set-card' },
      setRow(
        'Multi-device agents',
        snap.enabled
          ? `On. Each computer runs its own model manually and works in parallel with this ${PC} (no GPU pooling).`
          : `Connect other GPU computers over SSH or LAN so LocalMaxxer can delegate tasks to run side-by-side.`,
        h('button', {
          class: `switch ${snap.enabled ? 'on' : ''}`,
          role: 'switch',
          'aria-checked': String(snap.enabled),
          type: 'button',
          onclick: async () => {
            const next = await window.lmx.devicesEnabled(!snap.enabled);
            if (next) {
              snap = next;
              render();
              deps.onChange();
            }
          },
        }, h('span', { class: 'knob' })),
      ),
      ...(snap.enabled
        ? [
            setRow(
              `This ${PC} · Primary orchestrator`,
              `${local.model} · ${local.gpu} · ${local.vram} · ${local.ram}`,
              h('span', { class: `badge ${local.loaded ? 'accent' : ''}` }, local.loaded ? 'Loaded' : 'Ready'),
            ),
            setRow(
              `${snap.devices.length} remote ${snap.devices.length === 1 ? 'device' : 'devices'}`,
              `${readyCount} loaded and ready for parallel delegation.`,
              h('div', { class: 'row-acts' },
                snap.hasDistragent
                  ? h('button', {
                      class: 'btn btn-sm btn-ghost',
                      type: 'button',
                      onclick: async () => {
                        const res = await window.lmx.devicesImportDistragent();
                        if (!res) return;
                        snap = res.snapshot;
                        deps.toast(res.ok ? (res.imported ? `Synced ${res.imported} remote device${res.imported === 1 ? '' : 's'} from Distragent and started scanning.` : 'Distragent devices are already up to date.') : (res.error ?? 'Import failed.'));
                        render();
                        deps.onChange();
                      },
                    }, icon('download', 14), 'Import from Distragent')
                  : null,
                snap.devices.length > 0
                  ? h('button', {
                      class: 'btn btn-sm btn-ghost',
                      type: 'button',
                      onclick: async () => {
                        for (const d of snap.devices) busyIds.add(d.id);
                        render();
                        await Promise.all(snap.devices.map((d) => window.lmx.devicesProbe(d.id)));
                        const latest = await window.lmx.devicesState();
                        busyIds.clear();
                        if (latest) snap = latest;
                        deps.toast('Scanned all remote devices.');
                        render();
                        deps.onChange();
                      },
                    }, icon('refresh', 14), 'Scan all')
                  : null,
                h('button', {
                  class: 'btn btn-sm btn-primary',
                  type: 'button',
                  onclick: () => openForm(),
                }, icon('plus', 14), 'Add device'),
              ),
            ),
          ]
        : []),
    );
  }

  function render() {
    const local = deps.localSummary();
    const readyCount = snap.devices.filter((d) => d.status === 'loaded' || d.status === 'busy').length;
    const nextMainSig = JSON.stringify({ enabled: snap.enabled, count: snap.devices.length, readyCount, hasDistragent: snap.hasDistragent, local });
    if (!mainEl || nextMainSig !== mainSig) {
      mainEl = renderMainCard(local, readyCount);
      mainSig = nextMainSig;
    }

    if (!snap.enabled) {
      cardCache.clear();
      syncChildren(root, [mainEl]);
      return;
    }

    const catSig = (snap.catalog ?? []).map((c) => `${c.key}:${c.onMainPc ? 1 : 0}:${c.turbo ? 1 : 0}`).join('|');
    const liveIds = new Set(snap.devices.map((d) => d.id));
    for (const id of Array.from(cardCache.keys())) {
      if (!liveIds.has(id)) cardCache.delete(id);
    }

    const cardEls: HTMLElement[] = [];
    for (const d of snap.devices) {
      const sig = deviceCardSig(d, catSig);
      const cached = cardCache.get(d.id);
      if (cached && cached.sig === sig) {
        if (d.download && cached.dlEl) patchDownloadBlock(cached.dlEl, d.download);
        cardEls.push(cached.el);
      } else if (cached && cached.el.querySelector('.sel-menu:not(.hidden)')) {
        // Keep an actively open dropdown on this card intact until the user finishes picking/closing it
        if (d.download && cached.dlEl) patchDownloadBlock(cached.dlEl, d.download);
        cardEls.push(cached.el);
        const flush = () => setTimeout(() => render(), 0);
        document.addEventListener('mouseup', flush, { once: true });
        document.addEventListener('keyup', flush, { once: true });
      } else {
        const el = renderDeviceCard(d);
        const dlEl = el.querySelector<HTMLElement>('.dev-dl-box');
        cardCache.set(d.id, { el, sig, dlEl });
        cardEls.push(el);
      }
    }

    if (snap.devices.length === 0 && !editing) {
      emptyEl ??= h('div', { class: 'card set-card' },
        h('div', { class: 'set-note' }, icon('info', 14), 'No remote devices added yet. Click “Add device” or “Import from Distragent” above to connect another GPU machine.'),
      );
    } else {
      emptyEl = null;
    }

    const desired: HTMLElement[] = [
      mainEl,
      ...(formEl ? [formEl] : []),
      ...(emptyEl ? [emptyEl] : []),
      ...cardEls,
    ];
    syncChildren(root, desired);
  }

  render();

  return {
    el: root,
    update(next: DevicesSnapshot) {
      snap = next;
      for (const d of snap.devices) {
        if (d.download) {
          activeDownloads.set(d.id, d.download.label);
        } else if (activeDownloads.has(d.id)) {
          const doneLabel = activeDownloads.get(d.id)!;
          activeDownloads.delete(d.id);
          if (d.error) deps.toast(`${d.name}: ${d.error}`);
          else deps.toast(`${d.name}: ${doneLabel} is downloaded and ready to load.`);
        }
      }
      render();
    },
    refresh() {
      render();
    },
    snapshot() {
      return snap;
    },
    readyCount() {
      return snap.enabled ? snap.devices.filter((d) => d.status === 'loaded' || d.status === 'busy').length : 0;
    },
    busyCount() {
      return snap.enabled ? snap.devices.filter((d) => d.status === 'busy').length : 0;
    },
  };
}
