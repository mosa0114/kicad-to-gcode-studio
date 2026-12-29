# KiCad-to-GCode Studio (K2G + bCNC) One-Click Windows Launcher
$ErrorActionPreference = "Stop"
$StudioRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $StudioRoot

$VenvPy = Join-Path $StudioRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPy)) {
    Write-Host "Creating Python virtual environment..." -ForegroundColor Cyan
    uv venv .venv --python "C:\Program Files\KiCad\10.0\bin\python.exe"
    uv pip install --python $VenvPy -e ".[dev]"
}

$DistDir = Join-Path $StudioRoot "frontend\dist"
if (-not (Test-Path $DistDir)) {
    Write-Host "Building React frontend..." -ForegroundColor Cyan
    Push-Location (Join-Path $StudioRoot "frontend")
    npm install
    npm run build
    Pop-Location
}

Write-Host "Starting KiCad-to-GCode Studio on http://127.0.0.1:8765 ..." -ForegroundColor Green
Write-Host "Mobile CNC Pendant available on your Wi-Fi at http://<YOUR-PC-IP>:8765/pendant" -ForegroundColor Yellow
Start-Process "http://127.0.0.1:8765"
& $VenvPy -m uvicorn backend.main:app --host 0.0.0.0 --port 8765
