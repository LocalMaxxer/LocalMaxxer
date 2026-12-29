param(
  [string]$Root = (Join-Path $PSScriptRoot '..'),
  [string]$Electron = '',
  [string]$Out = '',
  [string]$Iscc = '',
  [switch]$SkipBuild,
  [switch]$NoInstaller
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Root = (Resolve-Path $Root).Path
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $Out) { $Out = Join-Path $Root 'release' }
$ElectronVersion = '45.4.1'
$pkg = Get-Content (Join-Path $Root 'app\package.json') -Raw | ConvertFrom-Json
Write-Host "Packaging LocalMaxxer $($pkg.version) for Windows x64"

$work = Join-Path ([System.IO.Path]::GetTempPath()) ("lmx-pack-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $work | Out-Null
$engineExe = Join-Path $Root 'engine\target\release\lmx-engine.exe'

if (-not $SkipBuild) {
  if (-not $env:LMX_GLSLANG -and $env:VULKAN_SDK) { $env:LMX_GLSLANG = 'glslang.exe', 'glslangValidator.exe' | ForEach-Object { Join-Path $env:VULKAN_SDK "Bin\$_" } | Where-Object { Test-Path $_ } | Select-Object -First 1 }
  $ErrorActionPreference = 'Continue'
  Push-Location (Join-Path $Root 'app')
  npm ci
  if ($LASTEXITCODE) { Pop-Location; throw 'npm ci failed' }
  npm run build
  if ($LASTEXITCODE) { Pop-Location; throw 'app build failed' }
  Pop-Location
  Push-Location (Join-Path $Root 'engine')
  $oldFlags = $env:CARGO_ENCODED_RUSTFLAGS
  $env:CARGO_ENCODED_RUSTFLAGS = "--remap-path-prefix=$Root=lmx" + [char]0x1f + "--remap-path-prefix=$env:USERPROFILE=~"
  cargo build --release --target-dir (Join-Path $work 'target')
  $code = $LASTEXITCODE
  $env:CARGO_ENCODED_RUSTFLAGS = $oldFlags
  Pop-Location
  $ErrorActionPreference = 'Stop'
  if ($code) { throw 'engine build failed (install the Vulkan SDK, or set LMX_GLSLANG to your glslang)' }
  $engineExe = Join-Path $work 'target\release\lmx-engine.exe'
}

if (-not $Electron) {
  $name = "electron-v$ElectronVersion-win32-x64.zip"
  $base = "https://github.com/electron/electron/releases/download/v$ElectronVersion"
  Invoke-WebRequest "$base/$name" -OutFile (Join-Path $work $name) -UseBasicParsing
  Invoke-WebRequest "$base/SHASUMS256.txt" -OutFile (Join-Path $work 'SHASUMS256.txt') -UseBasicParsing
  $want = (Select-String -Path (Join-Path $work 'SHASUMS256.txt') -Pattern ([regex]::Escape($name)) | Select-Object -First 1).Line.Split(' ')[0]
  $got = (Get-FileHash (Join-Path $work $name) -Algorithm SHA256).Hash.ToLower()
  if ($want -ne $got) { throw "Electron download failed its checksum ($got)" }
  $Electron = Join-Path $work 'electron'
  Expand-Archive (Join-Path $work $name) -DestinationPath $Electron
}

$stage = Join-Path $work 'LocalMaxxer'
Copy-Item $Electron $stage -Recurse
Rename-Item (Join-Path $stage 'electron.exe') 'LocalMaxxer.exe'
& (Join-Path $PSScriptRoot 'set-exe-icon.ps1') -Exe (Join-Path $stage 'LocalMaxxer.exe') -Icon (Join-Path $Root 'app\assets\icon.ico')
& (Join-Path $PSScriptRoot 'set-exe-info.ps1') -Exe (Join-Path $stage 'LocalMaxxer.exe') -Version $pkg.version
Remove-Item (Join-Path $stage 'resources\default_app.asar') -ErrorAction SilentlyContinue
$appDst = Join-Path $stage 'resources\app'
New-Item -ItemType Directory -Force $appDst | Out-Null
$appPkg = [ordered]@{ name = $pkg.name; productName = $pkg.productName; version = $pkg.version; description = $pkg.description; author = $pkg.author; license = $pkg.license; main = $pkg.main; updateRepo = $pkg.updateRepo }
[System.IO.File]::WriteAllText((Join-Path $appDst 'package.json'), ($appPkg | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
foreach ($d in 'dist', 'ui', 'assets') { Copy-Item (Join-Path $Root "app\$d") (Join-Path $appDst $d) -Recurse }
$engDst = Join-Path $stage 'resources\engine'
New-Item -ItemType Directory -Force $engDst | Out-Null
Copy-Item $engineExe $engDst
Copy-Item (Join-Path $Repo 'LICENSE') (Join-Path $stage 'LICENSE.txt')
New-Item -ItemType Directory -Force (Join-Path $stage 'bin') | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'lmx.cmd') (Join-Path $stage 'bin')
$uninstall = Join-Path $Repo 'uninstall.ps1'

New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$zip = Join-Path $Out 'LocalMaxxer-windows-x64.zip'
if (Test-Path $zip) { Remove-Item $zip }
if (Test-Path $uninstall) { Copy-Item $uninstall $stage }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $true)
Remove-Item (Join-Path $stage 'uninstall.ps1') -ErrorAction SilentlyContinue
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
[System.IO.File]::WriteAllText("$zip.sha256", "$hash  LocalMaxxer-windows-x64.zip`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("Done: {0} ({1:N0} MB)" -f $zip, ((Get-Item $zip).Length / 1MB))

if (-not $NoInstaller) {
  if (-not $Iscc) { $Iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }
  if ($Iscc -and (Test-Path $Iscc)) {
    $iss = Join-Path $Repo 'scripts\installer\LocalMaxxer.iss'
    $ErrorActionPreference = 'Continue'
    & $Iscc /Q "/DAppVersion=$($pkg.version)" "/DStage=$stage" "/DOutDir=$Out" "/DRepoRoot=$Repo" "/DIconFile=$(Join-Path $Root 'app\assets\icon.ico')" $iss
    $code = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($code) { throw 'installer build failed' }
    $setup = Join-Path $Out 'LocalMaxxer-Win64-Setup.exe'
    $shash = (Get-FileHash $setup -Algorithm SHA256).Hash.ToLower()
    [System.IO.File]::WriteAllText("$setup.sha256", "$shash  LocalMaxxer-Win64-Setup.exe`n", (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ("Done: {0} ({1:N0} MB)" -f $setup, ((Get-Item $setup).Length / 1MB))
  } else {
    Write-Host 'Inno Setup 6 was not found, so only the zip was built. Install it from https://jrsoftware.org/isinfo.php to also build LocalMaxxer-Win64-Setup.exe.'
  }
}
Remove-Item $work -Recurse -Force
Write-Host "Upload the files in $Out to a GitHub release tagged v$($pkg.version)."
