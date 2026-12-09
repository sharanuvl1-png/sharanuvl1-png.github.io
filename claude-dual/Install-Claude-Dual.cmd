@echo off
rem  Claude Dual installer: double-click to get "Claude Personal" and "Claude Office".
title Claude Dual installer
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=[IO.File]::ReadAllText('%~f0'); iex $s.Substring($s.IndexOf('#PS'+'START'))"
echo.
pause
exit /b
#PSSTART
$LauncherCode = @'
<#
  Launch-Claude.ps1  -  opens one Claude desktop window for a named profile.

  -Name Personal  : the normal Claude app (your existing sign-in, nothing changes)
  -Name Office    : a second, fully separate Claude with its own data folder
  Any other name     : another separate Claude (e.g. -Name Test)
  -FinishSignIn      : after signing in through the browser, right-click
                       "Open Claude" > Copy link, then run this. It sends the
                       sign-in to this profile instead of the normal app.

  The Claude program is found fresh on every launch, so app updates do not
  break the shortcuts.
#>
param(
  [string]$Name = 'Office',
  [switch]$FinishSignIn   # take the claude:// sign-in link from the clipboard and hand it to this profile
)
$ErrorActionPreference = 'Stop'
$Root = Join-Path $env:LOCALAPPDATA 'ClaudeDual'

function Show-Error($msg) {
  Add-Type -AssemblyName PresentationFramework | Out-Null
  [System.Windows.MessageBox]::Show($msg, 'Claude Dual') | Out-Null
}

function Get-ClaudeStore {
  # Microsoft Store / MSIX install (the default from claude.ai/download today)
  $pkg = Get-AppxPackage -ErrorAction SilentlyContinue |
         Where-Object { $_.Name -match 'Claude' -and $_.Publisher -match 'Anthropic' } |
         Sort-Object Version -Descending | Select-Object -First 1
  if (-not $pkg) { return $null }
  $exe = Get-ChildItem -Path $pkg.InstallLocation -Filter 'claude.exe' -Recurse -ErrorAction SilentlyContinue |
         Sort-Object { $_.FullName.Length } | Select-Object -First 1
  $appId = 'Claude'
  try {
    $m = Get-AppxPackageManifest -Package $pkg.PackageFullName
    $appId = @($m.Package.Applications.Application)[0].Id
  } catch {}
  [pscustomobject]@{ Kind='Store'; Exe=$exe.FullName; Aumid="$($pkg.PackageFamilyName)!$appId" }
}

function Get-ClaudeClassic {
  # Older installer (Squirrel) or per-user Programs install
  $squirrel = Join-Path $env:LOCALAPPDATA 'AnthropicClaude'
  if (Test-Path $squirrel) {
    $latest = Get-ChildItem $squirrel -Directory -Filter 'app-*' -ErrorAction SilentlyContinue |
              Sort-Object { [version]($_.Name -replace '^app-','' -replace '[^0-9.].*$','') } -Descending |
              Select-Object -First 1
    if ($latest -and (Test-Path (Join-Path $latest.FullName 'claude.exe'))) {
      return [pscustomobject]@{ Kind='Classic'; Exe=(Join-Path $latest.FullName 'claude.exe'); Aumid=$null }
    }
    if (Test-Path (Join-Path $squirrel 'claude.exe')) {
      return [pscustomobject]@{ Kind='Classic'; Exe=(Join-Path $squirrel 'claude.exe'); Aumid=$null }
    }
  }
  foreach ($p in @("$env:LOCALAPPDATA\Programs\Claude\Claude.exe", "$env:ProgramFiles\Claude\Claude.exe")) {
    if (Test-Path $p) { return [pscustomobject]@{ Kind='Classic'; Exe=$p; Aumid=$null } }
  }
  $null
}

$claude = Get-ClaudeStore
if (-not $claude -or -not $claude.Exe) { $c2 = Get-ClaudeClassic; if ($c2) { $claude = $c2 } }
if (-not $claude) {
  Show-Error "Claude desktop app not found. Install it from claude.ai/download, then try again."
  exit 1
}

if ($Name -eq 'Personal') {
  # Open the normal app exactly as the Start menu would, so your current sign-in is kept.
  if ($claude.Kind -eq 'Store' -and $claude.Aumid) {
    Start-Process "shell:AppsFolder\$($claude.Aumid)"
  } else {
    Start-Process -FilePath $claude.Exe
  }
  exit 0
}

if (-not $claude.Exe -or -not (Test-Path $claude.Exe)) {
  Show-Error "Found Claude, but could not locate claude.exe to start a second copy."
  exit 1
}

$dataDir = Join-Path $Root $Name
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

