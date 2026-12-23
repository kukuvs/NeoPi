import { spawnSync } from "node:child_process";
import { isAbsolute, join } from "node:path";

/**
 * Read-only native uptime and host observation. The optional undocumented boot
 * GUID digest is diagnostic only and is never authority to reclaim a reservation.
 * Admission recovery uses the documented GetTickCount64 value instead.
 */
export function observeWindowsBootCandidate(): { bootDigest?: string; hostDigest: string; uptimeMs: number } {
	if (process.platform !== "win32") throw new Error("Windows boot observation unavailable.");
	const root = process.env.SystemRoot;
	const powershell = join(root && isAbsolute(root) ? root : "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PiBootCandidate {
  [StructLayout(LayoutKind.Sequential)] public struct Info { public Guid Id; public int Firmware; public ulong Flags; }
  [DllImport("ntdll.dll")] private static extern int NtQuerySystemInformation(int type, out Info value, int size, out int returned);
  [DllImport("kernel32.dll")] public static extern ulong GetTickCount64();
  public static Guid Read() { Info value; int n; int status=NtQuerySystemInformation(90,out value,Marshal.SizeOf(typeof(Info)),out n); if (status != 0 || n != Marshal.SizeOf(typeof(Info)) || value.Id == Guid.Empty) throw new InvalidOperationException("unavailable"); return value.Id; }
}
'@
$ticks1=[PiBootCandidate]::GetTickCount64(); $a=[guid]::Empty
try { $candidate=[PiBootCandidate]::Read(); if ($candidate -eq [PiBootCandidate]::Read()) { $a=$candidate } } catch { }
$ticks2=[PiBootCandidate]::GetTickCount64()
if ($ticks2 -lt $ticks1 -or $ticks2 -gt 9007199254740991) { throw 'inconsistent boot observation' }
$hostId=(Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid).MachineGuid
$parsed=[guid]::Empty
if (-not [guid]::TryParse($hostId,[ref]$parsed) -or $parsed -eq [guid]::Empty) { throw 'host observation unavailable' }
$sha=[System.Security.Cryptography.SHA256]::Create()
try {
  $hex = { param($value) -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($value)) | ForEach-Object { $_.ToString('x2') }) }
  $result=@{hostDigest=(& $hex ('pi-host-candidate-v1:'+ $parsed.ToString('D')));uptimeMs=$ticks2}
  if ($a -ne [guid]::Empty) { $result.bootDigest=(& $hex ('pi-boot-candidate-v1:'+ $a.ToString('D'))) }
  $result | ConvertTo-Json -Compress
} finally { $sha.Dispose() }
`;
	const result = spawnSync(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, encoding: "utf8", timeout: 15000, maxBuffer: 8192 });
	if (result.error || result.status !== 0) throw new Error("Windows boot observation unavailable.");
	try {
		const value: unknown = JSON.parse(result.stdout);
		if (!value || typeof value !== "object") throw new Error();
		const record = value as Record<string, unknown>;
		if ((record.bootDigest !== undefined && (typeof record.bootDigest !== "string" || !/^[a-f0-9]{64}$/.test(record.bootDigest))) || typeof record.hostDigest !== "string" || !/^[a-f0-9]{64}$/.test(record.hostDigest) || !Number.isSafeInteger(record.uptimeMs) || (record.uptimeMs as number) < 0) throw new Error();
		return { ...(typeof record.bootDigest === "string" ? { bootDigest: record.bootDigest } : {}), hostDigest: record.hostDigest, uptimeMs: record.uptimeMs as number };
	} catch {
		throw new Error("Windows boot observation unavailable.");
	}
}
