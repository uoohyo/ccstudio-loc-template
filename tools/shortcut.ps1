param(
    [Parameter(Mandatory=$true)][string]$Storage,
    [string]$Destination = [Environment]::GetFolderPath('Desktop'),
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath (Join-Path $Storage 'bootstrap.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $config.shortcutName -or [IO.Path]::GetFileName($config.shortcutName) -ne $config.shortcutName) { throw 'Invalid language shortcut name.' }
$shortcutPath = Join-Path $Destination $config.shortcutName
$script = Join-Path $Storage 'start.ps1'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $script + '"'
if (Test-Path -LiteralPath $shortcutPath) {
    if ($shortcut.Arguments -ne $arguments) { throw 'A different shortcut already uses this name; it was preserved.' }
}
if ($Remove) {
    if (Test-Path -LiteralPath $shortcutPath) { Remove-Item -LiteralPath $shortcutPath }
} else {
    $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $shortcut.Arguments = $arguments
    $shortcut.WorkingDirectory = Split-Path $config.ccs
    $shortcut.IconLocation = $config.ccs + ',0'
    $shortcut.Description = 'CCStudio IDE with community language support'
    $shortcut.Save()
}
@{ shortcut = $shortcutPath; removed = [bool]$Remove } | ConvertTo-Json -Compress
