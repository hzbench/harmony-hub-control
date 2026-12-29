param(
    [Parameter(Position=0)]
    [string]$Backup,
    [Alias("Host")]
    [string]$HubHost,
    [string]$KeyPath,
    [int]$Port = 22,
    [string]$SshUser = "root",
    [switch]$Apply,
    [switch]$Reboot
)

$ErrorActionPreference = "Stop"
# Both platforms restore the installer's backup ZIP with the same program. Without -Apply it is only checked.
if (-not $Backup) { $Backup = Read-Host "Backup ZIP written by the installer" }
if (-not $HubHost) { $HubHost = Read-Host "Harmony hub IP address" }
if (-not $KeyPath) { $KeyPath = Read-Host "SSH private key path for root login" }
$python = Get-Command py -ErrorAction SilentlyContinue
$prefix = @()
if ($python) { $prefix = @("-3") }
else { $python = Get-Command python -ErrorAction SilentlyContinue }
if (-not $python) { throw "Python 3 is required. Install it, then run this again." }
$arguments = @((Join-Path $PSScriptRoot "restore_backup.py"), $Backup, "--hub-host", $HubHost, "--key-path", $KeyPath, "--port", "$Port", "--ssh-user", $SshUser)
if ($Apply) { $arguments += "--apply" }
if ($Reboot) { $arguments += "--reboot" }
& $python.Source @prefix @arguments
exit $LASTEXITCODE
