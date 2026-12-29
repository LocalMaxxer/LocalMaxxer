function Install-LocalMaxxer {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $repo = if ($env:LMX_REPO) { $env:LMX_REPO } else { 'LocalMaxxer/LocalMaxxer' }
  $dir = if ($env:LMX_INSTALL_DIR) { $env:LMX_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\LocalMaxxer' }
  $asset = 'LocalMaxxer-windows-x64.zip'
  $ua = @{ 'User-Agent' = 'LocalMaxxer-installer' }

  Write-Host ''
  Write-Host '  LocalMaxxer' -ForegroundColor DarkYellow -NoNewline
  Write-Host '  fast local AI for 8 GB GPUs'
  Write-Host ''
  if (-not [Environment]::Is64BitOperatingSystem) { throw 'LocalMaxxer needs 64-bit Windows 10 or 11.' }
  if ([Environment]::OSVersion.Version.Major -lt 10) { throw 'LocalMaxxer needs Windows 10 or 11.' }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('lmx-install-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Force $tmp | Out-Null
  try {
    $zip = Join-Path $tmp $asset
    $want = $null
    if ($env:LMX_ZIP) {
      Copy-Item $env:LMX_ZIP $zip
      if (Test-Path "$($env:LMX_ZIP).sha256") { $want = ((Get-Content "$($env:LMX_ZIP).sha256" -Raw).Trim() -split '\s+')[0] }
      Write-Host '  Using a local build.'
    } else {
      Write-Host '  Finding the latest release...'
      $rel = Invoke-RestMethod "https://api.github.com/repos/$repo/releases/latest" -Headers ($ua + @{ Accept = 'application/vnd.github+json' })
      $a = $rel.assets | Where-Object { $_.name -eq $asset } | Select-Object -First 1
      if (-not $a) { throw "The latest release ($($rel.tag_name)) has no $asset yet." }
      if ($a.digest -and $a.digest -like 'sha256:*') { $want = $a.digest.Substring(7) }
      else {
        $s = $rel.assets | Where-Object { $_.name -eq "$asset.sha256" } | Select-Object -First 1
        if ($s) { $want = ((Invoke-WebRequest $s.browser_download_url -Headers $ua -UseBasicParsing).Content.ToString().Trim() -split '\s+')[0] }
      }
      Write-Host ('  Downloading LocalMaxxer {0} ({1:N0} MB)...' -f $rel.tag_name, ($a.size / 1MB))
      Invoke-WebRequest $a.browser_download_url -OutFile $zip -Headers $ua -UseBasicParsing
    }
    if ($want) {
      $got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
      if ($got -ne $want.ToLower()) { throw 'The download does not match its SHA-256 checksum. Nothing was installed.' }
      Write-Host '  Checksum verified.'
    } else {
      Write-Host '  This release has no published checksum, so it was not verified.' -ForegroundColor DarkGray
    }

    Write-Host '  Unpacking...'
    Expand-Archive $zip -DestinationPath (Join-Path $tmp 'x') -Force
    $src = Join-Path $tmp 'x\LocalMaxxer'
    if (-not (Test-Path (Join-Path $src 'LocalMaxxer.exe'))) { throw 'The download does not look like a LocalMaxxer build.' }

    $running = Get-Process LocalMaxxer, lmx-engine -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) }
    if ($running) {
      Write-Host '  Closing the running LocalMaxxer...'
      $running | ForEach-Object { $_.CloseMainWindow() | Out-Null }
      Start-Sleep -Seconds 3
      $running | Where-Object { -not $_.HasExited } | Stop-Process -Force -ErrorAction SilentlyContinue
    }

    New-Item -ItemType Directory -Force $dir | Out-Null
    robocopy $src $dir /MIR /XD models /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Copying the files failed (robocopy code $LASTEXITCODE)." }
    $global:LASTEXITCODE = 0

    $exe = Join-Path $dir 'LocalMaxxer.exe'
    $ico = Join-Path $dir 'resources\app\assets\icon.ico'
    $shell = New-Object -ComObject WScript.Shell
    $places = if ($env:LMX_SHORTCUT_DIR) { @($env:LMX_SHORTCUT_DIR) } else { @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) }
    foreach ($p in $places) {
      New-Item -ItemType Directory -Force $p | Out-Null
      $l = $shell.CreateShortcut((Join-Path $p 'LocalMaxxer.lnk'))
      $l.TargetPath = $exe
      $l.WorkingDirectory = $dir
      $l.IconLocation = "$ico,0"
      $l.Description = 'LocalMaxxer: fast local AI'
      $l.Save()
    }
    Write-Host '  Added LocalMaxxer to the Start menu and the desktop.'

    $bin = Join-Path $dir 'bin'
    $hasLmx = Test-Path -LiteralPath (Join-Path $bin 'lmx.cmd')
    if ($hasLmx -and -not $env:LMX_SHORTCUT_DIR) {
      $reg = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
      $old = [string]$reg.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      $kind = if ($reg.GetValueNames() -contains 'Path') { $reg.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
      $have = $old -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -eq $bin.TrimEnd('\') }
      if (-not $have) {
        $new = if ($old.TrimEnd(';')) { $old.TrimEnd(';') + ';' + $bin } else { $bin }
        $reg.SetValue('Path', $new, $kind)
        [Environment]::SetEnvironmentVariable('LMX_PATH_CHANGED', '1', 'User')
        [Environment]::SetEnvironmentVariable('LMX_PATH_CHANGED', $null, 'User')
      }
      $reg.Close()
      $other = Get-Command lmx -ErrorAction SilentlyContinue
      if (($env:Path -split ';') -notcontains $bin) { $env:Path = $env:Path.TrimEnd(';') + ';' + $bin }
      if ($other -and $other.Source -and -not $other.Source.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase)) {
        Write-Host "  Another lmx comes first on your PATH ($($other.Source)). LocalMaxxer's lmx is: $bin\lmx.cmd" -ForegroundColor Yellow
      } else {
        Write-Host '  Added the lmx command for terminals. Start with: lmx help'
      }
    }

    if (-not $env:LMX_SHORTCUT_DIR) {
      $ver = (Get-Content (Join-Path $dir 'resources\app\package.json') -Raw | ConvertFrom-Json).version
      $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LocalMaxxer'
      New-Item -Path $key -Force | Out-Null
      $kb = [int]((Get-ChildItem $dir -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
      $props = @{ DisplayName = 'LocalMaxxer'; DisplayVersion = $ver; Publisher = 'LocalMaxxer contributors'; InstallLocation = $dir; DisplayIcon = $ico; UninstallString = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$dir\uninstall.ps1`"" }
      foreach ($k in $props.Keys) { Set-ItemProperty -Path $key -Name $k -Value $props[$k] }
      foreach ($k in 'NoModify', 'NoRepair') { New-ItemProperty -Path $key -Name $k -Value 1 -PropertyType DWord -Force | Out-Null }
      New-ItemProperty -Path $key -Name 'EstimatedSize' -Value $kb -PropertyType DWord -Force | Out-Null
    }

    Write-Host ''
    Write-Host "  Installed to $dir" -ForegroundColor Green
    Write-Host '  Uninstall any time from Settings > Apps.'
    Write-Host ''
    if (-not $env:LMX_NO_LAUNCH) {
      Write-Host '  Opening LocalMaxxer...'
      Start-Process $exe -WorkingDirectory $dir
    }
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
Install-LocalMaxxer
