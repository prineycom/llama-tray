#Requires -Version 5.1
# llama.cpp server tray controller

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfgPath   = Join-Path $scriptDir 'config.json'
$logPath   = Join-Path $scriptDir 'server.log'
$pidPath   = Join-Path $scriptDir 'server.pid'

function Load-Config { Get-Content $cfgPath -Raw | ConvertFrom-Json }

$script:cfg        = Load-Config

# Schema guard: post-migration config.json (with presetPath, no model/extraArgs) is for the
# Node tray (node/tray.js). This PowerShell launcher still reads the legacy schema and
# would silently spawn `llama-server.exe -m '' ...` against the new shape. Detect and bail.
if (-not $script:cfg.PSObject.Properties['model']) {
    [System.Windows.Forms.MessageBox]::Show(
        "config.json no longer carries 'model' / 'extraArgs' - it has been migrated to models.ini for the Node tray.`r`n`r`nLaunch the Node tray instead:`r`n  cscript //nologo llama-tray.vbs`r`n`r`nOr restore the legacy config.json schema before re-running this script.",
        "llama-tray.ps1: incompatible config.json",
        "OK",
        "Warning"
    ) | Out-Null
    exit 1
}
$script:serverProc = $null
$script:status     = 'stopped'   # stopped | starting | running | stopping
$script:lastHealth = $null

# --- icon generator ----------------------------------------------------------
function New-StatusIcon([string]$state) {
    $bmp = New-Object System.Drawing.Bitmap 32,32
    $g   = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::Transparent)
    $color = switch ($state) {
        'running'  { [System.Drawing.Color]::FromArgb(40,200,80)  }
        'starting' { [System.Drawing.Color]::FromArgb(240,180,30) }
        'stopping' { [System.Drawing.Color]::FromArgb(240,140,30) }
        default    { [System.Drawing.Color]::FromArgb(200,60,60)  }
    }
    $brush = New-Object System.Drawing.SolidBrush $color
    $g.FillEllipse($brush, 2,2,28,28)
    $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(230,20,20,20)), 2
    $g.DrawEllipse($pen, 2,2,28,28)
    $brush.Dispose(); $pen.Dispose(); $g.Dispose()
    $hicon = $bmp.GetHicon()
    $icon  = [System.Drawing.Icon]::FromHandle($hicon)
    ,$icon
}

# --- helpers -----------------------------------------------------------------
function Get-LocalIP {
    try {
        $ip = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
              Where-Object { $_.PrefixOrigin -in 'Dhcp','Manual' -and $_.IPAddress -notlike '169.*' -and $_.IPAddress -ne '127.0.0.1' } |
              Select-Object -First 1 -ExpandProperty IPAddress
        if ($ip) { return $ip }
    } catch {}
    return '127.0.0.1'
}

function Get-CheckHost {
    if ($cfg.host -in '0.0.0.0','::','*') { return '127.0.0.1' } else { return $cfg.host }
}

function Test-Health {
    try {
        $url = "http://$(Get-CheckHost):$($cfg.port)/health"
        $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        return $r.StatusCode -eq 200
    } catch { return $false }
}

function Get-ServerPid {
    if (Test-Path $pidPath) {
        $p = Get-Content $pidPath -ErrorAction SilentlyContinue
        if ($p -and (Get-Process -Id $p -ErrorAction SilentlyContinue)) { return [int]$p }
    }
    return $null
}

function Start-Server {
    if ($script:status -in 'running','starting') { return }
    $script:status = 'starting'
    Update-Ui

    $argList = @(
        '-m', $cfg.model,
        '--host', $cfg.host,
        '--port', $cfg.port
    )
    if ($cfg.mmproj -and (Test-Path $cfg.mmproj)) { $argList += @('--mmproj', $cfg.mmproj) }
    if ($cfg.extraArgs) { $argList += $cfg.extraArgs }

    # Quote args containing spaces/quotes for Arguments string (PS 5.1 compatible)
    $quoted = foreach ($a in $argList) {
        $s = [string]$a
        if ($s -match '[\s"]') { '"' + ($s -replace '"','\"') + '"' } else { $s }
    }
    $argString = $quoted -join ' '

    "=== start $(Get-Date -f s) ===`r`n$($cfg.serverExe) $argString`r`n" |
        Out-File -FilePath $logPath -Encoding utf8 -Append

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName  = $cfg.serverExe
    $psi.Arguments = $argString
    $psi.UseShellExecute        = $false
    $psi.CreateNoWindow         = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError  = $true
    $psi.WorkingDirectory       = Split-Path -Parent $cfg.serverExe

    $proc = [System.Diagnostics.Process]::Start($psi)
    $script:serverProc = $proc
    $proc.Id | Out-File $pidPath -Encoding ascii

    # pipe stdout/stderr to log in background
    Register-ObjectEvent $proc OutputDataReceived -Action {
        if ($EventArgs.Data) { Add-Content -Path $using:logPath -Value $EventArgs.Data }
    } | Out-Null
    Register-ObjectEvent $proc ErrorDataReceived -Action {
        if ($EventArgs.Data) { Add-Content -Path $using:logPath -Value $EventArgs.Data }
    } | Out-Null
    $proc.BeginOutputReadLine(); $proc.BeginErrorReadLine()
}

