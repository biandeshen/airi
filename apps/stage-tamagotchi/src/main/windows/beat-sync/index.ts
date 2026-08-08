import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { initScreenCaptureForWindow } from '@proj-airi/electron-screen-capture/main'
import { BrowserWindow } from 'electron'

import { baseUrl, getElectronMainDirname, load } from '../../libs/electron/location'
import { protectPrivilegedWindowNavigation } from '../shared/window'

export async function setupBeatSync() {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(dirname(fileURLToPath(import.meta.url)), '../preload/beat-sync.mjs'),
      sandbox: false,
    },
  })

  protectPrivilegedWindowNavigation(window)

  // beat-sync 是音频后台窗口，加载失败不应阻塞主窗口/onboarding 启动
  try {
    await load(window, baseUrl(resolve(getElectronMainDirname(), '..', 'renderer'), 'beat-sync.html'))
  }
  catch (error) {
    console.warn('[beat-sync] Failed to load beat-sync page, continuing without it:', error)
  }

  initScreenCaptureForWindow(window)

  return window
}
