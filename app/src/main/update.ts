import { app } from 'electron';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  notes: string;
  asset: { name: string; url: string; size: number; sha256?: string } | null;
  configured: boolean;
  installable: boolean;
  error?: string;
}

const SETUP = 'LocalMaxxer-Win64-Setup.exe';

const ASSET: Record<string, string> = { win32: 'LocalMaxxer-windows-x64.zip', linux: `LocalMaxxer-linux-${process.arch}.run`, darwin: `LocalMaxxer-macos-${process.arch}.dmg` };

function pkg(): { version: string; updateRepo?: string } {
  try {
    return JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'));
  } catch {
    return { version: app.getVersion() };
  }
}

export const version = (): string => pkg().version;

function newer(a: string, b: string): boolean {
  const p = (v: string) => v.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

function installRoot(): string | null {
  if (!app.isPackaged) return null;
  if (process.platform === 'darwin') return path.resolve(process.execPath, '..', '..', '..');
  return path.dirname(process.execPath);
}

function canInstall(): boolean {
  const root = installRoot();
  if (!root) return false;
  if (process.platform === 'win32') return true;
  if (process.platform === 'darwin') {
    if (!root.endsWith('.app') || root.startsWith('/Volumes/') || root.includes('/AppTranslocation/')) return false;
    try {
      fs.accessSync(root, fs.constants.W_OK);
      fs.accessSync(path.dirname(root), fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }
  if (process.platform !== 'linux' || path.basename(process.execPath) !== 'localmaxxer') return false;
  try {
    fs.accessSync(root, fs.constants.W_OK);
    fs.accessSync(path.dirname(root), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function viaSetup(): boolean {
  const root = installRoot();
  return process.platform === 'win32' && !!root && fs.existsSync(path.join(root, 'unins000.exe'));
}

export async function checkUpdate(): Promise<UpdateInfo> {
  const p = pkg();
  const current = p.version;
  const repo = p.updateRepo ?? '';
  const base: UpdateInfo = { current, latest: null, newer: false, notes: '', asset: null, configured: /^[\w.-]+\/[\w.-]+$/.test(repo) && !repo.startsWith('OWNER/'), installable: canInstall() };
  if (!base.configured) return { ...base, error: 'The update source is not set up yet.' };
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'LocalMaxxer-updater' }, signal: AbortSignal.timeout(8000) });
    if (res.status === 404) return { ...base, error: 'No releases published yet.' };
    if (!res.ok) return { ...base, error: `GitHub answered ${res.status}.` };
    const j = (await res.json()) as { tag_name: string; body?: string; assets?: { name: string; browser_download_url: string; size: number; digest?: string | null }[] };
    const want = viaSetup() ? SETUP : ASSET[process.platform];
    const a = j.assets?.find((x) => x.name === want) ?? null;
    return { ...base, latest: j.tag_name.replace(/^v/i, ''), newer: newer(j.tag_name, current), notes: (j.body ?? '').slice(0, 2000), asset: a ? { name: a.name, url: a.browser_download_url, size: a.size, sha256: /^sha256:([0-9a-f]{64})$/i.exec(a.digest ?? '')?.[1].toLowerCase() } : null };
  } catch (e) {
    return { ...base, error: `Could not reach GitHub: ${(e as Error).message}` };
  }
}

export async function installUpdate(info: UpdateInfo, progress: (done: number, total: number) => void): Promise<string | null> {
  const root = installRoot();
  if (!root || !canInstall()) return 'This copy cannot update itself. Run the installer again.';
  if (!info.asset || !info.newer) return 'Nothing to install.';
  const host = new URL(info.asset.url).hostname;
  if (host !== 'github.com' && !host.endsWith('.githubusercontent.com')) return 'The update did not come from GitHub.';
  if (!info.asset.sha256) return 'This update has no published checksum, so it was not installed.';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmx-update-'));
  const zip = path.join(dir, info.asset.name);
  const res = await fetch(info.asset.url, { headers: { 'User-Agent': 'LocalMaxxer-updater' } });
  if (!res.ok || !res.body) return `Download failed (${res.status}).`;
  const out = fs.createWriteStream(zip);
  const hash = createHash('sha256');
  let done = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    done += value.length;
    hash.update(value);
    out.write(Buffer.from(value));
    progress(done, info.asset.size);
  }
  await new Promise<void>((r) => out.end(r));
  if (info.asset.size && done !== info.asset.size) return 'The download was incomplete.';
  if (hash.digest('hex') !== info.asset.sha256) {
    fs.rmSync(dir, { recursive: true, force: true });
    return 'The update does not match its checksum, so it was not installed.';
  }
  if (info.asset.name === SETUP) {
    const setup = spawn(zip, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS', '/UPDATE=1', `/DIR=${root}`], { detached: true, stdio: 'ignore' });
    setup.unref();
    setTimeout(() => app.quit(), 400);
    return null;
  }
  if (process.platform === 'linux') {
    const own = path.join(os.homedir(), '.local', 'bin', 'localmaxxer');
    const start = fs.existsSync(own) ? own : process.execPath;
    const up = spawn('sh', ['-c', 'sh "$1" >"$3" 2>&1 || exec "$2"', 'localmaxxer-update', zip, start, path.join(dir, 'update.log')], { detached: true, stdio: 'ignore', cwd: os.homedir(), env: { ...process.env, LMX_INSTALL_DIR: root, LMX_NO_SUDO: '1' } });
    up.unref();
    setTimeout(() => app.quit(), 400);
    return null;
  }
  if (process.platform === 'darwin') {
    const steps = [
      'app="$1"; dmg="$2"; work="$3"; vol="$work/vol"',
      'for i in $(seq 1 100); do kill -0 "$4" 2>/dev/null || break; sleep 0.3; done',
      'put() {',
      '  mkdir -p "$vol" && hdiutil attach -quiet -nobrowse -readonly -mountpoint "$vol" "$dmg" || return 1',
      '  new="$vol/LocalMaxxer.app"',
      '  [ "$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$new/Contents/Info.plist")" = org.localmaxxer.app ] && codesign --verify --deep --strict "$new" || return 1',
      '  ditto "$new" "$work/LocalMaxxer.app" || return 1',
      '  mv "$app" "$work/old.app" || return 1',
      '  mv "$work/LocalMaxxer.app" "$app" || { mv "$work/old.app" "$app"; return 1; }',
      '}',
      'put; hdiutil detach -quiet "$vol" 2>/dev/null',
      'open "$app"; rm -rf "$work"',
    ].join('\n');
    const up = spawn('/bin/sh', ['-c', steps, 'localmaxxer-update', root, zip, dir, String(process.pid)], { detached: true, stdio: 'ignore', cwd: os.homedir() });
    up.unref();
    setTimeout(() => app.quit(), 400);
    return null;
  }
  const script = path.join(dir, 'apply.ps1');
  fs.writeFileSync(script, [
    'param([int]$ParentPid, [string]$Zip, [string]$Root, [string]$Exe)',
    'while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 300 }',
    '$stage = Join-Path (Split-Path $Zip) "stage"',
    'Expand-Archive -LiteralPath $Zip -DestinationPath $stage -Force',
    '$src = Join-Path $stage "LocalMaxxer"',
    'if (-not (Test-Path $src)) { $src = $stage }',
    'robocopy $src $Root /MIR /XD models /XF unins000.exe unins000.dat /R:3 /W:1 /NFL /NDL /NJH /NJS | Out-Null',
    'Start-Process -FilePath $Exe',
  ].join('\r\n'));
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, String(process.pid), zip, root, process.execPath], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  setTimeout(() => app.quit(), 400);
  return null;
}