function Stop-Server {
    if ($script:status -in 'stopped','stopping') { return }
    $script:status = 'stopping'
    Update-Ui

    $targetPid = $null
    if ($script:serverProc -and -not $script:serverProc.HasExited) { $targetPid = $script:serverProc.Id }
    else { $targetPid = Get-ServerPid }

    if ($targetPid) {
        try {
            # kill whole process tree to fully release VRAM
            & taskkill.exe /PID $targetPid /T /F | Out-Null
        } catch { }
    }
    # also sweep by image name in case a stray server is bound to the port
    Get-Process -Name 'llama-server' -ErrorAction SilentlyContinue | ForEach-Object {
        try { $_.Kill() } catch {}
    }
    Remove-Item $pidPath -ErrorAction SilentlyContinue
    $script:serverProc = $null
}

# --- UI ----------------------------------------------------------------------
$ctx = New-Object System.Windows.Forms.ApplicationContext
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = New-StatusIcon 'stopped'
$tray.Visible = $true
$tray.Text = 'llama.cpp: stopped'

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miStatus  = $menu.Items.Add('Status: stopped'); $miStatus.Enabled = $false
[void]$menu.Items.Add('-')
$miStart   = $menu.Items.Add('Start server')
$miStop    = $menu.Items.Add('Stop server')
$miRestart = $menu.Items.Add('Restart')
[void]$menu.Items.Add('-')
$miOpen    = $menu.Items.Add('Open WebUI')
$miLog     = $menu.Items.Add('Open log')
$miCfg     = $menu.Items.Add('Open config')
$miReload  = $menu.Items.Add('Reload config')
[void]$menu.Items.Add('-')
$miExit    = $menu.Items.Add('Exit (stop & quit)')
$tray.ContextMenuStrip = $menu

function Update-Ui {
    $s = $script:status
    $tray.Icon = New-StatusIcon $s
    $bind = if ($cfg.host -in '0.0.0.0','::','*') { "LAN $((Get-LocalIP)):$($cfg.port)" } else { "$($cfg.host):$($cfg.port)" }
    $tray.Text = "llama.cpp: $s ($bind)"
    if ($tray.Text.Length -gt 63) { $tray.Text = $tray.Text.Substring(0,63) }
    $miStatus.Text = "Status: $s"
    $miStart.Enabled = ($s -eq 'stopped')
    $miStop.Enabled  = ($s -in 'running','starting')
    $miRestart.Enabled = ($s -eq 'running')
}

$miStart.Add_Click({ Start-Server; Update-Ui })
$miStop.Add_Click({ Stop-Server; Update-Ui })
$miRestart.Add_Click({
    Stop-Server
    Start-Sleep -Milliseconds 800
    Start-Server
    Update-Ui
})
$miOpen.Add_Click({ Start-Process "http://$(Get-CheckHost):$($cfg.port)" })
$miLog.Add_Click({ if (Test-Path $logPath) { Start-Process notepad.exe $logPath } })
$miCfg.Add_Click({ Start-Process notepad.exe $cfgPath })
$miReload.Add_Click({ $script:cfg = Load-Config; Update-Ui })
$miExit.Add_Click({
    Stop-Server
    $tray.Visible = $false
    $tray.Dispose()
    $ctx.ExitThread()
})
$tray.Add_MouseDoubleClick({ Start-Process "http://$(Get-CheckHost):$($cfg.port)" })

# poll timer
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = [int]($cfg.pollSeconds * 1000)
$timer.Add_Tick({
    $alive = Test-Health
    $procAlive = $script:serverProc -and -not $script:serverProc.HasExited
    switch ($script:status) {
        'starting' { if ($alive) { $script:status = 'running' }
                     elseif (-not $procAlive) { $script:status = 'stopped' } }
        'running'  { if (-not $alive -and -not $procAlive) { $script:status = 'stopped' } }
        'stopping' { if (-not $alive -and -not $procAlive) { $script:status = 'stopped' } }
        'stopped'  { if ($alive) { $script:status = 'running' } }   # external instance
    }
    Update-Ui
})
$timer.Start()

# detect pre-existing external server
if (Test-Health) { $script:status = 'running' }
elseif ($cfg.autoStart) { Start-Server }
Update-Ui

# graceful shutdown on session end
$null = Register-EngineEvent PowerShell.Exiting -Action { try { Stop-Server } catch {} }

[System.Windows.Forms.Application]::Run($ctx)
