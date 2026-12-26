// Local spoken replies for PC Maxxer (remote-llm mode): a persistent Windows
// PowerShell worker. Primary path: SAPI (System.Speech.Synthesis) using the
// voices installed on this PC. Fallback for Arabic when no SAPI ar* voice is
// registered: WinRT Windows.Media.SpeechSynthesis (OneCore voices — this is
// where the Language.TextToSpeech~~~ar-* FoD registers "Microsoft Hoda").
// If neither has an Arabic voice, a short English notice is spoken instead of
// the garbled ~35 ms blip an English voice produces on Arabic text.
// Utterances are queued and spoken one after another; callers are fire-and-
// forget, so mouse/keyboard automation is never blocked.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

// The worker reads one line per utterance from stdin: "<lang>\t<base64 utf8>".
// Base64 keeps the payload pure ASCII, so console encoding quirks cannot garble
// Arabic. QUIT shuts it down.
//
// WinRT notes (PS 5.1): IAsyncOperation must be bridged with
// WindowsRuntimeSystemExtensions.AsTask; IRandomAccessStream is wrapped with
// System.IO.WindowsRuntimeStreamExtensions.AsStreamForRead; playback goes
// through System.Media.SoundPlayer(Stream).PlaySync() so the worker stays a
// strict serial queue. All WinRT failures degrade to the English notice.
const PS_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Speech',
  '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  '$byCulture = @{}',
  '$hasAr = $false',
  'foreach ($v in $synth.GetInstalledVoices()) {',
  '  if (-not $v.Enabled) { continue }',
  '  $c = $v.VoiceInfo.Culture.Name',
  '  if ($c -like "ar*") { $hasAr = $true }',
  '  if (-not $byCulture.ContainsKey($c)) { $byCulture[$c] = $v.VoiceInfo.Name }',
  '}',
  'function Pick-Voice($lang) {',
  '  foreach ($k in $byCulture.Keys) { if ($lang -eq "ar" -and $k -like "ar*") { return $byCulture[$k] } }',
  '  foreach ($k in $byCulture.Keys) { if ($k -like "en*") { return $byCulture[$k] } }',
  '  return $null',
  '}',
  // --- WinRT (OneCore) fallback state, initialized lazily ---
  '$winrtTried = $false',
  '$winrt = $null',
  '$winrtHasAr = $false',
  '$notice = "The Arabic voice is not installed yet. Add the Arabic text to speech voice in Windows settings, then sign out and back in."',
  'while ($true) {',
  '  $line = [Console]::In.ReadLine()',
  "  if ($null -eq $line -or $line -eq 'QUIT') { break }",
  '  $i = $line.IndexOf([char]9)',
  '  if ($i -lt 1) { continue }',
  '  $lang = $line.Substring(0, $i)',
  '  $text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($line.Substring($i + 1)))',
  '  if (-not $text.Trim()) { continue }',
  '  if ($lang -eq "ar" -and -not $hasAr) {',
  '    # No SAPI Arabic voice: try the WinRT/OneCore stack once, then decide.',
  '    if (-not $winrtTried) {',
  '      $winrtTried = $true',
  '      try {',
  '        Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '        $null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]',
  '        $w = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::new()',
  '        foreach ($v in $w.AllVoices) { if ($v.Language -like "ar*") { $w.Voice = $v; $winrtHasAr = $true; break } }',
  '        $winrt = $w',
  '      } catch { $winrt = $null }',
  '    }',
  '    $spoken = $false',
  '    if ($winrt) {',
  '      try {',
  '        $op = $winrt.SynthesizeTextToStreamAsync($text)',
  "        $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 2 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
  '        $task = $asTask.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream]).Invoke($null, @($op, [System.Threading.CancellationToken]::None))',
  '        $task.Wait()',
  '        $rs = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($task.Result)',
  '        $ms = New-Object System.IO.MemoryStream',
  '        $rs.CopyTo($ms)',
  '        if ($ms.Length -gt 1000) {',
  '          # SoundPlayer(Stream) chokes on the WinRT wav ("wave header is",',
  '          # corrupt) — the identical bytes play fine from a FILE, so stage it.',
  '          $wavPath = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), ("lmx_tts_" + [guid]::NewGuid().ToString("n") + ".wav"))',
  '          $fs = [System.IO.File]::Create($wavPath)',
  '          $ms.WriteTo($fs)',
  '          $fs.Close()',
  '          $ms.Dispose()',
  '          $player = New-Object System.Media.SoundPlayer $wavPath',
  '          $player.PlaySync()',
  '          $player.Dispose()',
  '          try { Remove-Item $wavPath -Force } catch {}',
  '          $spoken = $true',
  '        } else {',
  '          $ms.Dispose()',
  '        }',
  '      } catch { $spoken = $false }',
  '    }',
  '    if (-not $spoken) {',
  '      # Nothing audible: English voice + Arabic text is a ~35 ms blip, so',
  '      # say why instead. The en voice handles this fine.',
  '      $name = Pick-Voice "en"',
  '      if ($name) { try { $synth.SelectVoice($name) } catch {} }',
  '      $synth.Speak($notice)',
  '    }',
  '    continue',
  '  }',
  '  $name = Pick-Voice $lang',
  '  if ($name) { try { $synth.SelectVoice($name) } catch {} }',
  '  $synth.Speak($text)',
  '}',
  'if ($winrt) { try { $winrt.Dispose() } catch {} }',
  '$synth.Dispose()',
].join('\n');

export class Tts {
  private child: ChildProcessWithoutNullStreams | null = null;
  private dead = false;

  private ensure(): ChildProcessWithoutNullStreams | null {
    if (this.dead) return null;
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child;
    try {
      const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      if (c.stdin) c.stdin.setDefaultEncoding('ascii'); // payload lines are pure ASCII
      c.stdout?.resume(); // discard progress output so the pipe buffer never fills
      c.stderr?.resume();
      c.on('exit', () => { if (this.child === c) this.child = null; });
      c.on('error', () => { if (this.child === c) this.child = null; });
      this.child = c;
      return c;
    } catch {
      return null;
    }
  }

  // Speak one utterance. Never throws and never blocks the caller beyond
  // writing the line — the worker speaks sequentially (SAPI queue, or
  // PlaySync for the WinRT fallback).
  speak(text: string): void {
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t) return;
    const lang = /\p{Script=Arabic}/u.test(t) ? 'ar' : 'en';
    const c = this.ensure();
    if (!c?.stdin) return;
    try {
      c.stdin.write(`${lang}\t${Buffer.from(t, 'utf8').toString('base64')}\n`);
    } catch {
      // Worker died between ensure() and write(); the next call restarts it.
    }
  }

  stop(): void {
    this.dead = true;
    try { this.child?.stdin?.write('QUIT\n'); } catch { /* ignore */ }
    try { this.child?.kill(); } catch { /* ignore */ }
    this.child = null;
  }
}