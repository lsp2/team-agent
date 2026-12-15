param(
    [Parameter(Mandatory = $true)][string]$Templates,
    [Parameter(Mandatory = $true)][string]$Archive
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repo 'native/local-file-client'
$extension = Join-Path $repo 'backend/app/local_file_extension/assets'
$output = [IO.Path]::GetFullPath($Archive)
$csc = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'csc.exe'
if (!(Test-Path -LiteralPath $csc)) {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe'
}
if (!(Test-Path -LiteralPath $csc)) { throw '未找到 .NET Framework 编译器' }
Add-Type -AssemblyName System.IO.Compression.FileSystem

$exe = Join-Path ([IO.Path]::GetTempPath()) ('team-agent-local-files-' + [Guid]::NewGuid().ToString('N') + '.exe')
try {
    $sources = @(Get-ChildItem -LiteralPath $source -Filter '*.cs' -File | ForEach-Object { $_.FullName })
    $options = @('/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', '/codepage:65001', "/out:$exe",
        '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll', '/reference:System.IO.Compression.dll',
        '/reference:System.Xml.dll', '/reference:System.Xml.Linq.dll')
    & $csc $options $sources
    if ($LASTEXITCODE -ne 0) { throw "编译失败，退出码 $LASTEXITCODE" }
    New-Item -ItemType Directory -Path (Split-Path -Parent $output) -Force | Out-Null
    $stream = [IO.File]::Open($output, [IO.FileMode]::Create)
    try {
        $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $true, [Text.Encoding]::UTF8)
        try {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $exe, 'TeamAgent.LocalFiles.exe') | Out-Null
            foreach ($name in @('word.docx', 'excel.xlsx', 'slides.pptx')) {
                [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $Templates $name), "templates/$name") | Out-Null
            }
            foreach ($item in (Get-ChildItem -LiteralPath $extension -File)) {
                [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $item.FullName, "extension/$($item.Name)") | Out-Null
            }
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $source 'INSTALL.txt'), 'INSTALL.txt') | Out-Null
            $install = [IO.StreamWriter]::new($zip.CreateEntry('install.cmd').Open(), [Text.Encoding]::ASCII)
            try {
                $install.NewLine = [Environment]::NewLine
                foreach ($line in (Get-Content -LiteralPath (Join-Path $source 'install.cmd'))) { $install.WriteLine($line) }
            } finally { $install.Dispose() }
        } finally {
            $zip.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
} finally {
    if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe }
}
