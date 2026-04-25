# One-shot installer: creates Startup shortcut and opens firewall port.
$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs       = Join-Path $scriptDir 'llama-tray.vbs'
$cfg       = Get-Content (Join-Path $scriptDir 'config.json') -Raw | ConvertFrom-Json

# Startup shortcut (per-user, no admin needed)
$startup = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $startup 'llama-tray.lnk'
$sh  = New-Object -ComObject WScript.Shell
$lnk = $sh.CreateShortcut($lnkPath)
$lnk.TargetPath       = 'wscript.exe'
$lnk.Arguments        = '"' + $vbs + '"'
$lnk.WorkingDirectory = $scriptDir
$lnk.IconLocation     = 'powershell.exe,0'
$lnk.Description      = 'llama.cpp server tray'
$lnk.Save()
Write-Host "[+] Startup shortcut: $lnkPath"

# Firewall rule for LAN access (needs admin; ignore errors if not elevated)
$ruleName = "llama.cpp server (TCP $($cfg.port))"
try {
    if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
        New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow `
            -Protocol TCP -LocalPort $cfg.port -Profile Private,Domain | Out-Null
        Write-Host "[+] Firewall rule added for port $($cfg.port) (Private/Domain)"
    } else {
        Write-Host "[=] Firewall rule already exists"
    }
} catch {
    Write-Warning "Firewall rule NOT added (run as Administrator to enable). $($_.Exception.Message)"
}

Write-Host "`nDone. Launch now with: wscript `"$vbs`""
