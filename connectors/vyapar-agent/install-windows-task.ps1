<#
.SYNOPSIS
  Registers the Noor Marketing Vyapar Connector Agent as a Windows Scheduled Task
  so it starts automatically when the billing PC boots (zero external services needed).
#>
param(
  [string]$TaskName = "NoorMarketing-VyaparConnectorAgent",
  [string]$AgentDir = $PSScriptRoot
)

$ErrorActionPreference = "Stop"

$nodePath = (Get-Command node -ErrorAction Stop).Source
$agentScript = Join-Path $AgentDir "agent.js"
$envFile = Join-Path $AgentDir ".env"

if (-not (Test-Path $agentScript)) {
  throw "agent.js not found at $agentScript"
}
if (-not (Test-Path $envFile)) {
  Write-Warning "No .env file found at $envFile. Copy .env.example to .env and set VYAPAR_CONNECTOR_KEY first."
}

$action = New-ScheduledTaskAction -Execute $nodePath -Argument "`"$agentScript`"" -WorkingDirectory $AgentDir
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Host "Registered Windows Scheduled Task '$TaskName' pointing to $agentScript." -ForegroundColor Green
Write-Host "Start immediately with: Start-ScheduledTask -TaskName '$TaskName'" -ForegroundColor Cyan
