// Local spoken replies for PC Maxxer (remote-llm mode): a persistent Windows
// PowerShell worker that speaks through SAPI (System.Speech.Synthesis). No
// downloads, no cloud — it uses the voices already installed on this PC.
// Utterances are queued and spoken one after another; callers are fire-and-
// forget, so mouse/keyboard automation is never blocked.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

// The worker reads one line per utterance from stdin: "<lang>\t<base64 utf8>".
// Base64 keeps the payload pure ASCII, so console encoding quirks cannot garble
// Arabic. QUIT shuts it down.
const PS_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Speech',
  '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  '$byCulture = @{}',
  'foreach ($v in $synth.GetInstalledVoices()) {',
  '  if (-not $v.Enabled) { continue }',
  '  $c = $v.VoiceInfo.Culture.Name',
  '  if (-not $byCulture.ContainsKey($c)) { $byCulture[$c] = $v.VoiceInfo.Name }',
  '}',
  'function Pick-Voice($lang) {',
  "  foreach ($k in $byCulture.Keys) { if ($lang -eq 'ar' -and $k -like 'ar*') { return $byCulture[$k] } }",
  "  foreach ($k in $byCulture.Keys) { if ($k -like 'en*') { return $byCulture[$k] } }",
  '  return $null',
  '}',
  'while ($true) {',
  '  $line = [Console]::In.ReadLine()',
  "  if ($null -eq $line -or $line -eq 'QUIT') { break }",
  '  $i = $line.IndexOf([char]9)',
  '  if ($i -lt 1) { continue }',
  '  $lang = $line.Substring(0, $i)',
  '  $text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($line.Substring($i + 1)))',
  '  if (-not $text.Trim()) { continue }',
  '  $name = Pick-Voice $lang',
  '  if ($name) { try { $synth.SelectVoice($name) } catch {} }',
  '  $synth.Speak($text)',
  '}',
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
  // writing the line — SAPI queues it and the worker speaks sequentially.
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