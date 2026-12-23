# Only return local Codex desktop endpoints for this Windows session.
$ErrorActionPreference = 'Stop'
$names = [IO.Directory]::GetFiles('\\.\pipe\') | Where-Object { $_ -match '^\\\\\.\\pipe\\codex-app-tools-[0-9a-f-]{36}$' }
if (-not $names) { exit 0 }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class DocReviewPipe {
    [DllImport("kernel32.dll", SetLastError=true)]
    public static extern bool GetNamedPipeServerProcessId(SafePipeHandle handle, out uint pid);
}
'@
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
$apps = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WindowsApps'
foreach ($name in $names) {
    $client = $null
    try {
        $client = [IO.Pipes.NamedPipeClientStream]::new('.', $name.Substring(9), [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::None, [Security.Principal.TokenImpersonationLevel]::Identification)
        $client.Connect(500)
        [uint32]$ownerId = 0
        if (-not [DocReviewPipe]::GetNamedPipeServerProcessId($client.SafePipeHandle, [ref]$ownerId)) { continue }
        $owner = Get-Process -Id $ownerId
        if ($owner.SessionId -ne $session) { continue }
        $exe = $owner.Path
        if ($exe -match ('^' + [regex]::Escape($apps) + '\\OpenAI\.(Codex|ChatGPT)_[^\\]+__2p2nqsd0c76g0\\app\\(ChatGPT|Codex)\.exe$')) {
            Write-Output $name
        }
    } catch { continue } finally { if ($client) { $client.Dispose() } }
}
