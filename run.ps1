<#
.SYNOPSIS
    Run script for UnityBundleUnpacker (PowerShell 7 & Windows PowerShell 5.1 compatible).
    Automatically invokes build.ps1 when requested (-Build) or when binaries are not built yet.

.EXAMPLE
    .\run.ps1
    .\run.ps1 -Build
    .\run.ps1 -InputPath "D:\Games\MyGame\AssetBundles"
    .\run.ps1 -DevFrontend
    .\run.ps1 -Mode Cli env
    .\run.ps1 -Mode Cli scan "D:\path\to\bundles"
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    [ValidateSet('App', 'Cli')]
    [string]$Mode = 'App',

    [ValidateSet('Debug', 'Release')]
    [string]$Configuration = 'Release',

    [switch]$Build,
    [switch]$NoBuild,
    [switch]$SkipFrontend,
    [switch]$DevFrontend,

    [string]$InputPath,

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$PassThruArgs
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = $PSScriptRoot
$BuildScript = Join-Path $RepoRoot 'build.ps1'
$FrontendDir = Join-Path $RepoRoot 'frontend'
$AppExe = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.App', 'bin', $Configuration, 'net10.0-windows', 'UnityBundleUnpacker.exe')
$CliExe = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.Cli', 'bin', $Configuration, 'net10.0', 'UnityBundleUnpacker.Cli.exe')

if ($Build.IsPresent -and $NoBuild.IsPresent) {
    throw 'Cannot specify both -Build and -NoBuild at the same time.'
}

if ($DevFrontend.IsPresent -and $Mode -ne 'App') {
    throw '-DevFrontend is only supported when -Mode is App.'
}

$targetExe = if ($Mode -eq 'App') { $AppExe } else { $CliExe }
$needBuild = $Build.IsPresent -or ((-not $NoBuild.IsPresent) -and (-not (Test-Path $targetExe)))

if ($needBuild) {
    $buildParams = @{
        Configuration = $Configuration
        Target        = $Mode
    }
    if ($SkipFrontend.IsPresent -or $DevFrontend.IsPresent -or ($Mode -eq 'Cli')) {
        $buildParams['SkipFrontend'] = $true
    }
    Write-Host "==> Invoking build.ps1 (Target=$Mode, Configuration=$Configuration)" -ForegroundColor Cyan
    & $BuildScript @buildParams
}

if (-not (Test-Path $targetExe)) {
    throw "Target executable not found: $targetExe. Run .\build.ps1 -Target $Mode -Configuration $Configuration first."
}

function Quote-ArgForStartProcess {
    param([string]$Arg)
    if ($Arg -match '[\s"]') {
        return '"' + ($Arg -replace '"', '\"') + '"'
    }
    return $Arg
}

$forwardArgs = @()
if (-not [string]::IsNullOrWhiteSpace($InputPath)) {
    $forwardArgs += $InputPath
}
if ($null -ne $PassThruArgs -and @($PassThruArgs).Count -gt 0) {
    foreach ($a in @($PassThruArgs)) {
        $forwardArgs += [string]$a
    }
}

if ($Mode -eq 'Cli') {
    & $targetExe @forwardArgs
    exit $LASTEXITCODE
}

$quotedAppArgs = @()
foreach ($a in $forwardArgs) {
    $quotedAppArgs += (Quote-ArgForStartProcess -Arg $a)
}

# Desktop App Mode
if ($DevFrontend.IsPresent) {
    $pnpmCmd = Get-Command 'pnpm.cmd' -ErrorAction SilentlyContinue
    if ($null -eq $pnpmCmd) { $pnpmCmd = Get-Command 'pnpm.exe' -ErrorAction SilentlyContinue }
    if ($null -eq $pnpmCmd) { $pnpmCmd = Get-Command 'pnpm' -ErrorAction SilentlyContinue }
    if ($null -eq $pnpmCmd) {
        throw "Required command 'pnpm' was not found in PATH for -DevFrontend."
    }

    $nodeModules = Join-Path $FrontendDir 'node_modules'
    if (-not (Test-Path $nodeModules)) {
        Write-Host '==> Installing frontend dependencies (pnpm install)' -ForegroundColor Cyan
        & $pnpmCmd.Source --dir $FrontendDir install
        if ($LASTEXITCODE -ne 0) {
            throw "pnpm install failed (exit code $LASTEXITCODE)."
        }
    }

    $devPort = 5173
    $devUrl = "http://localhost:$devPort"
    Write-Host "==> Starting Vite dev server at $devUrl" -ForegroundColor Cyan

    $viteProc = Start-Process -FilePath $pnpmCmd.Source -ArgumentList @('--dir', $FrontendDir, 'dev', '--port', "$devPort", '--strictPort') -PassThru -NoNewWindow
    $prevDevUrl = $env:UNPACKER_DEV_URL
    try {
        $ready = $false
        for ($i = 0; $i -lt 40; $i++) {
            if ($viteProc.HasExited) {
                throw "Vite dev server exited unexpectedly (exit code $($viteProc.ExitCode))."
            }
            try {
                $tcp = New-Object System.Net.Sockets.TcpClient
                $tcp.Connect('127.0.0.1', $devPort)
                $tcp.Close()
                $ready = $true
                break
            }
            catch {
                Start-Sleep -Milliseconds 250
            }
        }
        if (-not $ready) {
            throw "Timed out waiting for Vite dev server on $devUrl."
        }

        $env:UNPACKER_DEV_URL = $devUrl
        Write-Host "==> Launching UnityBundleUnpacker (DevFrontend: $devUrl)" -ForegroundColor Green
        if ($quotedAppArgs.Count -gt 0) {
            Start-Process -FilePath $targetExe -ArgumentList $quotedAppArgs -Wait
        }
        else {
            Start-Process -FilePath $targetExe -Wait
        }
    }
    finally {
        $env:UNPACKER_DEV_URL = $prevDevUrl
        if ($null -ne $viteProc -and (-not $viteProc.HasExited)) {
            Write-Host '==> Stopping Vite dev server' -ForegroundColor Yellow
            try {
                Stop-Process -Id $viteProc.Id -Force -ErrorAction SilentlyContinue
            }
            catch {
                # ignore cleanup errors
            }
        }
    }
    return
}

Write-Host "==> Launching $targetExe" -ForegroundColor Green
if ($quotedAppArgs.Count -gt 0) {
    Start-Process -FilePath $targetExe -ArgumentList $quotedAppArgs
}
else {
    Start-Process -FilePath $targetExe
}
