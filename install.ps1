# One-shot installer: Startup shortcut, plus a firewall rule when the server
# listens on the LAN. Safe to run again: both steps replace or skip existing.
$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs       = Join-Path $scriptDir 'llama-tray.vbs'
$cfgPath   = Join-Path $scriptDir 'config.json'
if (-not (Test-Path $cfgPath)) { Copy-Item (Join-Path $scriptDir 'config.example.json') $cfgPath }
$cfg       = Get-Content $cfgPath -Raw | ConvertFrom-Json

# Startup shortcut (per-user, no admin needed). Same path each run, so it is overwritten.
$lnkPath = Join-Path ([Environment]::GetFolderPath('Startup')) 'llama-tray.lnk'
$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($lnkPath)
$lnk.TargetPath       = 'wscript.exe'
$lnk.Arguments        = '"' + $vbs + '"'
$lnk.WorkingDirectory = $scriptDir
$lnk.IconLocation     = Join-Path $scriptDir 'node\icon-running.ico'
$lnk.Description      = 'llama.cpp server tray'
$lnk.Save()
Write-Host "[+] Startup shortcut: $lnkPath"

# Firewall rule, only needed when other machines should reach the server.
if ($cfg.host -in '127.0.0.1', 'localhost', '::1') {
    Write-Host "[=] host is $($cfg.host) (this PC only): no firewall rule needed"
} else {
    $ruleName = "llama.cpp server (TCP $($cfg.port))"
    try {
        if (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue) {
            Write-Host "[=] Firewall rule already exists"
        } else {
            New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow `
                -Protocol TCP -LocalPort $cfg.port -Profile Private,Domain | Out-Null
            Write-Host "[+] Firewall rule added for port $($cfg.port) (Private/Domain)"
        }
    } catch {
        Write-Warning "Firewall rule NOT added (run as Administrator). $($_.Exception.Message)"
    }
}

Write-Host "`nDone. Launch now with: wscript `"$vbs`""
