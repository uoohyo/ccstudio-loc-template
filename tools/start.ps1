param([int]$WaitPid = 0)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'bootstrap.json') -Raw -Encoding UTF8 | ConvertFrom-Json
function Quote-Argument([string]$Value) {
    return '"' + [regex]::Replace([regex]::Replace($Value, '(\\*)"', '$1$1\"'), '(\\+)$', '$1$1') + '"'
}
$launcher = Join-Path $config.extensionRoot 'tools\launch.mjs'
if (-not $config.enabled -or -not (Test-Path -LiteralPath $launcher)) {
    $normal = New-Object System.Diagnostics.ProcessStartInfo
    $normal.FileName = $config.ccs
    $normal.Arguments = Quote-Argument $config.workspace
    $normal.UseShellExecute = $false
    $normal.EnvironmentVariables['THEIA_CONFIG_DIR'] = $config.configDir
    $normal.EnvironmentVariables['THEIA_CACHE_ROOT_DIR'] = $config.cacheRoot
    $normal.EnvironmentVariables.Remove('CCSTUDIO_LOC_MANAGED')
    $normal.EnvironmentVariables.Remove('CCSTUDIO_LOC_ROOT')
    $normal.EnvironmentVariables.Remove('CCSTUDIO_LOC_OWNER')
    $normal.EnvironmentVariables.Remove('CCSTUDIO_LOC_SESSION')
    $normal.EnvironmentVariables.Remove('THEIA_PARENT_PID')
    $normal.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')
    [System.Diagnostics.Process]::Start($normal) | Out-Null
    exit
}
$arguments = @((Join-Path $config.extensionRoot 'tools\bootstrap.cjs'), (Join-Path $PSScriptRoot 'bootstrap.json'), "$WaitPid")
$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = $config.node
$info.Arguments = ($arguments | ForEach-Object { Quote-Argument $_ }) -join ' '
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.EnvironmentVariables.Remove('THEIA_PARENT_PID')
$info.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')
[System.Diagnostics.Process]::Start($info) | Out-Null