$argsList = @("--user-data-dir=`"$dataDir`"")
if ($FinishSignIn) {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  $link = ([System.Windows.Forms.Clipboard]::GetText()).Trim()
  if ($link -notmatch '^claude://') {
    Show-Error ("No Claude sign-in link copied yet.`n`n" +
      "1. In the browser page that says 'Finish sign-in in the Claude app', right-click the 'Open Claude' button.`n" +
      "2. Choose 'Copy link'.`n3. Open 'Claude $Name sign-in' again.")
    exit 1
  }
  $argsList += "`"$link`""
}

# A separate --user-data-dir gives this window its own sign-in, chats cache,
# settings and single-instance lock, so it runs next to the normal app.
Start-Process -FilePath $claude.Exe -ArgumentList $argsList -WorkingDirectory (Split-Path $claude.Exe)

'@
<#
  Setup-ClaudeDual.ps1  -  one-time setup.

  Copies the launcher to %LOCALAPPDATA%\ClaudeDual and creates two shortcuts
  on your Desktop and in the Start menu:
     "Claude Personal"  - your normal Claude
     "Claude Office"    - a second Claude with its own separate sign-in

  Run again any time; it is safe. Use -Uninstall to remove the shortcuts
  (add -RemoveData to also delete the Office profile data).
#>
$Profiles = @('Personal','Office'); $Uninstall = $false; $RemoveData = $false
$ErrorActionPreference = 'Stop'
$Root      = Join-Path $env:LOCALAPPDATA 'ClaudeDual'
$Launcher  = Join-Path $Root 'Launch-Claude.ps1'
$Desktop   = [Environment]::GetFolderPath('Desktop')
$StartMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Claude Dual'

if ($Uninstall) {
  foreach ($p in $Profiles) {
    Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $Desktop "Claude $p.lnk"), (Join-Path $Desktop "Claude $p sign-in.lnk")
  }
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $StartMenu
  if ($RemoveData) { Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $Root }
  else { Remove-Item -Force -ErrorAction SilentlyContinue $Launcher }
  Write-Host 'Claude Dual removed.' -ForegroundColor Green
  return
}

New-Item -ItemType Directory -Force -Path $Root, $StartMenu | Out-Null
Set-Content -Path $Launcher -Encoding UTF8 -Value $LauncherCode

# Use the Claude icon for the shortcuts if we can find it.
. {
  $icon = "$env:SystemRoot\System32\shell32.dll,13"
  $pkg = Get-AppxPackage -ErrorAction SilentlyContinue |
         Where-Object { $_.Name -match 'Claude' -and $_.Publisher -match 'Anthropic' } | Select-Object -First 1
  $exe = $null
  if ($pkg) { $exe = Get-ChildItem $pkg.InstallLocation -Filter 'claude.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 }
  if (-not $exe -and (Test-Path "$env:LOCALAPPDATA\AnthropicClaude\claude.exe")) { $exe = Get-Item "$env:LOCALAPPDATA\AnthropicClaude\claude.exe" }
  if ($exe) {
    # Store-app files can't be used as icons directly, so copy the exe icon out.
    try {
      Add-Type -AssemblyName System.Drawing
      $ico = Join-Path $Root 'claude.ico'
      $i = [System.Drawing.Icon]::ExtractAssociatedIcon($exe.FullName)
      $fs = [IO.File]::Create($ico); $i.Save($fs); $fs.Close()
      $icon = "$ico,0"
    } catch {}
  }
  $script:IconLocation = $icon
}

$shell = New-Object -ComObject WScript.Shell
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
foreach ($p in $Profiles) {
  foreach ($dir in @($Desktop, $StartMenu)) {
    $lnk = $shell.CreateShortcut((Join-Path $dir "Claude $p.lnk"))
    $lnk.TargetPath       = $ps
    $lnk.Arguments        = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Launcher`" -Name $p"
    $lnk.WorkingDirectory = $Root
    $lnk.IconLocation     = $script:IconLocation
    $lnk.Description      = "Claude ($p)"
    $lnk.WindowStyle      = 7   # start minimized so no console flashes
    $lnk.Save()
    if ($p -ne 'Personal') {
      $lnk = $shell.CreateShortcut((Join-Path $dir "Claude $p sign-in.lnk"))
      $lnk.TargetPath       = $ps
      $lnk.Arguments        = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File `"$Launcher`" -Name $p -FinishSignIn"
      $lnk.WorkingDirectory = $Root
      $lnk.IconLocation     = $script:IconLocation
      $lnk.Description      = "Finish Claude ($p) sign-in from a copied link"
      $lnk.WindowStyle      = 7
      $lnk.Save()
    }
  }
}

Write-Host ''
Write-Host 'Done! You now have these shortcuts on your Desktop and in Start:' -ForegroundColor Green
$Profiles | ForEach-Object { Write-Host "   Claude $_" }
Write-Host ''
Write-Host 'Open "Claude Personal" first, then "Claude Office" and sign in with your office account.'
Write-Host 'If the browser says "Finish sign-in in the Claude app": right-click "Open Claude",'
Write-Host 'choose "Copy link", then open the "Claude Office sign-in" shortcut.'
