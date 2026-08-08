import type { BrowserWindow } from 'electron'

import type { I18n } from '../../../libs/i18n'
import type { ServerChannel } from '../../../services/airi/channel-server'

import { createContext } from '@moeru/eventa/adapters/electron/main'
import { ipcMain } from 'electron'

import { setupBaseWindowElectronInvokes } from '../../shared/window'

/**
 * Registers the Electron services required by the home window.
 */
export async function setupHomeWindowInvokes(params: {
  window: BrowserWindow
  i18n: I18n
  serverChannel: ServerChannel
}) {
  ipcMain.setMaxListeners(0)

  const { context } = createContext(ipcMain, params.window)

  await setupBaseWindowElectronInvokes({
    context,
    window: params.window,
    i18n: params.i18n,
    serverChannel: params.serverChannel,
  })

  return context
}
