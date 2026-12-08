$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$mutex = $null
$held = $false
$awake = $false
$exitCode = 1

function Remove-AbandonedA02Lock([string]$file) {
    if (-not [IO.File]::Exists($file)) { return }
    $stream = $null
    try {
        $stream = [IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
        if ($stream.Length -lt 2 -or $stream.Length -gt 1024) { return }
        $reader = [IO.StreamReader]::new($stream)
        $owner = $reader.ReadToEnd() | ConvertFrom-Json
        $ownerPid = 0
        $created = [datetimeoffset]::MinValue
        if ($owner.host -ine $env:COMPUTERNAME -or
            -not [int]::TryParse([string]$owner.pid,[ref]$ownerPid) -or $ownerPid -le 0) { return }
        if ($owner.created_at -is [datetime] -and $owner.created_at.Kind -eq [DateTimeKind]::Utc) {
            $created = [datetimeoffset]$owner.created_at
        } elseif ($owner.created_at -isnot [string] -or
            -not [datetimeoffset]::TryParseExact($owner.created_at,"yyyy-MM-dd'T'HH:mm:ss.fff'Z'",
                [Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::AssumeUniversal,[ref]$created)) { return }
        if (([datetimeoffset]::UtcNow - $created).TotalSeconds -lt 5) { return }
        $process = Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $ownerPid)
        if ($process -and $process.CreationDate.ToUniversalTime() -le $created.UtcDateTime.AddSeconds(2)) { return }
        $stream.Dispose()
        $stream = $null
        [IO.File]::Delete($file)
        Write-Host ('Verwaiste A02-Sperre entfernt: ' + [IO.Path]::GetFileName($file))
    } catch {
        Write-Host ('A02-Sperre blieb bestehen: ' + [IO.Path]::GetFileName($file)) -ForegroundColor Yellow
    } finally {
        if ($stream) { $stream.Dispose() }
    }
}

if ($env:A02_CI_STARTUP_CHECK -ceq '1') {
    $config = Get-Content -LiteralPath (Join-Path $root 'config/defaults.json') -Raw | ConvertFrom-Json
    if ($config.mode -cne 'PAPER_ONLY' -or $config.runtime.research_protocol -cne 'COIN_REVIEW_V1' -or
        $config.runtime.integration_stage -cne 'SHADOW_ONLY' -or $config.runtime.coin_review_dispatch_approved -ne $true) {
        throw 'Falsches 5x2-Profil im Windows-Paket.'
    }
    $npmCheck = Get-Command npm.cmd -ErrorAction Stop
    & $npmCheck.Source test
    exit $LASTEXITCODE
}

try {
    Write-Host 'SNIPERBOT A02 | EIN START | PAPER_ONLY' -ForegroundColor Cyan
    $mutex = [System.Threading.Mutex]::new($false, 'Local\SniperbotA02-OneStart')
    try { $held = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $held = $true }
    if (-not $held) { throw 'A02 ist bereits gestartet. Keine zweite Instanz.' }
    $pattern = '(?i)(?:^|[\\/\s"])(?:collector-process|engine-process|dashboard-server|research-v2-pilot|research-v3-pilot|coin-review-process|dot1-pilot|strategy-preview-process|strategy-paper-process|pool-event-process|supervisor)\.mjs(?:$|[\s"])'
    $old = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine -match $pattern })
    if ($old.Count -gt 0) {
        throw ('A02-Prozesse laufen bereits (PID ' + (($old | ForEach-Object {$_.ProcessId}) -join ', ') + '). Alte Instanz kontrolliert beenden. Kein automatisches Toeten fremder Prozesse.')
    }
    $node = Get-Command node.exe -ErrorAction Stop
    $version = (& $node.Source --version).Trim()
    if ($LASTEXITCODE -ne 0 -or [int]($version.TrimStart('v').Split('.')[0]) -lt 22) { throw 'Node.js 22 oder neuer erforderlich.' }
    $npm = Get-Command npm.cmd -ErrorAction Stop
    if ([string]::IsNullOrWhiteSpace($env:A02_GITHUB_TOKEN)) {
        $gh = Get-Command gh.exe -ErrorAction Stop
        $token = (& $gh.Source auth token 2>$null | Select-Object -First 1)
        if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($token)) { throw 'GitHub-Anmeldung fehlt: gh auth login' }
        $env:A02_GITHUB_TOKEN = $token.Trim()
    }
    $cfg = Get-Content -LiteralPath (Join-Path $root 'config/defaults.json') -Raw | ConvertFrom-Json
    if ($cfg.mode -ne 'PAPER_ONLY' -or $cfg.runtime.data_directory -ne '.a02-data') { throw 'PAPER_ONLY / Datenverzeichnis ungueltig.' }
    $data = Join-Path $root '.a02-data'
    $saved = Join-Path $data 'coordination/research-poll-v2-state.json'
    if ($cfg.runtime.research_protocol -eq 'COIN_REVIEW_V1') {
        Write-Host '5x2-Testmodus: Dot-Empfehlungen im Dashboard, keine neuen Buchungen durch diese Empfehlungen.' -ForegroundColor Cyan
    } elseif (-not (Test-Path -LiteralPath $saved -PathType Leaf)) {
        Write-Host 'Kein vorhandener Poll-Zustand gefunden. Bei Upgrade: zuerst alten vollstaendigen .a02-data-Ordner kopieren.' -ForegroundColor Yellow
        $answer = Read-Host 'Nur bei bewusster Neuinstallation ohne offenen Altauftrag NEU eingeben (sonst abbrechen)'
        if ($answer -cne 'NEU') { throw 'Start abgebrochen, Daten bleiben unveraendert.' }
    }
    $status = Join-Path $data 'status'
    New-Item -ItemType Directory -Force -Path $status | Out-Null
    Remove-AbandonedA02Lock (Join-Path $data 'index/index.lock')
    Remove-AbandonedA02Lock (Join-Path $data 'locks/strategy-paper-worker.lock')
    $inputs = @(Get-ChildItem -LiteralPath (Join-Path $root 'src'),(Join-Path $root 'scripts'),(Join-Path $root 'tests'),(Join-Path $root 'config'),(Join-Path $root 'schemas'),(Join-Path $root 'dashboard'),(Join-Path $root 'research'),(Join-Path $root 'prompts') -File -Recurse)
    $inputs += Get-Item -LiteralPath (Join-Path $root 'package.json'),(Join-Path $root 'package-lock.json'),(Join-Path $root 'START.bat'),(Join-Path $root 'STOP.cmd')
    $parts = @($version)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        foreach ($f in ($inputs | Sort-Object FullName)) {
            $relative = $f.FullName.Substring($root.Length + 1)
            $stream = [IO.File]::OpenRead($f.FullName)
            try { $fileHash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') }
            finally { $stream.Dispose() }
            $parts += $relative + ':' + $fileHash
        }
        $fingerprint = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($parts -join '|')))).Replace('-','')
    } finally { $sha.Dispose() }
    $stamp = Join-Path $status 'startup-tests.json'
    $cached = $false
    if (Test-Path -LiteralPath $stamp) {
        try {
            $s = Get-Content -LiteralPath $stamp -Raw | ConvertFrom-Json
            $cached = ($s.fingerprint -ceq $fingerprint -and $s.status -ceq 'PASS')
        } catch { $cached = $false }
    }
    if (-not $cached) {
        Write-Host 'Neue/geaenderte Version: einmalige Offline-Tests.'
        & $npm.Source test
        if ($LASTEXITCODE -ne 0) { throw 'Offline-Tests fehlgeschlagen. Kein Start.' }
        @{fingerprint=$fingerprint;status='PASS';tested_at=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath $stamp -Encoding UTF8
    } else { Write-Host 'Offline-Tests dieser unveraenderten Version bereits bestanden.' -ForegroundColor Green }
    try {
        Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class A02Awake { [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags); }'
        $awake = ([A02Awake]::SetThreadExecutionState([uint32]2147483649) -ne 0)
    } catch { $awake = $false }
    if (-not $awake) { Write-Host 'Hinweis: Standby-Schutz nicht verfuegbar. Windows-Energieoptionen pruefen.' -ForegroundColor Yellow }
    Write-Host 'Sechs Prozesse, ein Supervisor, ein Dashboard. Ctrl+C zum kontrollierten Beenden.' -ForegroundColor Green
    & $node.Source (Join-Path $root 'src/runtime/supervisor.mjs')
    $exitCode = $LASTEXITCODE
} catch {
    Write-Host ('STARTFEHLER: ' + $_.Exception.Message) -ForegroundColor Red
    $exitCode = 1
} finally {
    if ($awake) { try { [void][A02Awake]::SetThreadExecutionState([uint32]2147483648) } catch {} }
    if ($held) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
    Remove-Item Env:A02_GITHUB_TOKEN -ErrorAction SilentlyContinue
}
exit $exitCode
