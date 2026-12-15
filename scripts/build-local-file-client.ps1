param(
    [Parameter(Mandatory = $true)][string]$Templates,
    [Parameter(Mandatory = $true)][string]$ExtensionPackage,
    [Parameter(Mandatory = $true)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repo 'native/local-file-client'
$manifest = Join-Path $repo 'backend/app/local_file_extension/assets/manifest.json'
$output = [IO.Path]::GetFullPath($OutputDirectory)
$csc = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'csc.exe'
if (!(Test-Path -LiteralPath $csc)) {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe'
}
if (!(Test-Path -LiteralPath $csc)) { throw '未找到 .NET Framework 编译器' }

$version = (Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json).version
$zip = (Resolve-Path -LiteralPath (Join-Path $ExtensionPackage 'extension.zip')).Path
$crx = (Resolve-Path -LiteralPath (Join-Path $ExtensionPackage 'TeamAgent.LocalFiles.crx')).Path
Add-Type -AssemblyName System.IO.Compression.FileSystem
$extension = [IO.Compression.ZipFile]::OpenRead($zip)
try {
    $reader = [IO.StreamReader]::new($extension.GetEntry('manifest.json').Open(), [Text.Encoding]::UTF8)
    try {
        if (($reader.ReadToEnd() | ConvertFrom-Json).version -ne $version) { throw '扩展与客户端的版本不一致' }
    } finally { $reader.Dispose() }
} finally { $extension.Dispose() }

New-Item -ItemType Directory -Path $output -Force | Out-Null
$exe = Join-Path $output 'TeamAgent.LocalFiles.exe'
$sources = @(Get-ChildItem -LiteralPath $source -Filter '*.cs' -File | ForEach-Object { $_.FullName })
$options = @('/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', '/codepage:65001', "/out:$exe",
    '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll', '/reference:System.IO.Compression.dll',
    '/reference:System.Xml.dll', '/reference:System.Xml.Linq.dll', "/resource:$zip,TeamAgent.Extension",
    "/resource:$manifest,TeamAgent.ExtensionManifest")
foreach ($name in @('word.docx', 'excel.xlsx', 'slides.pptx')) {
    $template = (Resolve-Path -LiteralPath (Join-Path $Templates $name)).Path
    $options += "/resource:$template,TeamAgent.$name"
}

& $csc $options $sources
if ($LASTEXITCODE -ne 0) { throw "编译失败，退出码 $LASTEXITCODE" }
$targetCrx = Join-Path $output 'TeamAgent.LocalFiles.crx'
if ($crx -ne $targetCrx) { Copy-Item -LiteralPath $crx -Destination $targetCrx -Force }
Compress-Archive -LiteralPath $exe, $targetCrx -DestinationPath (Join-Path $output "TeamAgent.LocalFiles-$version.zip") -Force
