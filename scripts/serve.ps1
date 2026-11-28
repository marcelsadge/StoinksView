<#
.SYNOPSIS
  Node-free static server for StoinksView (Windows PowerShell 5.1+).

.DESCRIPTION
  Serves the built app (the dist/ folder, made by "npm run build") at http://localhost:<Port>/.
  Static files only: real stock prices need the Node server (npm start), because Yahoo Finance
  blocks direct browser requests for chart data. Without it the app shows a "start the server"
  message, unless you pick the offline demo (simulated prices) in the Settings menu. Use the Node
  server for normal use: npm start

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\serve.ps1
  powershell -ExecutionPolicy Bypass -File scripts\serve.ps1 -Port 8080
#>
param([int]$Port = 3000)

$ErrorActionPreference = 'Stop'
$dist = Join-Path $PSScriptRoot '..\dist'
if (-not (Test-Path -LiteralPath (Join-Path $dist 'index.html'))) {
  throw 'No build found in dist/. Run "npm run build" first.'
}
$root = (Resolve-Path $dist).Path.TrimEnd('\') + '\'
$mime = @{
  '.html' = 'text/html; charset=utf-8'
  '.js'   = 'text/javascript; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.svg'  = 'image/svg+xml'
  '.png'  = 'image/png'
  '.ico'  = 'image/x-icon'
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "StoinksView (static mode) running at http://localhost:$Port/  - press Ctrl+C to stop"
Write-Host "Note: real stock prices need the Node server. Run 'npm start' instead for live data."

try {
  while ($listener.IsListening) {
    $pending = $listener.GetContextAsync()
    while (-not $pending.AsyncWaitHandle.WaitOne(250)) { } # stay responsive to Ctrl+C
    $context = $pending.Result
    $response = $context.Response
    try {
      $relative = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath)
      if ($relative.EndsWith('/')) { $relative += 'index.html' }
      $full = [IO.Path]::GetFullPath((Join-Path $root $relative.TrimStart('/')))
      if ($full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $full -PathType Leaf)) {
        $extension = [IO.Path]::GetExtension($full).ToLowerInvariant()
        $response.ContentType = if ($mime.ContainsKey($extension)) { $mime[$extension] } else { 'application/octet-stream' }
        $response.AddHeader('Cache-Control', 'no-cache')
        $bytes = [IO.File]::ReadAllBytes($full)
      } else {
        $response.StatusCode = 404
        $response.ContentType = 'text/plain; charset=utf-8'
        $bytes = [Text.Encoding]::UTF8.GetBytes('Not found')
      }
      $response.ContentLength64 = $bytes.Length
      $response.OutputStream.Write($bytes, 0, $bytes.Length)
    } catch {
      $response.StatusCode = 500
    } finally {
      $response.OutputStream.Close()
    }
  }
} finally {
  $listener.Stop()
}
