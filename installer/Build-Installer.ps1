<#
.SYNOPSIS
    Compiles a Windows Setup .exe using Inno Setup 6 (PS7 & PS5.1 compatible).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$SourceDir,

    [Parameter(Mandatory = $true)]
    [string]$OutputDir,

    [Parameter(Mandatory = $true)]
    [string]$OutputBaseFilename,

    [string]$AppVersion = '0.0.0-dev',
    [string]$VariantLabel = 'Full Self-Contained',
    [string]$CompilerPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Resolve-Iscc {
    param([string]$Explicit)
    if (-not [string]::IsNullOrWhiteSpace($Explicit) -and (Test-Path $Explicit)) {
        return $Explicit
    }
    $cmd = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
    if ($null -ne $cmd) { return $cmd.Source }

    $candidates = @(
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    )
    foreach ($c in $candidates) {
        if (-not [string]::IsNullOrWhiteSpace($c) -and (Test-Path $c)) {
            return $c
        }
    }
    return $null
}

$iscc = Resolve-Iscc -Explicit $CompilerPath
if ($null -eq $iscc) {
    throw 'Inno Setup 6 compiler (ISCC.exe) was not found. Install Inno Setup 6 or pass -CompilerPath.'
}

$issPath = Join-Path $PSScriptRoot 'UnityBundleUnpacker.iss'
$resolvedSource = (Resolve-Path $SourceDir).Path
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$resolvedOutput = (Resolve-Path $OutputDir).Path

$argsList = @(
    "/DAppVersion=$AppVersion",
    "/DSourceDir=$resolvedSource",
    "/DOutputDir=$resolvedOutput",
    "/DOutputBaseFilename=$OutputBaseFilename",
    "/DVariantLabel=$VariantLabel",
    $issPath
)

& $iscc @argsList
if ($LASTEXITCODE -ne 0) {
    throw "ISCC failed with exit code $LASTEXITCODE."
}
