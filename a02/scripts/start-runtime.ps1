$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Write-Step([string]$Message) {
    Write-Host ''
    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $Message" -ForegroundColor Cyan
}

function Get-RunningBotProcess([string]$ScriptPath) {
    $normalized = [System.IO.Path]::GetFullPath($ScriptPath)
    return Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
        $_.CommandLine -and $_.CommandLine.IndexOf($normalized, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
    } | Select-Object -First 1
}

function Start-BotProcess([string]$Label, [string]$RelativeScript) {
    $scriptPath = [System.IO.Path]::GetFullPath((Join-Path $root $RelativeScript))
    $existing = Get-RunningBotProcess $scriptPath
    if ($existing) {
        Write-Host "$Label : BEREITS AKTIV (PID $($existing.ProcessId))" -ForegroundColor Green
        return [pscustomobject]@{ Label = $Label; ProcessId = [int]$existing.ProcessId; Existing = $true }
    }
    $process = Start-Process -FilePath $node.Source -ArgumentList ('"{0}"' -f $scriptPath) -WorkingDirectory $root -PassThru
    Start-Sleep -Seconds 2
    if (-not (Get-Process -Id $process.Id -ErrorAction SilentlyContinue)) {
        throw "$Label konnte nicht gestartet werden. Bitte das zugehoerige Konsolenfenster pruefen."
    }
    Write-Host "$Label : GESTARTET (PID $($process.Id))" -ForegroundColor Green
    return [pscustomobject]@{ Label = $Label; ProcessId = [int]$process.Id; Existing = $false }
}

try {
    Write-Host ''
    Write-Host '============================================' -ForegroundColor DarkCyan
    Write-Host '  SNIPERBOT A02 - ONE CLICK START' -ForegroundColor White
    Write-Host '  BETRIEBSMODUS: PAPER_ONLY' -ForegroundColor Yellow
    Write-Host '============================================' -ForegroundColor DarkCyan

    Write-Step 'Pruefe Node.js und npm'
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $node) { throw 'Node.js wurde nicht gefunden. Bitte Node.js 22 oder neuer installieren.' }
    $nodeVersion = (& $node.Source --version).Trim()
    $nodeMajor = [int]($nodeVersion.TrimStart('v').Split('.')[0])
    if ($nodeMajor -lt 22) { throw "Node.js 22 oder neuer erforderlich. Gefunden: $nodeVersion" }
    Write-Host "Node.js $nodeVersion gefunden." -ForegroundColor Green
    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npm) { throw 'npm.cmd wurde nicht gefunden. Node.js-Installation pruefen.' }

    Write-Step 'Pruefe GitHub-Anmeldung'
    if ([string]::IsNullOrWhiteSpace($env:A02_GITHUB_TOKEN)) {
        $gh = Get-Command gh.exe -ErrorAction SilentlyContinue
        if (-not $gh) { throw 'GitHub CLI fehlt und A02_GITHUB_TOKEN ist nicht gesetzt. GitHub CLI installieren und einmalig gh auth login ausfuehren.' }
        $token = (& $gh.Source auth token 2>$null | Select-Object -First 1)
        if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($token)) {
            throw 'GitHub-Anmeldung fehlt. Einmalig in PowerShell gh auth login ausfuehren.'
        }
        $env:A02_GITHUB_TOKEN = $token.Trim()
    }
    Write-Host 'GitHub-Zugang vorhanden. Token wird nicht angezeigt.' -ForegroundColor Green

    Write-Step 'Fuehre Offline-Tests aus'
    & $npm.Source test
    if ($LASTEXITCODE -ne 0) { throw "Offline-Tests fehlgeschlagen (Exitcode $LASTEXITCODE). Runtime wird nicht gestartet." }
    Write-Host 'Offline-Tests: BESTANDEN' -ForegroundColor Green

    Write-Step 'Starte bzw. erkenne die Runtime-Prozesse'
    $started = @()
    $started += Start-BotProcess 'Collector' 'src/runtime/collector-process.mjs'
    $started += Start-BotProcess 'Paper Engine' 'src/runtime/engine-process.mjs'
    $started += Start-BotProcess 'Dashboard' 'src/runtime/dashboard-server.mjs'

    $config = Get-Content (Join-Path $root 'config/defaults.json') -Raw | ConvertFrom-Json
    $port = [int]$config.runtime.dashboard_port
    $url = "http://127.0.0.1:$port/"
    Write-Step 'Pruefe Dashboard-Erreichbarkeit'
    $ready = $false
    for ($attempt = 1; $attempt -le 15; $attempt++) {
        try {
            $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200) { $ready = $true; break }
        } catch { Start-Sleep -Seconds 1 }
    }
    if (-not $ready) { throw "Dashboard ist unter $url nicht erreichbar. Bitte das Dashboard-Konsolenfenster pruefen." }

    Write-Host ''
    Write-Host '============================================' -ForegroundColor Green
    Write-Host '  SNIPERBOT A02 ERFOLGREICH GESTARTET' -ForegroundColor Green
    Write-Host '============================================' -ForegroundColor Green
    foreach ($item in $started) { Write-Host ("{0}: RUNNING (PID {1})" -f $item.Label, $item.ProcessId) -ForegroundColor Green }
    Write-Host "Dashboard: $url" -ForegroundColor Cyan
    Write-Host 'Modus: PAPER_ONLY - keine Echtgeldorders, keine Wallets, keine Transaktionen.' -ForegroundColor Yellow
    Start-Process $url
    Write-Host ''
    Write-Host 'Die drei Prozessfenster bleiben geoeffnet. Zum Beenden jeweils das passende Fenster schliessen (Collector, Paper Engine, Dashboard).'
}
catch {
    Write-Host ''
    Write-Host "STARTFEHLER: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
finally {
    Write-Host ''
    Read-Host 'Enter druecken, um dieses Startfenster zu schliessen'
}
