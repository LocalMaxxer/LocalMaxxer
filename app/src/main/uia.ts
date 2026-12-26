// uia.ts — PC Maxxer computer-tool backend, v1.
// Drives Windows UI Automation (UIA) through a PowerShell helper script.
// The interface (act/snapshot) is deliberately small and modular so v2 can
// swap in native element-id UIA (a Node addon or Electron main-process UIA)
// without touching remote.ts.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { app } from 'electron';

export interface PcActionRequest {
  action: string;
  id?: string;
  x?: number;
  y?: number;
  to_id?: string;
  to_x?: number;
  to_y?: number;
  text?: string;
  enter?: boolean;
  keys?: string;
  app?: string;
  window?: string;
  amount?: number;
  ms?: number;
  confirmed?: boolean;
}

export interface PcActionResult {
  ok: boolean;
  text: string;
  snapshot?: string[];
}

const PS1 = String.raw`
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms

$win32 = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class W32 {
  [DllImport("user32.dll")] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeoutW(IntPtr h, uint msg, IntPtr wp, IntPtr lp, uint flags, uint timeout, out IntPtr res);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("shell32.dll")] public static extern IntPtr ShellExecuteW(IntPtr hwnd, string op, string file, string args, string dir, int show);
  public struct RECT { public int L, T, R, B; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
}
'@
Add-Type -TypeDefinition $win32

$script:req = $null
$raw = [Console]::In.ReadToEnd() | ConvertFrom-Json
$script:req = $raw

function Get-WindowText([IntPtr]$h) {
  $sb = New-Object System.Text.StringBuilder 512
  [void][W32]::GetWindowTextW($h, $sb, 512)
  return $sb.ToString()
}

function Get-VisibleWindows {
  # Enumerate top-level windows via UIAutomation (scriptblock->delegate + EnumWindows
  # does NOT bind reliably under PS 5.1: "does not contain a method named EnumWindows").
  $list = @()
  try {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $tops = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($w in $tops) {
      try {
        $t = [string]$w.Current.Name
        if ($t.Trim().Length -eq 0) { continue }
        $h = [IntPtr]$w.Current.NativeWindowHandle
        if ($h -eq [IntPtr]::Zero) { continue }
        if (-not [W32b]::IsWindowVisible($h)) { continue }
        # No size filter: close/focus match by title, and UIA BoundingRectangle
        # is unreliable for minimized windows (-Infinity or tiny).
        $list += [pscustomobject]@{ h = $h; title = $t }
      } catch { continue }
    }
  } catch { }
  return $list
}
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class W32b {
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
}
"@

function Take-Snapshot {
  param([int]$max = 100)
  $fg = [W32]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return @() }
  try { $el = [System.Windows.Automation.AutomationElement]::FromHandle($fg) } catch { return @() }
  if ($null -eq $el) { return @() }
  $cond = [System.Windows.Automation.Condition]::TrueCondition
  $all = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $out = @()
  $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width * [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height
  foreach ($c in $all) {
    if ($out.Count -ge $max) { break }
    try {
      if (-not $c.Current.IsControlElement) { continue }
      if (-not $c.Current.IsKeyboardFocusable -and [string]::IsNullOrWhiteSpace($c.Current.Name)) { continue }
      $name = [string]$c.Current.Name
      $rect = $c.Current.BoundingRectangle
      if ($rect.Width -lt 4 -or $rect.Height -lt 4) { continue }
      $role = [string]$c.Current.ControlType.ProgrammaticName
      $role = $role -replace '^ControlType\.', ''
      $role = $role.ToLower()
      $cx = [int]($rect.X + $rect.Width / 2)
      $cy = [int]($rect.Y + $rect.Height / 2)
      if ([string]::IsNullOrWhiteSpace($name)) { $name = "@$cx,$cy" }
      if ($name.Length -gt 80) { $name = $name.Substring(0, 80) }
      $line = "$($out.Count + 1). $role $name"
      if (($rect.Width * $rect.Height) -ge ($screen * 0.15)) {
        $line += " [$([int]$rect.X),$([int]$rect.Y) to $([int]$rect.R),$([int]$rect.B)]"
      }
      $out += [pscustomobject]@{ line = $line; name = $name; role = $role; cx = $cx; cy = $cy; el = $c }
    } catch { continue }
  }
  return $out
}

function Find-Control {
  param($snaps, [string]$id)
  if ([string]::IsNullOrWhiteSpace($id)) { return $null }
  foreach ($s in $snaps) {
    if ($s.line -match "^$([regex]::Escape($id))\.") { return $s }
  }
  foreach ($s in $snaps) {
    if ($s.name -eq $id) { return $s }
  }
  foreach ($s in $snaps) {
    if ($s.name -like "*$id*") { return $s }
  }
  return $null
}

function Send-Text([string]$text) {
  $sh = New-Object -ComObject WScript.Shell
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $text.ToCharArray()) {
    if ('+^%~(){}[]'.Contains($ch)) { [void]$sb.Append("{$ch}") }
    else { [void]$sb.Append($ch) }
  }
  $sh.SendKeys($sb.ToString())
}

function Send-KeyCombo([string]$combo) {
  $sh = New-Object -ComObject WScript.Shell
  $parts = $combo.ToLower() -split '\+'
  $mods = ''
  $final = ''
  foreach ($p in $parts) {
    $p = $p.Trim()
    switch ($p) {
      'ctrl' { $mods += '^' }
      'control' { $mods += '^' }
      'alt' { $mods += '%' }
      'shift' { $mods += '+' }
      'win' { $mods += '#' }
      default { $final = $p }
    }
  }
  $keyMap = @{
    'enter' = '{ENTER}'; 'return' = '{ENTER}'; 'tab' = '{TAB}'; 'esc' = '{ESCAPE}'; 'escape' = '{ESCAPE}'
    'space' = ' '; 'backspace' = '{BACKSPACE}'; 'delete' = '{DELETE}'; 'del' = '{DELETE}'
    'up' = '{UP}'; 'down' = '{DOWN}'; 'left' = '{LEFT}'; 'right' = '{RIGHT}'
    'home' = '{HOME}'; 'end' = '{END}'; 'pageup' = '{PGUP}'; 'pagedown' = '{PGDN}'
    'f1' = '{F1}'; 'f2' = '{F2}'; 'f3' = '{F3}'; 'f4' = '{F4}'; 'f5' = '{F5}'; 'f6' = '{F6}'
    'f7' = '{F7}'; 'f8' = '{F8}'; 'f9' = '{F9}'; 'f10' = '{F10}'; 'f11' = '{F11}'; 'f12' = '{F12}'
  }
  $ks = if ($keyMap.ContainsKey($final)) { $keyMap[$final] } else { $final }
  $sh.SendKeys("$mods$ks")
}

function Click-At([int]$x, [int]$y, [int]$button) {
  [void][W32]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 60
  if ($button -eq 2) {
    [W32]::mouse_event(8, 0, 0, 0, [UIntPtr]::Zero)   # RIGHTDOWN
    Start-Sleep -Milliseconds 40
    [W32]::mouse_event(16, 0, 0, 0, [UIntPtr]::Zero)  # RIGHTUP
  } elseif ($button -eq 3) {
    [W32]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero)  # LEFTDOWN
    Start-Sleep -Milliseconds 40
    [W32]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)  # LEFTUP
    Start-Sleep -Milliseconds 120
    [W32]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [W32]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  } else {
    [W32]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [W32]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  }
}

$r = $script:req
$action = [string]$r.action
$action = $action.Trim().ToLower()
$result = @{ ok = $true; text = ''; snapshot = @() }

switch ($action) {
  'look' {
    $snaps = Take-Snapshot
    $filter = [string]$r.text
    $lines = @()
    foreach ($s in $snaps) {
      if ($filter -and $s.name -notlike "*$filter*" -and $s.line -notlike "*$filter*") { continue }
      $lines += $s.line
    }
    $result.text = if ($lines.Count) { $lines -join [char]10 } else { 'No controls found.' }
    $result.snapshot = @($lines)
    break
  }
  'wait' {
    $ms = [int]$r.ms
    if ($ms -lt 50) { $ms = 50 }
    if ($ms -gt 10000) { $ms = 10000 }
    Start-Sleep -Milliseconds $ms
    $result.text = "Waited $ms ms."
    break
  }
  'open' {
    $target = [string]$r.app
    if ([string]::IsNullOrWhiteSpace($target)) { $result = @{ ok = $false; text = 'open needs app= (a name, path or address).' }; break }
    $target = $target.Trim('"')
    $isUrl = ($target -match '^https?://') -or ($target -match '^[\w-]+(\.[\w-]+)+(\/\S*)?$' -and $target -notmatch '\s' -and (Test-Path $target -ErrorAction SilentlyContinue) -eq $false)
    if ($isUrl) {
      if ($target -notmatch '^https?://') { $target = "https://$target" }
      Start-Process $target
      $result.text = "Opened $target in the browser."
    } elseif (Test-Path $target) {
      Start-Process $target
      $result.text = "Opened $target."
    } else {
      $apps = $null
      try { $apps = Get-StartApps -ErrorAction Stop | Where-Object { $_.Name -like "*$target*" } | Select-Object -First 1 } catch { $apps = $null }
      if ($apps) {
        Start-Process "shell:AppsFolder\$($apps.AppID)"
        $result.text = "Opened $($apps.Name)."
      } else {
        $reg = Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$target.exe" -ErrorAction SilentlyContinue
        if ($reg -and $reg.'(default)') {
          Start-Process $reg.'(default)'
          $result.text = "Opened $target."
        } else {
          Start-Process $target -ErrorAction SilentlyContinue
          if ($?) { $result.text = "Opened $target." }
          else { $result = @{ ok = $false; text = "Could not find an app, file or folder named $target." } }
        }
      }
    }
    Start-Sleep -Milliseconds 900
    $snaps = Take-Snapshot
    $result.snapshot = @($snaps | ForEach-Object { $_.line })
    break
  }
  'close' {
    $needle = [string]$r.window
    $wins = Get-VisibleWindows | Where-Object { $_.title -like "*$needle*" } | Select-Object -First 1
    if (-not $wins) { $result = @{ ok = $false; text = "No open window with $needle in its title." }; break }
    $res = [IntPtr]::Zero
    [void][W32]::SendMessageTimeoutW($wins.h, 16, [IntPtr]::Zero, [IntPtr]::Zero, 2, 2000, [ref]$res)
    $result.text = "Closed $($wins.title)."
    Start-Sleep -Milliseconds 500
    $result.snapshot = @((Take-Snapshot) | ForEach-Object { $_.line })
    break
  }
  'focus' {
    $needle = [string]$r.window
    $wins = Get-VisibleWindows | Where-Object { $_.title -like "*$needle*" } | Select-Object -First 1
    if (-not $wins) { $result = @{ ok = $false; text = "No open window with $needle in its title." }; break }
    [void][W32]::ShowWindow($wins.h, 9)  # SW_RESTORE
    [void][W32]::SetForegroundWindow($wins.h)
    $result.text = "Focused $($wins.title)."
    Start-Sleep -Milliseconds 500
    $result.snapshot = @((Take-Snapshot) | ForEach-Object { $_.line })
    break
  }
  default {
    $snaps = Take-Snapshot
    $ctrl = $null
    if ($r.id) { $ctrl = Find-Control $snaps ([string]$r.id) }
    $cx = if ($r.PSObject.Properties['x'] -and $r.x) { [int]$r.x } else { 0 }
    $cy = if ($r.PSObject.Properties['y'] -and $r.y) { [int]$r.y } else { 0 }

    switch ($action) {
      'click' {
        if ($ctrl) {
          try {
            $inv = $null
            if ($ctrl.el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) { $inv.Invoke(); }
            else {
              $sel = $null
              if ($ctrl.el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sel)) { $sel.Select(); }
              else { Click-At $ctrl.cx $ctrl.cy 1 }
            }
          } catch { Click-At $ctrl.cx $ctrl.cy 1 }
          $result.text = "Clicked $($ctrl.name)."
        } elseif ($cx -or $cy) {
          Click-At $cx $cy 1
          $result.text = "Clicked at $cx,$cy."
        } else { $result = @{ ok = $false; text = 'click needs id= or x= and y=' } }
      }
      'double_click' {
        if ($ctrl) { Click-At $ctrl.cx $ctrl.cy 3; $result.text = "Double-clicked $($ctrl.name)." }
        elseif ($cx -or $cy) { Click-At $cx $cy 3; $result.text = "Double-clicked at $cx,$cy." }
        else { $result = @{ ok = $false; text = 'double_click needs id= or x= and y=' } }
      }
      'right_click' {
        if ($ctrl) { Click-At $ctrl.cx $ctrl.cy 2; $result.text = "Right-clicked $($ctrl.name)." }
        elseif ($cx -or $cy) { Click-At $cx $cy 2; $result.text = "Right-clicked at $cx,$cy." }
        else { $result = @{ ok = $false; text = 'right_click needs id= or x= and y=' } }
      }
      'move' {
        if ($ctrl) { [void][W32]::SetCursorPos($ctrl.cx, $ctrl.cy); $result.text = "Moved the mouse to $($ctrl.name)." }
        elseif ($cx -or $cy) { [void][W32]::SetCursorPos($cx, $cy); $result.text = "Moved the mouse to $cx,$cy." }
        else { $result = @{ ok = $false; text = 'move needs id= or x= and y=' } }
      }
      'type' {
        $text = [string]$r.text
        if ($ctrl) {
          try {
            $vp = $null
            if ($ctrl.el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
              $vp.SetValue($text)
              $result.text = "Typed into $($ctrl.name)."
              if ($r.enter) { Send-KeyCombo 'enter'; Start-Sleep -Milliseconds 300 }
              break
            }
          } catch {}
          [void][W32]::SetForegroundWindow(([System.Windows.Automation.AutomationElement]::RootElement).Current.NativeWindowHandle)
        }
        if ([string]::IsNullOrWhiteSpace($text) -and -not $r.enter) { $result = @{ ok = $false; text = 'type needs text=' } ; break }
        if ($text) { Send-Text $text }
        if ($r.enter) { Start-Sleep -Milliseconds 80; Send-KeyCombo 'enter' }
        $snippet = ''
        if ($text) { $snippet = ' "' + $text.Substring(0, [Math]::Min(60, $text.Length)) + '"' }
        $result.text = "Typed$snippet$(if ($r.enter) { ' and pressed Enter' }) into the focused field."
      }
      'key' {
        $keys = [string]$r.keys
        if ([string]::IsNullOrWhiteSpace($keys)) { $result = @{ ok = $false; text = 'key needs keys= like ctrl+s' } ; break }
        Send-KeyCombo $keys
        $result.text = "Pressed $keys."
      }
      'scroll' {
        $amt = [int]$r.amount
        if ($amt -eq 0) { $amt = 3 }
        $px = $cx; $py = $cy
        if ($ctrl) { $px = $ctrl.cx; $py = $ctrl.cy }
        if (-not $px -and -not $py) { $scr = [System.Windows.Forms.Screen]::PrimaryScreen; $px = [int]($scr.Bounds.Width / 2); $py = [int]($scr.Bounds.Height / 2) }
        [void][W32]::SetCursorPos($px, $py)
        Start-Sleep -Milliseconds 50
        [W32]::mouse_event(2048, 0, 0, [uint32]($amt * -120), [UIntPtr]::Zero)  # WHEEL
        $result.text = "Scrolled $(if ($amt -gt 0) { "down $amt" } else { "up $([Math]::Abs($amt))" })."
      }
      'drag' {
        $sx = $cx; $sy = $cy
        $tx = if ($r.PSObject.Properties['to_x'] -and $r.to_x) { [int]$r.to_x } else { 0 }
        $ty = if ($r.PSObject.Properties['to_y'] -and $r.to_y) { [int]$r.to_y } else { 0 }
        if ($ctrl) { $sx = $ctrl.cx; $sy = $ctrl.cy }
        if ($r.to_id) { $t2 = Find-Control $snaps ([string]$r.to_id); if ($t2) { $tx = $t2.cx; $ty = $t2.cy } }
        if (-not $sx -and -not $sy) { $result = @{ ok = $false; text = 'drag needs a start id or x,y' } ; break }
        [void][W32]::SetCursorPos($sx, $sy)
        Start-Sleep -Milliseconds 60
        [W32]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
        $steps = 12
        for ($i = 1; $i -le $steps; $i++) {
          $ix = [int]($sx + ($tx - $sx) * $i / $steps)
          $iy = [int]($sy + ($ty - $sy) * $i / $steps)
          [void][W32]::SetCursorPos($ix, $iy)
          Start-Sleep -Milliseconds 25
        }
        [W32]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
        $result.text = "Dragged from $sx,$sy to $tx,$ty."
      }
      default {
        $result = @{ ok = $false; text = "Unknown action $action. Actions: open, close, focus, click, double_click, right_click, type, key, scroll, drag, move, wait, look." }
      }
    }
    Start-Sleep -Milliseconds 450
    try { $result.snapshot = @((Take-Snapshot) | ForEach-Object { $_.line }) } catch { $result.snapshot = @() }
  }
}

$result | ConvertTo-Json -Depth 4 -Compress
`

