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

$bin = (Join-Path $dir 'bin').TrimEnd('\')
$reg = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
if ($reg -and $reg.GetValueNames() -contains 'Path') {
  $old = [string]$reg.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $new = @($old -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -ne $bin }) -join ';'
  if ($new -ne $old) {
    $reg.SetValue('Path', $new, $reg.GetValueKind('Path'))
    [Environment]::SetEnvironmentVariable('LMX_PATH_CHANGED', '1', 'User')
    [Environment]::SetEnvironmentVariable('LMX_PATH_CHANGED', $null, 'User')
  }
}
if ($reg) { $reg.Close() }

$data = Join-Path $env:APPDATA 'LocalMaxxer'
$models = Join-Path $env:LOCALAPPDATA 'LocalMaxxer'
$custom = $null
try { $custom = (Get-Content (Join-Path $data 'settings.json') -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json).modelsDir } catch { }
function Read-Manifest([string]$folder) {
  $file = Join-Path $folder 'manifest.json'
  $text = if (Test-Path -LiteralPath $file) { [string](Get-Content -LiteralPath $file -Raw -Encoding UTF8 -ErrorAction SilentlyContinue) } else { '' }
  if ($text -match '"repo"' -and $text -match '"revision"' -and $text -match '"sha256"') { $text } else { '' }
}
function Find-Partial([string]$folder) {
  Get-ChildItem -LiteralPath $folder -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\.part\.(sums|sha)$' } | ForEach-Object { $_.Name -replace '\.part\.(sums|sha)$', '' }
}
function Find-ModelFolder([string]$root) {
  $link = [IO.FileAttributes]::ReparsePoint
  foreach ($model in @(Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue)) {
    if ($model.Attributes -band $link) { continue }
    foreach ($folder in @(Get-ChildItem -LiteralPath $model.FullName -Directory -ErrorAction SilentlyContinue)) {
      if ($folder.Attributes -band $link) { continue }
      if ((Read-Manifest $folder.FullName) -or @(Find-Partial $folder.FullName).Count) { $folder.FullName }
    }
  }
}
function Remove-Own([string]$path) {
  if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
}
function Remove-Empty([string]$path) {
  if ((Test-Path -LiteralPath $path -PathType Container) -and -not (Get-ChildItem -LiteralPath $path -Force)) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
}
function Clear-ModelFolder([string]$folder) {
  $text = Read-Manifest $folder
  $names = @([regex]::Matches($text, '"file"\s*:\s*"([^"/\\:*?<>|]+)"') | ForEach-Object { $_.Groups[1].Value }) + @(Find-Partial $folder) | Where-Object { $_ -and $_ -notmatch '^\.+$' } | Select-Object -Unique
  if ($text) { foreach ($n in 'manifest.json', 'manifest.json.tmp', 'manifest.json.new') { Remove-Own (Join-Path $folder $n) } }
  foreach ($n in $names) { foreach ($e in '', '.sums', '.sha', '.part', '.part.sums', '.part.sha') { Remove-Own (Join-Path $folder "$n$e") } }
  $dense = Get-Item -LiteralPath (Join-Path $folder 'dense') -Force -ErrorAction SilentlyContinue
  if ($dense -and -not ($dense.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    if ($names -contains 'drafter.bin') { Get-ChildItem -LiteralPath $dense.FullName -File -Force -ErrorAction SilentlyContinue | ForEach-Object { Remove-Own $_.FullName } }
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
