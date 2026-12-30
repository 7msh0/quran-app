$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$projectRoot = Split-Path -Parent $PSScriptRoot
$modelsDirectory = Join-Path $projectRoot 'public\models'
$archivePath = Join-Path $modelsDirectory 'vosk-model-small-ar-tn-0.1-linto.tar'
$modelUrl = 'https://huggingface.co/linagora/linto-asr-ar-tn-0.1/resolve/main/android-model.zip'

if (Test-Path -LiteralPath $archivePath) {
    Write-Output "Model archive already exists: $archivePath"
    Write-Output "Final tar size: $((Get-Item -LiteralPath $archivePath).Length) bytes"
    exit 0
}

$tarCommand = Get-Command 'tar.exe' -ErrorAction Stop
$curlCommand = Get-Command 'curl.exe' -ErrorAction Stop
$temporaryDirectory = Join-Path ([IO.Path]::GetTempPath()) ("vosk-model-" + [guid]::NewGuid().ToString('N'))
$zipPath = Join-Path $temporaryDirectory 'model.zip'
$temporaryTarPath = Join-Path $temporaryDirectory 'model.tar'
$extractDirectory = Join-Path $temporaryDirectory 'extracted'

try {
    New-Item -ItemType Directory -Path $modelsDirectory -Force | Out-Null
    New-Item -ItemType Directory -Path $extractDirectory -Force | Out-Null

    & $curlCommand.Source -L --fail --progress-bar --output $zipPath $modelUrl
    if ($LASTEXITCODE -ne 0) {
        throw "curl.exe failed with exit code $LASTEXITCODE."
    }

    Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDirectory

    $modelDirectories = @(Get-ChildItem -LiteralPath $extractDirectory -Directory)
    if ($modelDirectories.Count -ne 1) {
        throw "Expected one extracted model directory; found $($modelDirectories.Count)."
    }

    & $tarCommand.Source -cf $temporaryTarPath -C $modelDirectories[0].FullName .
    if ($LASTEXITCODE -ne 0) {
        throw "tar.exe failed with exit code $LASTEXITCODE."
    }

    Move-Item -LiteralPath $temporaryTarPath -Destination $archivePath
    Write-Output "Created model archive: $archivePath"
    Write-Output "Final tar size: $((Get-Item -LiteralPath $archivePath).Length) bytes"
}
finally {
    if (Test-Path -LiteralPath $temporaryDirectory) {
        Remove-Item -LiteralPath $temporaryDirectory -Recurse -Force
    }
}