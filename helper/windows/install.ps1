# Builds the Phosphor helper with the compiler that comes with Windows, starts it, and starts it at every sign-in.
#   powershell -ExecutionPolicy Bypass -File install.ps1            install or update
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Remove    stop it and take it off this PC
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'Phosphor'
$exe = Join-Path $dir 'PhosphorHear.exe'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

# Only ever stop our own copy.
Get-Process PhosphorHear -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | ForEach-Object { Stop-Process -Id $_.Id -Force; $_.WaitForExit(3000) | Out-Null }

if ($Remove) {
  Remove-ItemProperty -Path $run -Name PhosphorHear -ErrorAction SilentlyContinue
  if (Test-Path $exe) { Remove-Item $exe }
  Write-Output 'The Phosphor helper is gone.'
  exit
}

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
New-Item -ItemType Directory -Force $dir | Out-Null
& $csc -nologo -target:winexe -optimize+ -r:System.Management.dll "-out:$exe" (Join-Path $PSScriptRoot 'PhosphorHear.cs')
if ($LASTEXITCODE -ne 0) { throw 'It did not compile.' }
Set-ItemProperty -Path $run -Name PhosphorHear -Value ('"' + $exe + '"')
Start-Process $exe
Write-Output "Running, and it will start with Windows: $exe"
