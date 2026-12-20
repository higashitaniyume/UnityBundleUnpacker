<#
.SYNOPSIS
    Release packager for UnityBundleUnpacker (PowerShell 7 & Windows PowerShell 5.1 compatible).
    Produces 4 standard release packages (all include both Desktop App and CLI):
      1. UnityBundleUnpacker-v<ver>-win-x64-full.zip            (.NET 10 + Embedded Python + UnityPy/Pillow + vgmstream)
      2. UnityBundleUnpacker-v<ver>-win-x64-full-setup.exe      (Inno Setup installer from identical full staging dir)
      3. UnityBundleUnpacker-v<ver>-win-x64-framework.zip       (Framework-dependent App + CLI + vgmstream)
      4. UnityBundleUnpacker-v<ver>-win-x64-framework-setup.exe (Inno Setup installer from identical framework staging dir)
      + SHA256SUMS.txt
#>
[CmdletBinding()]
param(
    [string]$Version = '',
    [string]$PythonEmbedVersion = '3.12.10',
    [string]$PipIndexUrl = '',
    [string]$InnoCompilerPath = '',
    [switch]$SkipFrontend,
    [switch]$SkipTests,
    [switch]$SkipInstaller,
    [switch]$RequireInstaller
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$DistRoot = Join-Path $RepoRoot 'dist'
$StageRoot = Join-Path $DistRoot '_stage'
$ToolsRoot = Join-Path $RepoRoot 'tools'
$VgmDir = Join-Path $ToolsRoot 'vgmstream'
$VgmExe = Join-Path $VgmDir 'vgmstream-cli.exe'
$PyEmbedCacheDir = Join-Path $ToolsRoot 'python-embed'
$PyEmbedZip = Join-Path $PyEmbedCacheDir "python-$PythonEmbedVersion-embed-amd64.zip"
$AppProj = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.App', 'Unpacker.App.csproj')
$CliProj = [System.IO.Path]::Combine($RepoRoot, 'src', 'Unpacker.Cli', 'Unpacker.Cli.csproj')
$TestProj = [System.IO.Path]::Combine($RepoRoot, 'tests', 'Unpacker.Core.Tests', 'Unpacker.Core.Tests.csproj')
$InstallerScript = [System.IO.Path]::Combine($RepoRoot, 'installer', 'Build-Installer.ps1')

function Resolve-Tool {
    param([string[]]$Names, [string]$Hint)
    foreach ($n in $Names) {
        $cmd = Get-Command $n -ErrorAction SilentlyContinue
        if ($null -ne $cmd) { return $cmd.Source }
    }
    throw "Required tool '$($Names[0])' not found in PATH. $Hint"
}

function Invoke-Native {
    param([string]$FilePath, [string[]]$Arguments)
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed (exit=$LASTEXITCODE): $FilePath $($Arguments -join ' ')"
    }
}

function Find-Iscc {
    param([string]$Explicit)
    if (-not [string]::IsNullOrWhiteSpace($Explicit) -and (Test-Path $Explicit)) { return $Explicit }
    $cmd = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
    if ($null -ne $cmd) { return $cmd.Source }
    foreach ($c in @(
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    )) {
        if (-not [string]::IsNullOrWhiteSpace($c) -and (Test-Path $c)) { return $c }
    }
    return $null
}

