# Local brain watchdog (tickets #1538/#1541): starts scripts\local-brain.cmd again when the runner has stopped.
# The runner writes a heartbeat line to its trace every minute (LOCAL_BRAIN_TRACE, default
# %TEMP%\itera-local-brain-trace.log). A trace untouched for more than 3 minutes, with no local-brain.mjs process
# alive, means the runner is gone: stopped with Ctrl+C (the .cmd loop then waits forever on "Terminate batch job"),
# a closed window, or a crash. Then this script opens local-brain.cmd in a new minimised window.
# It is run by a Scheduled Task at logon and every 10 minutes (install-local-brain-watchdog.ps1).
# It reads no secret, prints no secret, and changes nothing but the two small files named below.
param(
  [int]$StaleMinutes = 3,   # heartbeat older than this: the runner is not writing any more
  [int]$CooldownMinutes = 5 # after a start, wait this long (llama-server may take up to 2 minutes to load)
)
$ErrorActionPreference = 'Stop'

$repo  = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$cmd   = Join-Path $repo 'scripts\local-brain.cmd'
$trace = if ($env:LOCAL_BRAIN_TRACE) { $env:LOCAL_BRAIN_TRACE } else { Join-Path $env:TEMP 'itera-local-brain-trace.log' }
$mark  = Join-Path $env:TEMP 'itera-local-brain-watchdog.last' # when this watchdog last started the runner
$log   = Join-Path $env:TEMP 'itera-local-brain-watchdog.log'  # one line per decision that is not "healthy"

function Note([string]$text) {
  try {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 256KB) { Move-Item -Force $log "$log.1" }
    Add-Content -Path $log -Value ('{0} {1}' -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $text)
  } catch { }
}

if (-not (Test-Path $cmd)) { Note "missing $cmd, nothing started"; exit 1 }

# 1. a fresh heartbeat: the runner is alive
$now = Get-Date
if (Test-Path $trace) {
  $age = ($now - (Get-Item $trace).LastWriteTime).TotalMinutes
  if ($age -le $StaleMinutes) { exit 0 }
} else {
  $age = -1
}

# 2. a runner process still alive (writing nothing yet, or the trace was moved): leave it alone
$alive = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -match 'local-brain\.mjs' })
if ($alive.Count -gt 0) { Note ("trace {0:N1} min old but local-brain.mjs is running (pid {1}), not started" -f $age, $alive[0].ProcessId); exit 0 }

# 3. started by this watchdog a few minutes ago (llama-server may still be loading): wait
if (Test-Path $mark) {
  $since = ($now - (Get-Item $mark).LastWriteTime).TotalMinutes
  if ($since -lt $CooldownMinutes) { Note ("started {0:N1} min ago, waiting" -f $since); exit 0 }
}

# 4. gone: start local-brain.cmd in a new minimised window, from the repository
Start-Process -FilePath $env:ComSpec -ArgumentList '/c', ('"{0}"' -f $cmd) -WorkingDirectory $repo -WindowStyle Minimized
Set-Content -Path $mark -Value $now.ToUniversalTime().ToString('o')
Note ("runner gone (trace {0}), started local-brain.cmd minimised" -f $(if ($age -ge 0) { '{0:N1} min old' -f $age } else { 'missing' }))
exit 0
