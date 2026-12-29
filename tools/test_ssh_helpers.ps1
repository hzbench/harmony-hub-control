# powershell -NoProfile -File tools/test_ssh_helpers.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
function Assert($Condition, $Message) { if (-not $Condition) { throw $Message } }
foreach ($file in Get-ChildItem $root -Filter "*.ps1") {
    $tokens = $null
    $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
    Assert ($errors.Count -eq 0) "Syntax error in $file"
}
. (Join-Path $root "ssh_helpers.ps1")
$NoPrompt = $true
Assert ((Prompt-IfMissing "value" "label" -Required) -eq "value") "Prompt changed provided value"
Assert ((Prompt-IfMissing "" "optional") -eq "") "Optional prompt"
$failed = $false
try { Prompt-IfMissing "" "required" -Required } catch { $failed = $true }
Assert $failed "Required prompt did not fail"
Assert ((Quote-ProcessArg "a b") -eq '"a b"') "Space quoting"
Assert ((Quote-ProcessArg 'a"b') -eq '"a\"b"') "Quote escaping"
Assert ((Quote-ProcessArg "C:\a b\") -eq '"C:\a b\\"') "Trailing slash escaping"
$Port = 2222
$KeyPath = "C:\key with spaces"
$SshUser = "root"
$HubHost = "192.0.2.1"
Assert ((Get-SshArgs)[-1] -eq "root@192.0.2.1") "SSH target"
$quoted = "'" + "it's".Replace("'", ("'" + '"' + "'" + '"' + "'")) + "'"
Assert ((Remote-Quote "it's") -eq $quoted) "Remote single quote escaping"

Write-Host "PowerShell syntax, prompts, SSH quoting checks passed"