function Copy-MissingFiles {
    param([string]$FromDir, [string]$ToDir)
    $fromFull = (Resolve-Path $FromDir).Path.TrimEnd('\', '/')
    $files = Get-ChildItem -Path $fromFull -Recurse -File
    foreach ($f in $files) {
        $rel = $f.FullName.Substring($fromFull.Length).TrimStart('\', '/')
        $dst = Join-Path $ToDir $rel
        if (-not (Test-Path $dst)) {
            $parent = Split-Path $dst -Parent
            if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
            Copy-Item -Path $f.FullName -Destination $dst -Force
        }
    }
}

function Copy-CommonExtras {
    param([string]$TargetDir)
    Copy-Item (Join-Path $RepoRoot 'LICENSE') $TargetDir -Force
    Copy-Item (Join-Path $RepoRoot 'THIRD_PARTY_NOTICES.txt') $TargetDir -Force
    Copy-Item (Join-Path $RepoRoot 'README.md') $TargetDir -Force
}

function Compress-StageDir {
    param([string]$SourceDir, [string]$ZipName)
    $zipPath = Join-Path $DistRoot $ZipName
    if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
    Compress-Archive -Path (Join-Path $SourceDir '*') -DestinationPath $zipPath -CompressionLevel Optimal
    $mb = [math]::Round((Get-Item $zipPath).Length / 1MB, 2)
    Write-Host "  Created $ZipName ($mb MB)" -ForegroundColor Green
    return $zipPath
}

function Install-EmbeddedPython {
    param([string]$TargetStageDir, [string]$PyExe)
    $runtimePyDir = [System.IO.Path]::Combine($TargetStageDir, 'runtime', 'python')
    New-Item -ItemType Directory -Force -Path $runtimePyDir | Out-Null

    if (-not (Test-Path $PyEmbedZip)) {
        New-Item -ItemType Directory -Force -Path $PyEmbedCacheDir | Out-Null
        $url = "https://www.python.org/ftp/python/$PythonEmbedVersion/python-$PythonEmbedVersion-embed-amd64.zip"
        Write-Host "  Downloading official Python $PythonEmbedVersion embeddable package..." -ForegroundColor Yellow
        Invoke-WebRequest -Uri $url -OutFile $PyEmbedZip -TimeoutSec 120
    }
    else {
        Write-Host "  Using cached Python embeddable package: $PyEmbedZip" -ForegroundColor Green
    }

    Expand-Archive -Path $PyEmbedZip -DestinationPath $runtimePyDir -Force

    # Enable site-packages & bundled python/ worker directory in python312._pth
    $pthFile = Get-ChildItem -Path $runtimePyDir -Filter 'python*._pth' | Select-Object -First 1
    if ($null -eq $pthFile) { throw "No python*._pth file found in $runtimePyDir" }
    $zipLib = (Get-ChildItem -Path $runtimePyDir -Filter 'python*.zip' | Select-Object -First 1).Name
    $pthContent = @(
        $zipLib
        '.'
        'Lib\site-packages'
        '..\..\python'
        ''
        'import site'
    ) -join "`r`n"
    [System.IO.File]::WriteAllText($pthFile.FullName, $pthContent + "`r`n", (New-Object System.Text.UTF8Encoding($false)))

    # Install pre-built win_amd64 wheels into runtime\python\Lib\site-packages
    $sitePackages = [System.IO.Path]::Combine($runtimePyDir, 'Lib', 'site-packages')
    New-Item -ItemType Directory -Force -Path $sitePackages | Out-Null

    $pyMinorParts = $PythonEmbedVersion.Split('.')
    $pyMajorMinor = "$($pyMinorParts[0]).$($pyMinorParts[1])"
    $hostPyVer = (& $PyExe -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')").Trim()
    $reqPath = [System.IO.Path]::Combine($RepoRoot, 'python', 'requirements.txt')

    $pipArgs = @(
        '-m', 'pip', 'install',
        '--target', $sitePackages,
        '--no-compile',
        '-r', $reqPath
    )
    if ($hostPyVer -ne $pyMajorMinor) {
        $pipArgs += @('--python-version', $pyMajorMinor, '--platform', 'win_amd64', '--implementation', 'cp', '--only-binary=:all:')
    }
    if (-not [string]::IsNullOrWhiteSpace($PipIndexUrl)) {
        $pipArgs += @('-i', $PipIndexUrl)
    }

    Write-Host "  Installing UnityPy + Pillow into embedded Python ($pyMajorMinor win_amd64, host=$hostPyVer)..." -ForegroundColor Yellow
    Invoke-Native -FilePath $PyExe -Arguments $pipArgs

    # Strip __pycache__ folders to keep archive lean
    Get-ChildItem -Path $runtimePyDir -Directory -Recurse -Filter '__pycache__' -ErrorAction SilentlyContinue |
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

    # Smoke-test embedded Python imports + worker handshake
    $embeddedPyExe = Join-Path $runtimePyDir 'python.exe'
    $probeOut = & $embeddedPyExe -c "import UnityPy, PIL; print(f'UnityPy={UnityPy.__version__},PIL={PIL.__version__}')"
    if ($LASTEXITCODE -ne 0) { throw 'Embedded Python import smoke test failed.' }
    Write-Host "  Embedded Python verified: $probeOut" -ForegroundColor Green

    $workerPath = [System.IO.Path]::Combine($TargetStageDir, 'python', 'worker_main.py')
    $shutdownOut = '{"type":"shutdown"}' | & $embeddedPyExe $workerPath
    if ($LASTEXITCODE -ne 0) { throw "Embedded Python worker handshake failed: $shutdownOut" }
}

if ([string]::IsNullOrWhiteSpace($Version)) {
    $gitCmd = Get-Command 'git' -ErrorAction SilentlyContinue
    if ($null -ne $gitCmd) {
        try {
            $tag = (& $gitCmd.Source -C $RepoRoot describe --tags --abbrev=0 2>$null | Select-Object -First 1)
            if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($tag)) {
                $Version = $tag.Trim() -replace '^v', ''
            }
        } catch {}
    }
    if ([string]::IsNullOrWhiteSpace($Version)) { $Version = '0.0.0-dev' }
} else {
    $Version = $Version.Trim() -replace '^v', ''
}

Write-Host "=== UnityBundleUnpacker Release Packager v$Version (PS=$($PSVersionTable.PSVersion)) ===" -ForegroundColor Cyan

$dotnetExe = Resolve-Tool -Names @('dotnet.exe', 'dotnet') -Hint 'Install .NET 10 SDK.'
$pythonExe = Resolve-Tool -Names @('python.exe', 'python') -Hint 'Install Python 3.10+ for test/pip wheel staging.'

# 1. Ensure vgmstream is present
if (-not (Test-Path $VgmExe)) {
    Write-Host '[1/6] Downloading latest vgmstream-win64.zip...' -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path $VgmDir | Out-Null
    $tmpZip = Join-Path $env:TEMP 'vgmstream-win64.zip'
    Invoke-WebRequest -Uri 'https://github.com/vgmstream/vgmstream-releases/releases/latest/download/vgmstream-win64.zip' -OutFile $tmpZip -TimeoutSec 90
    Expand-Archive -Path $tmpZip -DestinationPath $VgmDir -Force
    Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
}
else {
    Write-Host '[1/6] Using existing vgmstream in tools/vgmstream' -ForegroundColor Green
}

# 2. Build frontend into src/Unpacker.App/WebUI
if (-not $SkipFrontend.IsPresent) {
    Write-Host '[2/6] Building React frontend...' -ForegroundColor Yellow
    $pnpmExe = Resolve-Tool -Names @('pnpm.cmd', 'pnpm.exe', 'pnpm') -Hint 'Install pnpm.'
    $feDir = Join-Path $RepoRoot 'frontend'
    & $pnpmExe --dir $feDir install --frozen-lockfile 2>$null
    if ($LASTEXITCODE -ne 0) { Invoke-Native -FilePath $pnpmExe -Arguments @('--dir', $feDir, 'install') }
    Invoke-Native -FilePath $pnpmExe -Arguments @('--dir', $feDir, 'build')
}

# 3. Run unit tests
if (-not $SkipTests.IsPresent) {
    Write-Host '[3/6] Running C# and Python unit tests...' -ForegroundColor Yellow
    Invoke-Native -FilePath $dotnetExe -Arguments @('test', $TestProj, '-c', 'Release', '--nologo')
    Invoke-Native -FilePath $pythonExe -Arguments @('-m', 'unittest', 'discover', '-s', ([System.IO.Path]::Combine($RepoRoot, 'python', 'tests')), '-v')
}

# Clean dist
if (Test-Path $DistRoot) { Remove-Item $DistRoot -Recurse -Force }
New-Item -ItemType Directory -Force -Path $StageRoot | Out-Null

$isccPath = $null
if (-not $SkipInstaller.IsPresent) {
    $isccPath = Find-Iscc -Explicit $InnoCompilerPath
    if ($RequireInstaller.IsPresent -and $null -eq $isccPath) {
        throw 'Inno Setup 6 compiler (ISCC.exe) is required (-RequireInstaller) but was not found.'
    }
}

$artifacts = @()

# 4. Stage & Package Full Self-Contained (App + CLI + .NET 10 + Embedded Python + vgmstream)
Write-Host '[4/6] Staging Full Self-Contained (win-x64, .NET 10 + Embedded Python + App + CLI)...' -ForegroundColor Yellow
$fullDir = Join-Path $StageRoot 'full'
$fullCliTmp = Join-Path $StageRoot 'full_cli_tmp'
Invoke-Native -FilePath $dotnetExe -Arguments @(
    'publish', $AppProj, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
    "-p:Version=$Version", '-p:DebugType=None', '-p:DebugSymbols=false', '-o', $fullDir, '--nologo'
)
Invoke-Native -FilePath $dotnetExe -Arguments @(
    'publish', $CliProj, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
    "-p:Version=$Version", '-p:DebugType=None', '-p:DebugSymbols=false', '-o', $fullCliTmp, '--nologo'
)
Copy-MissingFiles -FromDir $fullCliTmp -ToDir $fullDir
Copy-CommonExtras -TargetDir $fullDir
Install-EmbeddedPython -TargetStageDir $fullDir -PyExe $pythonExe

# Verify merged CLI + bundled embedded Python inside Full stage
$fullCliExe = Join-Path $fullDir 'ubuc.exe'
$fullEnvJson = & $fullCliExe env --json
if ($LASTEXITCODE -ne 0) { throw "Full stage CLI env verification failed (exit=$LASTEXITCODE)" }
$fullEnv = ($fullEnvJson -join "`n") | ConvertFrom-Json
if (-not $fullEnv.bundledPythonReady -or -not $fullEnv.readyToUnpack -or -not $fullEnv.vgmstreamReady) {
    throw "Full stage verification failed: bundledPythonReady=$($fullEnv.bundledPythonReady), readyToUnpack=$($fullEnv.readyToUnpack), vgmstreamReady=$($fullEnv.vgmstreamReady)"
}
Write-Host "  Full stage CLI verified: $($fullEnv.statusMessage)" -ForegroundColor Green

$artifacts += (Compress-StageDir -SourceDir $fullDir -ZipName "UnityBundleUnpacker-v$Version-win-x64-full.zip")

if ($null -ne $isccPath) {
    $fullSetupBase = "UnityBundleUnpacker-v$Version-win-x64-full-setup"
    Write-Host "  Compiling Inno Setup installer ($fullSetupBase.exe)..." -ForegroundColor Yellow
    & $InstallerScript -SourceDir $fullDir -OutputDir $DistRoot -OutputBaseFilename $fullSetupBase -AppVersion $Version -VariantLabel 'Full Self-Contained' -CompilerPath $isccPath
    $fullSetupPath = Join-Path $DistRoot "$fullSetupBase.exe"
    Write-Host "  Created $fullSetupBase.exe ($([math]::Round((Get-Item $fullSetupPath).Length / 1MB, 2)) MB)" -ForegroundColor Green
    $artifacts += $fullSetupPath
}

# 5. Stage & Package Framework-Dependent (App + CLI + vgmstream; requires .NET 10 Desktop Runtime + Python)
Write-Host '[5/6] Staging Framework-Dependent (win-x64, App + CLI)...' -ForegroundColor Yellow
$fwDir = Join-Path $StageRoot 'framework'
$fwCliTmp = Join-Path $StageRoot 'framework_cli_tmp'
Invoke-Native -FilePath $dotnetExe -Arguments @(
    'publish', $AppProj, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'false',
    "-p:Version=$Version", '-p:DebugType=None', '-p:DebugSymbols=false', '-o', $fwDir, '--nologo'
)
Invoke-Native -FilePath $dotnetExe -Arguments @(
    'publish', $CliProj, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'false',
    "-p:Version=$Version", '-p:DebugType=None', '-p:DebugSymbols=false', '-o', $fwCliTmp, '--nologo'
)
Copy-MissingFiles -FromDir $fwCliTmp -ToDir $fwDir
Copy-CommonExtras -TargetDir $fwDir

# Verify merged CLI inside Framework stage
$fwCliExe = Join-Path $fwDir 'ubuc.exe'
& $fwCliExe --help | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Framework stage CLI smoke test failed (exit=$LASTEXITCODE)" }
Write-Host '  Framework stage CLI verified.' -ForegroundColor Green

$artifacts += (Compress-StageDir -SourceDir $fwDir -ZipName "UnityBundleUnpacker-v$Version-win-x64-framework.zip")

if ($null -ne $isccPath) {
    $fwSetupBase = "UnityBundleUnpacker-v$Version-win-x64-framework-setup"
    Write-Host "  Compiling Inno Setup installer ($fwSetupBase.exe)..." -ForegroundColor Yellow
    & $InstallerScript -SourceDir $fwDir -OutputDir $DistRoot -OutputBaseFilename $fwSetupBase -AppVersion $Version -VariantLabel 'Framework-Dependent' -CompilerPath $isccPath
    $fwSetupPath = Join-Path $DistRoot "$fwSetupBase.exe"
    Write-Host "  Created $fwSetupBase.exe ($([math]::Round((Get-Item $fwSetupPath).Length / 1MB, 2)) MB)" -ForegroundColor Green
    $artifacts += $fwSetupPath
}
elseif (-not $SkipInstaller.IsPresent) {
    Write-Warning 'Inno Setup 6 (ISCC.exe) was not found locally; skipped *-setup.exe generation. CI (release.yml) installs Inno Setup automatically.'
}

# 6. Generate SHA256SUMS.txt
Write-Host '[6/6] Writing SHA256SUMS.txt...' -ForegroundColor Yellow
$hashLines = @()
foreach ($a in $artifacts) {
    $h = (Get-FileHash -Path $a -Algorithm SHA256).Hash.ToLowerInvariant()
    $hashLines += "$h  $(Split-Path $a -Leaf)"
}
[System.IO.File]::WriteAllLines((Join-Path $DistRoot 'SHA256SUMS.txt'), $hashLines, (New-Object System.Text.UTF8Encoding($false)))

# Clean staging folder
Remove-Item $StageRoot -Recurse -Force -ErrorAction SilentlyContinue

Write-Host ''
Write-Host "Release artifacts written to: $DistRoot" -ForegroundColor Cyan
Get-ChildItem $DistRoot | Select-Object Name, @{ N = 'SizeMB'; E = { [math]::Round($_.Length / 1MB, 2) } } | Format-Table -AutoSize