export class UiaPc {
  private scriptFile: string | null = null;
  // The in-flight helper process, so cancel() can kill it immediately
  // (a hung Fusion-360-style UIA query would otherwise occupy the agent
  // loop until the 45 s timeout).
  private current: ChildProcessWithoutNullStreams | null = null;
  private currentKilled = false;

  // Kill the running UIA helper (if any). The pending act()/snapshot()
  // promise resolves right away with a "stopped" result.
  kill(): void {
    const c = this.current;
    if (c && c.exitCode === null && !c.killed) {
      this.currentKilled = true;
      try { c.kill(); } catch { /* ignore */ }
    }
  }

  private ensureScript(): string {
    if (this.scriptFile && fs.existsSync(this.scriptFile)) return this.scriptFile;
    const dir = path.join(app.getPath('userData'), 'uia');
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'uia-helper.ps1');
    fs.writeFileSync(f, PS1, 'utf8');
    this.scriptFile = f;
    return f;
  }

  async snapshot(): Promise<string[]> {
    const r = await this.run({ action: 'look' });
    return r.snapshot ?? [];
  }

  async act(args: Record<string, string>): Promise<PcActionResult> {
    const req: PcActionRequest = { action: String(args.action ?? '') };
    for (const k of ['id', 'text', 'keys', 'app', 'window', 'to_id'] as const) {
      const v = args[k];
      if (v !== undefined && v !== '') (req as any)[k] = v;
    }
    for (const k of ['x', 'y', 'to_x', 'to_y', 'amount', 'ms'] as const) {
      const v = args[k];
      if (v !== undefined && v !== '') (req as any)[k] = Number(v);
    }
    if (String(args.enter ?? '').toLowerCase() === 'true') req.enter = true;
    if (String(args.confirmed ?? '').toLowerCase() === 'true') req.confirmed = true;
    return this.run(req);
  }

  private run(req: PcActionRequest): Promise<PcActionResult> {
    return new Promise((resolve) => {
      let file: string;
      try {
        file = this.ensureScript();
      } catch (e) {
        resolve({ ok: false, text: e instanceof Error ? e.message : String(e) });
        return;
      }
      const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true });
      this.current = child;
      this.currentKilled = false;
      let out = '';
      let errOut = '';
      const timer = setTimeout(() => {
        child.kill();
        resolve({ ok: false, text: 'The PC helper timed out.' });
      }, 45_000);
      child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
      child.stderr.on('data', (d: Buffer) => { errOut += d.toString(); });
      child.on('close', () => {
        clearTimeout(timer);
        if (this.current === child) this.current = null;
        if (this.currentKilled) {
          resolve({ ok: false, text: 'Stopped: the PC action was cancelled by the user.', snapshot: [] });
          return;
        }
        try {
          const j = JSON.parse(out.trim() || '{}') as { ok?: boolean; text?: string; snapshot?: string[] };
          resolve({
            ok: j.ok === true,
            text: String(j.text ?? (errOut.trim() ? errOut.trim().slice(0, 400) : 'The PC helper returned nothing.')),
            snapshot: Array.isArray(j.snapshot) ? j.snapshot.map(String) : [],
          });
        } catch {
          resolve({ ok: false, text: `The PC helper failed: ${(out || errOut).trim().slice(0, 400)}` });
        }
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        if (this.current === child) this.current = null;
        resolve({ ok: false, text: e.message });
      });
      child.stdin.write(JSON.stringify(req));
      child.stdin.end();
    });
  }
}