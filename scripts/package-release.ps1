param(
    [string]$Version = "1.0.0",
    [switch]$SkipFrontend,
    [switch]$SkipTests,
    [switch]$BuildOfflineWheels
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$DistRoot = Join-Path $RepoRoot "dist"
$StageRoot = Join-Path $DistRoot "_stage"

Write-Host "=== UnityBundleUnpacker Release Packager v$Version ===" -ForegroundColor Cyan

# 1. Ensure vgmstream is present
$VgmDir = Join-Path $RepoRoot "tools\vgmstream"
$VgmExe = Join-Path $VgmDir "vgmstream-cli.exe"
if (-not (Test-Path $VgmExe)) {
    Write-Host "[1/6] Downloading latest vgmstream-win64.zip..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path $VgmDir | Out-Null
    $tmpZip = Join-Path $env:TEMP "vgmstream-win64.zip"
    Invoke-WebRequest -Uri "https://github.com/vgmstream/vgmstream-releases/releases/latest/download/vgmstream-win64.zip" -OutFile $tmpZip -TimeoutSec 60
    Expand-Archive -Path $tmpZip -DestinationPath $VgmDir -Force
    Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
} else {
    Write-Host "[1/6] Using existing vgmstream in tools/vgmstream" -ForegroundColor Green
}

# 2. Build frontend into src/Unpacker.App/WebUI
if (-not $SkipFrontend) {
    Write-Host "[2/6] Building React frontend..." -ForegroundColor Yellow
    $FeDir = Join-Path $RepoRoot "frontend"
    pnpm --dir $FeDir install --frozen-lockfile 2>$null
    if ($LASTEXITCODE -ne 0) { pnpm --dir $FeDir install }
    if ($LASTEXITCODE -ne 0) { throw "pnpm install failed" }
    pnpm --dir $FeDir build
    if ($LASTEXITCODE -ne 0) { throw "pnpm build failed" }
}

# 3. Run unit tests (C# + Python)
if (-not $SkipTests) {
    Write-Host "[3/6] Running C# and Python unit tests..." -ForegroundColor Yellow
    dotnet test (Join-Path $RepoRoot "tests\Unpacker.Core.Tests\Unpacker.Core.Tests.csproj") -c Release --nologo
    if ($LASTEXITCODE -ne 0) { throw "C# unit tests failed" }
    python -m unittest discover -s (Join-Path $RepoRoot "python\tests") -v
    if ($LASTEXITCODE -ne 0) { throw "Python unit tests failed" }
}

# Clean dist
Remove-Item $DistRoot -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $StageRoot | Out-Null

function Copy-CommonExtras([string]$targetDir) {
    Copy-Item (Join-Path $RepoRoot "THIRD_PARTY_NOTICES.txt") $targetDir -Force
    Copy-Item (Join-Path $RepoRoot "README.md") $targetDir -Force
}

function Compress-StageDir([string]$sourceDir, [string]$zipName) {
    $zipPath = Join-Path $DistRoot $zipName
    if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
    Compress-Archive -Path (Join-Path $sourceDir "*") -DestinationPath $zipPath -CompressionLevel Optimal
    $mb = [math]::Round((Get-Item $zipPath).Length / 1MB, 2)
    Write-Host "  Created $zipName ($mb MB)" -ForegroundColor Green
    return $zipPath
}

$AppProj = Join-Path $RepoRoot "src\Unpacker.App\Unpacker.App.csproj"
$CliProj = Join-Path $RepoRoot "src\Unpacker.Cli\Unpacker.Cli.csproj"

# 4. Publish Self-Contained Portable WPF App (no .NET runtime required; uses system Python)
Write-Host "[4/6] Publishing Self-Contained Portable (win-x64)..." -ForegroundColor Yellow
$PortableDir = Join-Path $StageRoot "portable"
dotnet publish $AppProj -c Release -r win-x64 --self-contained true `
    -p:Version=$Version -p:DebugType=None -p:DebugSymbols=false `
    -o $PortableDir --nologo
if ($LASTEXITCODE -ne 0) { throw "Portable publish failed" }
Copy-CommonExtras $PortableDir
$zipPortable = Compress-StageDir $PortableDir "UnityBundleUnpacker-v$Version-win-x64-portable.zip"

# 5. Publish Framework-Dependent Slim WPF App (requires .NET 10 Desktop Runtime + system Python)
Write-Host "[5/6] Publishing Framework-Dependent Slim (win-x64)..." -ForegroundColor Yellow
$SlimDir = Join-Path $StageRoot "slim"
dotnet publish $AppProj -c Release -r win-x64 --self-contained false `
    -p:Version=$Version -p:DebugType=None -p:DebugSymbols=false `
    -o $SlimDir --nologo
if ($LASTEXITCODE -ne 0) { throw "Slim publish failed" }
Copy-CommonExtras $SlimDir
$zipSlim = Compress-StageDir $SlimDir "UnityBundleUnpacker-v$Version-win-x64-slim.zip"

# 6. Publish Standalone CLI (framework-dependent)
Write-Host "[6/6] Publishing CLI (win-x64)..." -ForegroundColor Yellow
$CliDir = Join-Path $StageRoot "cli"
dotnet publish $CliProj -c Release -r win-x64 --self-contained false `
    -p:Version=$Version -p:DebugType=None -p:DebugSymbols=false `
    -o $CliDir --nologo
if ($LASTEXITCODE -ne 0) { throw "CLI publish failed" }
Copy-CommonExtras $CliDir
$zipCli = Compress-StageDir $CliDir "UnityBundleUnpacker-v$Version-cli-win-x64.zip"

$artifacts = @($zipPortable, $zipSlim, $zipCli)

if ($BuildOfflineWheels) {
    Write-Host "[Bonus] Downloading offline Python wheels..." -ForegroundColor Yellow
    $WheelsDir = Join-Path $StageRoot "wheels"
    New-Item -ItemType Directory -Force -Path $WheelsDir | Out-Null
    python -m pip download -r (Join-Path $RepoRoot "python\requirements.txt") -d $WheelsDir
    if ($LASTEXITCODE -eq 0) {
        $zipWheels = Compress-StageDir $WheelsDir "UnityBundleUnpacker-v$Version-python-wheels-win64.zip"
        $artifacts += $zipWheels
    }
}

# Generate SHA256SUMS.txt
$hashLines = foreach ($a in $artifacts) {
    $h = (Get-FileHash $a -Algorithm SHA256).Hash.ToLowerInvariant()
    "$h  $(Split-Path $a -Leaf)"
}
Set-Content -Path (Join-Path $DistRoot "SHA256SUMS.txt") -Value $hashLines -Encoding UTF8

# Clean staging folder
Remove-Item $StageRoot -Recurse -Force -ErrorAction SilentlyContinue

Write-Host "`nRelease artifacts written to: $DistRoot" -ForegroundColor Cyan
Get-ChildItem $DistRoot | Select-Object Name, @{N='SizeMB';E={[math]::Round($_.Length/1MB,2)}} | Format-Table -AutoSize
