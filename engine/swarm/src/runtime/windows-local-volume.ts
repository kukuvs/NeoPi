import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, join, win32 } from "node:path";

/** Reject network volumes, all reparse components and unclassifiable paths before recovery. */
export function requireLocalWindowsRegistry(input: string): string {
	if (process.platform !== "win32" || !/^[a-zA-Z]:[\\/]/.test(input) || input.startsWith("\\\\")) throw new Error("Local fixed-volume registry required.");
	const path = win32.resolve(input);
	const drive = win32.parse(path).root;
	if (!/^[a-zA-Z]:\\$/.test(drive)) throw new Error("Local fixed-volume registry required.");
	const systemRoot = process.env.SystemRoot;
	const shell = join(systemRoot && isAbsolute(systemRoot) ? systemRoot : "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	const script = String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PiVolumeCheck {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern uint GetDriveType(string path);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern uint GetFileAttributes(string path);
}
'@
$path=$env:PI_VOLUME_REGISTRY_PATH
$drive=[IO.Path]::GetPathRoot($path)
if ([PiVolumeCheck]::GetDriveType($drive) -ne 3) { throw 'not local fixed' }
$current=$path
while ($true) {
 $a=[PiVolumeCheck]::GetFileAttributes($current)
 if ($a -eq [uint32]::MaxValue -or ($a -band 0x400) -ne 0 -or ($a -band 0x10) -eq 0) { throw 'unknown or reparse path' }
 if ($current -eq $drive) { break }
 $parent=[IO.Path]::GetDirectoryName($current)
 if ([string]::IsNullOrEmpty($parent) -or $parent -eq $current) { throw 'invalid path' }
 $current=$parent
}
[Console]::Out.Write('LOCAL')
`;
	const result = spawnSync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
		env: { ...process.env, PI_VOLUME_REGISTRY_PATH: path }, windowsHide: true, encoding: "utf8", timeout: 15000, maxBuffer: 8192,
	});
	if (result.error || result.status !== 0 || result.stdout !== "LOCAL") throw new Error("Local fixed-volume registry required.");
	const canonical = realpathSync.native(path);
	if (canonical.toLowerCase() !== path.toLowerCase()) throw new Error("Local fixed-volume registry required.");
	return canonical.toLowerCase();
}
