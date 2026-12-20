<#
.SYNOPSIS
    Build script for UnityBundleUnpacker (PowerShell 7 & Windows PowerShell 5.1 compatible).

.EXAMPLE
    .\build.ps1
    .\build.ps1 -Configuration Debug -Target App -SkipFrontend
    .\build.ps1 -Clean -Test
#>
[CmdletBinding()]
param(
    [ValidateSet('Debug', 'Release')]
    [string]$Configuration = 'Release',

    [ValidateSet('All', 'App', 'Cli', 'Core', 'Frontend')]
    [string]$Target = 'All',

    [string]$Version = '',
    [switch]$SkipFrontend,
    [switch]$InstallFrontendDeps,
    [switch]$Clean,
    [switch]$Test
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = $PSScriptRoot
$FrontendDir = Join-Path $RepoRoot 'frontend'
$WebUiDir = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.App', 'WebUI')
$SlnPath = Join-Path $RepoRoot 'UnityBundleUnpacker.slnx'
$AppProj = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.App', 'Unpacker.App.csproj')
$CliProj = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.Cli', 'Unpacker.Cli.csproj')
$CoreProj = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.Core', 'Unpacker.Core.csproj')
$TestProj = [System.IO.Path]::Combine($RepoRoot, 'tests', 'Unpacker.Core.Tests', 'Unpacker.Core.Tests.csproj')
$PyTestsDir = [System.IO.Path]::Combine($RepoRoot, 'python', 'tests')

function Write-Step {
    param([string]$Message)
    Write-Host ''
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Resolve-Tool {
    param(
        [string[]]$Names,
        [string]$Hint
    )
    foreach ($n in $Names) {
        $cmd = Get-Command $n -ErrorAction SilentlyContinue
        if ($null -ne $cmd) {
            return $cmd.Source
        }
    }
    throw "Required command '$($Names[0])' was not found in PATH. $Hint"
}

function Invoke-Native {
    param(
        [string]$FilePath,
        [string[]]$Arguments
    )
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed (exit code $LASTEXITCODE): $FilePath $($Arguments -join ' ')"
    }
}

function Resolve-BuildVersion {
    param([string]$Explicit, [string]$Root)
    if (-not [string]::IsNullOrWhiteSpace($Explicit)) {
        return ($Explicit.Trim() -replace '^v', '')
    }
    $gitCmd = Get-Command 'git' -ErrorAction SilentlyContinue
    if ($null -ne $gitCmd) {
        try {
            $tag = (& $gitCmd.Source -C $Root describe --tags --abbrev=0 2>$null | Select-Object -First 1)
            if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($tag)) {
                return ($tag.Trim() -replace '^v', '')
            }
        } catch {}
    }
    return '0.0.0-dev'
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$ResolvedVersion = Resolve-BuildVersion -Explicit $Version -Root $RepoRoot
Write-Host "UnityBundleUnpacker Build | Version=$ResolvedVersion | Target=$Target | Configuration=$Configuration | PS=$($PSVersionTable.PSVersion)" -ForegroundColor Green

$needDotnet = ($Target -ne 'Frontend') -or $Test.IsPresent
$needFrontend = (-not $SkipFrontend.IsPresent) -and ($Target -in @('All', 'App', 'Frontend'))

$dotnetExe = $null
if ($needDotnet) {
    $dotnetExe = Resolve-Tool -Names @('dotnet.exe', 'dotnet') -Hint 'Install .NET 10 SDK from https://dotnet.microsoft.com/download'
}

$pnpmExe = $null
if ($needFrontend) {
    $pnpmExe = Resolve-Tool -Names @('pnpm.cmd', 'pnpm.exe', 'pnpm') -Hint 'Install pnpm (e.g. corepack enable or npm i -g pnpm).'
}

if ($Clean.IsPresent) {
    Write-Step 'Cleaning build artifacts'
    if ($null -ne $dotnetExe) {
        Invoke-Native -FilePath $dotnetExe -Arguments @('clean', $SlnPath, '-c', $Configuration, '--nologo', '-v', 'minimal')
    }
    if ($needFrontend -and (Test-Path $WebUiDir)) {
        Remove-Item -Path $WebUiDir -Recurse -Force
        Write-Host "Removed $WebUiDir"
    }
}

if ($needFrontend) {
    $nodeModules = Join-Path $FrontendDir 'node_modules'
    if ($InstallFrontendDeps.IsPresent -or (-not (Test-Path $nodeModules))) {
        Write-Step 'Installing frontend dependencies (pnpm install)'
        Invoke-Native -FilePath $pnpmExe -Arguments @('--dir', $FrontendDir, 'install')
    }

    Write-Step 'Building frontend (TypeScript check + Vite production bundle)'
    Invoke-Native -FilePath $pnpmExe -Arguments @('--dir', $FrontendDir, 'build')
}

if ($Target -ne 'Frontend') {
    $projectToBuild = switch ($Target) {
        'All'  { $SlnPath }
        'App'  { $AppProj }
        'Cli'  { $CliProj }
        'Core' { $CoreProj }
    }

    Write-Step "Building .NET ($Target, $Configuration, v$ResolvedVersion)"
    Invoke-Native -FilePath $dotnetExe -Arguments @('build', $projectToBuild, '-c', $Configuration, "-p:Version=$ResolvedVersion", '--nologo')
}

if ($Test.IsPresent) {
    Write-Step 'Running C# unit tests'
    Invoke-Native -FilePath $dotnetExe -Arguments @('test', $TestProj, '-c', $Configuration, '--nologo')

    $pyCmd = Get-Command 'python' -ErrorAction SilentlyContinue
    if ($null -ne $pyCmd -and (Test-Path $PyTestsDir)) {
        Write-Step 'Running Python worker unit tests'
        Invoke-Native -FilePath $pyCmd.Source -Arguments @('-m', 'unittest', 'discover', '-s', $PyTestsDir, '-v')
    }
    else {
        Write-Warning 'Python not found in PATH; skipped Python worker unit tests.'
    }
}

$sw.Stop()
$elapsed = [Math]::Round($sw.Elapsed.TotalSeconds, 2)
Write-Host ''
Write-Host "Build succeeded in ${elapsed}s." -ForegroundColor Green

if ($Target -in @('All', 'App')) {
    $appExe = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.App', 'bin', $Configuration, 'net10.0-windows', 'UnityBundleUnpacker.exe')
    if (Test-Path $appExe) {
        Write-Host "  App: $appExe"
    }
}
if ($Target -in @('All', 'Cli')) {
    $cliExe = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.Cli', 'bin', $Configuration, 'net10.0', 'ubuc.exe')
    if (Test-Path $cliExe) {
        Write-Host "  CLI: $cliExe"
    }
}
