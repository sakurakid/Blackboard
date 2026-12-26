# Windows PowerShell 5.1 and the inbox .NET Framework. Stream only manifest entries.
param(
    [Parameter(Mandatory=$true)][string]$Manifest,
    [Parameter(Mandatory=$true)][string]$Archive,
    [Parameter(Mandatory=$true)][string]$Destination
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$items = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($Manifest))
$zip = [IO.Compression.ZipFile]::Open($Archive, [IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($item in $items) {
        $source = Get-Item -LiteralPath $item.source -Force
        if ($source.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
            $zip, $item.source, $item.entry, [IO.Compression.CompressionLevel]::Optimal
        )
    }
} finally {
    $zip.Dispose()
}

# Check all names before extraction. Do not merge into any existing directory.
$zip = [IO.Compression.ZipFile]::OpenRead($Archive)
try {
    if ($zip.Entries.Count -ne $items.Count) { throw 'Archive size mismatch' }
    for ($i = 0; $i -lt $items.Count; $i++) {
        if ($zip.Entries[$i].FullName -cne $items[$i].entry) { throw 'Archive entry mismatch' }
    }
} finally {
    $zip.Dispose()
}
if (Test-Path -LiteralPath $Destination) { throw 'Test destination already exists' }
[IO.Compression.ZipFile]::ExtractToDirectory($Archive, $Destination)
$stream = [IO.File]::OpenRead($Archive)
$sha = [Security.Cryptography.SHA256]::Create()
try {
    [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '')
} finally {
    $stream.Dispose()
    $sha.Dispose()
}
