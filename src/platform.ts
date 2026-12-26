import {
  account, attachFrame, extension, fetch, isExtensionExposed, isLocatorInvalid, isLocatorUnsupported, isPermissionDenied,
  readExtensionHandshake, requiresNetworkForFrameSignIn, shell, supportsOperation,
} from '@fkn/lib'
// Import individual cloud operations to keep raw sockets and Node's streams out of the player.
import { permissions as cloudPermissions } from '@fkn/lib/cloud'
import { attachFrame as cloudLogin } from '@fkn/lib/cloud/frame'
import * as fs from '@fkn/lib/cloud/fs'

// Keep the FKN client out of the initial guest browsing bundle.
export default {
  attachFrame, cloudLogin, fetch, isExtensionExposed, readExtensionHandshake, extensionEvents: extension.events,
  supportsOperation, requiresNetworkForFrameSignIn, askPermissions: extension.permissions.request,
  askCloudPermissions: cloudPermissions.request,
  isLocatorInvalid, isLocatorUnsupported, isPermissionDenied,
  settings: { fs, account },
  onUpdateTaken: shell.onUpdateTaken,
  packages: () => import('@fkn/lib/packages'),
}
