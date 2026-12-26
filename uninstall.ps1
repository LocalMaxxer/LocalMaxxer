$dir = $PSScriptRoot
Write-Host ''
Write-Host '  Uninstalling LocalMaxxer...'
Get-Process LocalMaxxer, lmx-engine -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue
$shell = New-Object -ComObject WScript.Shell
foreach ($p in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  $lnk = Join-Path $p 'LocalMaxxer.lnk'
  if (Test-Path $lnk) {
    $target = $shell.CreateShortcut($lnk).TargetPath
    if ($target -and $target.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase)) { Remove-Item $lnk -ErrorAction SilentlyContinue }
  }
}
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LocalMaxxer' -Recurse -ErrorAction SilentlyContinue

$data = Join-Path $env:APPDATA 'LocalMaxxer'
$models = Join-Path $env:LOCALAPPDATA 'LocalMaxxer'
$custom = $null
try { $custom = (Get-Content -LiteralPath (Join-Path $data 'settings.json') -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json).modelsDir } catch { }
function Read-Manifest([string]$folder) {
  $file = Join-Path $folder 'manifest.json'
  try {
    if ((Get-Item -LiteralPath $file -ErrorAction Stop).Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
    $m = Get-Content -LiteralPath $file -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    if ($m.repo -and $m.revision -and $m.files.sha256) { $m }
  } catch { }
}
function Find-Partial([string]$folder) {
  $pattern = if ((Split-Path -Leaf (Split-Path -Parent $folder)) -like 'hf-*') { '\.gguf\.part\.(sums|sha)$' } else { '\.part\.(sums|sha)$' }
  Get-ChildItem -LiteralPath $folder -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match $pattern } | ForEach-Object { $_.Name -replace '\.part\.(sums|sha)$', '' }
}
function Find-ModelFolder([string]$root) {
  $link = [IO.FileAttributes]::ReparsePoint
  if ((Get-Item -LiteralPath $root -Force).Attributes -band $link) { return }
  $variants = @(
    'qwen4-35b-a3b/ggml-org-Q4_K_M', 'qwen4-35b-a3b/unsloth-UD-IQ2_XXS', 'qwen4-35b-a3b/unsloth-UD-Q5_K_M', 'qwen4-35b-a3b/ggml-org-Q8_0', 'qwen4-35b-a3b/turbo',
    'lfm2.5-8b-a1b/LiquidAI-Q4_K_M', 'deepseek-v4.1-flash/unsloth-UD-IQ1_S', 'whisper/base', 'whisper/small', 'whisper/turbo', 'kokoro/v1',
    'qwen-image-2.1-turbo/dit', 'qwen-image-2.1-turbo/dit-q8', 'qwen-image-2.1-turbo/te', 'qwen-image-2.1-turbo/vae'
  )
  try {
    $catalog = Get-Content -LiteralPath (Join-Path $data 'catalog.json') -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    foreach ($v in $catalog) {
      if ($v.model -is [string] -and $v.dir -is [string] -and $v.model -match '^[a-z0-9_-][a-z0-9._-]*$' -and $v.dir -match '^[a-z0-9_-][a-z0-9._-]*$') { $variants += "$($v.model)/$($v.dir)" }
    }
  } catch { }
  foreach ($v in $variants) {
    $model = Get-Item -LiteralPath (Join-Path $root $v.Split('/')[0]) -Force -ErrorAction SilentlyContinue
    if (-not $model.PSIsContainer -or ($model.Attributes -band $link)) { continue }
    $folder = Get-Item -LiteralPath (Join-Path $root $v) -Force -ErrorAction SilentlyContinue
    if (-not $folder.PSIsContainer -or ($folder.Attributes -band $link)) { continue }
    if ((Read-Manifest $folder.FullName) -or @(Find-Partial $folder.FullName).Count) { $folder.FullName }
  }
}
function Remove-Own([string]$path) {
  if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
}
function Remove-Empty([string]$path) {
  if ((Test-Path -LiteralPath $path -PathType Container) -and -not (Get-ChildItem -LiteralPath $path -Force)) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
}
function Clear-ModelFolder([string]$folder) {
  if (Get-Item -LiteralPath $folder, (Split-Path -Parent $folder) -Force -ErrorAction SilentlyContinue | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) { return }
  $gguf = (Split-Path -Leaf (Split-Path -Parent $folder)) -like 'hf-*'
  $m = Read-Manifest $folder
  $names = $m.files.file | Where-Object { $_ -is [string] -and $_ -match '^[^"/\\:*?<>|]+$' -and $_ -notmatch '^\.+$' -and (-not $gguf -or $_ -like '*.gguf') }
  if ($m) { foreach ($n in 'manifest.json', 'manifest.json.tmp', 'manifest.json.new') { Remove-Own (Join-Path $folder $n) } }
  foreach ($n in $names) { foreach ($e in '', '.sums', '.sha', '.part', '.part.sums', '.part.sha') { Remove-Own (Join-Path $folder "$n$e") } }
  foreach ($n in Find-Partial $folder) { foreach ($e in '.part', '.part.sums', '.part.sha') { Remove-Own (Join-Path $folder "$n$e") } }
  if ($gguf) {
    Remove-Empty $folder
    Remove-Empty (Split-Path -Parent $folder)
    return
  }
  $dense = Get-Item -LiteralPath (Join-Path $folder 'dense') -Force -ErrorAction SilentlyContinue
  if ($dense -and -not ($dense.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    if ($names -contains 'drafter.bin') { Get-ChildItem -LiteralPath $dense.FullName -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -cmatch '^(output|blk\.\d+\.\w+)\.weight$' } | ForEach-Object { Remove-Own $_.FullName } }
    Remove-Empty $dense.FullName
  }
  Get-ChildItem -LiteralPath $folder -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -cmatch '^(start-[0-9a-f]+|expert-usage|opening)\.(bin|new|tmp)$' } | ForEach-Object { Remove-Own $_.FullName }
  Remove-Empty $folder
  Remove-Empty (Split-Path -Parent $folder)
}
$own = @(@($data, $models) | Where-Object { Test-Path -LiteralPath $_ })
$loaded = @(if ($custom -and (Test-Path -LiteralPath $custom)) { Find-ModelFolder $custom })
Write-Host ''
Write-Host '  Your downloaded models, chats and settings are still on this PC:'
$own + $loaded | ForEach-Object { Write-Host "    $_" }
if ($loaded) { Write-Host "  Other files in $custom are kept." }
$answer = Read-Host '  Delete them too? This cannot be undone. [y/N]'
if ($answer -match '^(y|yes)$') {
  $own | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Remove-Item -LiteralPath $_ -Recurse -Force -ErrorAction SilentlyContinue }
  $loaded | ForEach-Object { Clear-ModelFolder $_ }
  Write-Host '  Deleted models, chats and settings.'
} else {
  Write-Host '  Kept them. Reinstalling picks them up again.'
}
Set-Location $env:TEMP
if ((Test-Path -LiteralPath (Join-Path $dir 'LocalMaxxer.exe')) -and (Test-Path -LiteralPath (Join-Path $dir 'resources\app'))) {
  Start-Process cmd.exe -ArgumentList "/c timeout /t 3 /nobreak >nul & rmdir /s /q `"$dir`"" -WindowStyle Hidden
  Write-Host '  LocalMaxxer was removed.'
} else {
  Write-Host "  $dir is not a LocalMaxxer install, so it was left alone."
}
Write-Host ''
