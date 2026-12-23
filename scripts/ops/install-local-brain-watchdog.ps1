# Installs (or removes) the Scheduled Task that runs local-brain-watchdog.ps1 at logon and every 10 minutes,
# as the current user, in the user's own session (so the runner window opens on the desktop, minimised).
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\install-local-brain-watchdog.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\install-local-brain-watchdog.ps1 -Uninstall
# Needs no administrator rights. Stores no password (the task runs only while the user is logged on).
param([switch]$Uninstall, [int]$EveryMinutes = 10)
$ErrorActionPreference = 'Stop'
$name = 'Itera Nation local brain watchdog'

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "removed: $name"
  exit 0
}

$script = Join-Path $PSScriptRoot 'local-brain-watchdog.ps1'
if (-not (Test-Path $script)) { throw "missing $script" }
$user = "$env:USERDOMAIN\$env:USERNAME"

$action   = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $script)
$atLogon  = New-ScheduledTaskTrigger -AtLogOn -User $user
$every    = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
$who      = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $name -Action $action -Trigger @($atLogon, $every) -Settings $settings `
  -Principal $who -Description 'Starts scripts\local-brain.cmd again when the local brain trace has no heartbeat for 3 minutes (tickets #1538/#1541).' -Force | Out-Null
Write-Host "installed: $name (at logon and every $EveryMinutes minutes, as $user)"
Write-Host "decisions are logged to $env:TEMP\itera-local-brain-watchdog.log"
Write-Host 'A window stuck at "Terminate batch job (Y/N)?" is left open: close it (or answer Y), never N, or two runners run.'
Write-Host 'The watchdog reads LOCAL_BRAIN_TRACE from the environment only, not from .env.local-brain: set it in both or neither.'
