import type { BrowserWindow } from 'electron'

import type { I18n } from '../../libs/i18n'
import type { ServerChannel } from '../../services/airi/channel-server'

import { join, resolve } from 'node:path'

import { BrowserWindow as ElectronBrowserWindow } from 'electron'

import icon from '../../../../resources/icon.png?asset'

import { baseUrl, getElectronMainDirname, load, withHashRoute } from '../../libs/electron/location'
import { createReusableWindow } from '../../libs/electron/window-manager'
import { protectPrivilegedWindowNavigation, toggleWindowShow } from '../shared'
import { setupHomeWindowInvokes } from './rpc/index.electron'

export interface HomeWindowManager {
  /** Returns the live home window, creating it when necessary. */
  getWindow: () => Promise<BrowserWindow>
  /** Opens and focuses the reusable home window. */
  openWindow: () => Promise<void>
  /** Hides the home window if it exists. */
  hide: () => Promise<void>
}

/**
 * Creates the reusable window boundary for the Tamagotchi home (private world).
 *
 * The home window displays the private world state (read-only) and follows
 * the pet when it switches to the private world.
 */
export function setupHomeWindowManager(params: {
  i18n: I18n
  serverChannel: ServerChannel
}): HomeWindowManager {
  const rendererBase = baseUrl(resolve(getElectronMainDirname(), '..', 'renderer'))
  const reusable = createReusableWindow(async () => {
    const window = new ElectronBrowserWindow({
      title: '桌宠家园',
      width: 1000,
      height: 700,
      minWidth: 700,
      minHeight: 500,
      show: false,
      icon,
      webPreferences: {
        preload: join(getElectronMainDirname(), '../preload/index.mjs'),
        sandbox: false,
      },
    })

    window.on('ready-to-show', () => window.show())
    protectPrivilegedWindowNavigation(window)

    await setupHomeWindowInvokes({
      window,
      i18n: params.i18n,
      serverChannel: params.serverChannel,
    })
    await load(window, withHashRoute(rendererBase, '/home'))

    return window
  })

  async function openWindow() {
    toggleWindowShow(await reusable.getWindow())
  }

  async function hide() {
    try {
      const win = await reusable.getWindow()
      if (win && !win.isDestroyed()) {
        win.hide()
      }
    }
    catch {
      // 窗口尚未创建，无需隐藏
    }
  }

  return {
    getWindow: reusable.getWindow,
    openWindow,
    hide,
  }
}
