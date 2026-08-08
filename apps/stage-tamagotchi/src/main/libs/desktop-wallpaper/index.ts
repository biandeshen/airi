/**
 * Desktop Wallpaper Embedding — Win32 Progman/WorkerW technique
 *
 * Embeds the Electron window into the Windows desktop wallpaper layer
 * (between the wallpaper and desktop icons) by reparenting it to WorkerW.
 *
 * This achieves true "interactive wallpaper" behavior: the pet lives on
 * the desktop, behind all application windows, without click-through hacks.
 *
 * No native dependencies — uses child_process + PowerShell + C# P/Invoke.
 * Falls back gracefully when WorkerW cannot be found or on non-Windows.
 */

import type { BrowserWindow } from 'electron'

import { execSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { isWindows } from 'std-env'

let embedded = false
let originalParentHandle = '0'

const EMBED_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DesktopEmbed {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr FindWindowW(string className, string windowName);
  [DllImport("user32.dll")]
  public static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr FindWindowExW(IntPtr hWndParent, IntPtr hWndChildAfter, string lpszClass, string lpszWindow);
  [DllImport("user32.dll")]
  public static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);
  [DllImport("user32.dll")]
  public static extern IntPtr GetParent(IntPtr hWnd);
}
"@

$prog = [DesktopEmbed]::FindWindowW("Progman", $null)
if ($prog -eq [IntPtr]::Zero) { Write-Output "ERROR|NoProgman"; exit }

$result = [IntPtr]::Zero
[DesktopEmbed]::SendMessageTimeoutW($prog, 0x052C, [IntPtr]::Zero, [IntPtr]::Zero, 0, 1000, [ref]$result)

$shellDll = [DesktopEmbed]::FindWindowExW($prog, [IntPtr]::Zero, "SHELLDLL_DefView", $null)
$workerW = [IntPtr]::Zero
if ($shellDll -ne [IntPtr]::Zero) {
  $workerW = [DesktopEmbed]::FindWindowExW($prog, $shellDll, "WorkerW", $null)
}
if ($workerW -eq [IntPtr]::Zero) { Write-Output "ERROR|NoWorkerW"; exit }

$hwnd = [IntPtr]([long]$args[0])
$origParent = [DesktopEmbed]::GetParent($hwnd)
[DesktopEmbed]::SetParent($hwnd, $workerW) | Out-Null
Write-Output "OK|$($workerW.ToInt64())|$($origParent.ToInt64())"
`

const DETACH_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DesktopEmbed {
  [DllImport("user32.dll")]
  public static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);
}
"@

$hwnd = [IntPtr]([long]$args[0])
$orig = [IntPtr]([long]$args[1])
[DesktopEmbed]::SetParent($hwnd, $orig) | Out-Null
Write-Output "OK"
`

function getHwnd(window: BrowserWindow): string {
  const buf = window.getNativeWindowHandle()
  if (buf.length === 4) return buf.readInt32LE().toString()
  return buf.readBigUInt64LE().toString()
}

function runPs(script: string, args: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'dw-'))
  const scriptPath = join(dir, 's.ps1')
  writeFileSync(scriptPath, script, 'utf-8')
  try {
    const argStr = args.map(a => `'${a}'`).join(' ')
    return execSync(
      `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${scriptPath}" ${argStr}`,
      { timeout: 15_000, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
    ).trim()
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Embed the BrowserWindow into the Windows desktop wallpaper layer (WorkerW).
 * Returns true on success, false on failure or non-Windows.
 * Safe to call multiple times — no-ops if already embedded.
 */
export function embedIntoWallpaper(window: BrowserWindow): boolean {
  if (!isWindows || embedded) return embedded
  try {
    const hwnd = getHwnd(window)
    const output = runPs(EMBED_PS, [hwnd])
    if (!output.startsWith('OK|')) {
      console.warn('[desktop-wallpaper] embed failed:', output)
      return false
    }
    const parts = output.split('|')
    originalParentHandle = parts[2] || '0'
    embedded = true
    return true
  }
  catch (e) {
    console.warn('[desktop-wallpaper] embed error:', e)
    return false
  }
}

/**
 * Detach the BrowserWindow from the desktop wallpaper layer.
 * Restores the original parent window.
 * Safe to call when not embedded — no-ops.
 */
export function detachFromWallpaper(window: BrowserWindow): boolean {
  if (!isWindows || !embedded) return !embedded
  try {
    const hwnd = getHwnd(window)
    runPs(DETACH_PS, [hwnd, originalParentHandle])
    embedded = false
    originalParentHandle = '0'
    return true
  }
  catch (e) {
    console.warn('[desktop-wallpaper] detach error:', e)
    return false
  }
}

export function isEmbedded(): boolean {
  return embedded
}
