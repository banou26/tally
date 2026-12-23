import {
  account, attachFrame, extension, fetch, isExtensionExposed, isLocatorInvalid, isLocatorUnsupported, isPermissionDenied,
  readExtensionHandshake, requiresNetworkForFrameSignIn, shell, supportsOperation,
} from '@fkn/lib'
// The whole cloud object would bring raw sockets and Node's streams along. Tally only needs these two parts of it.
import { attachFrame as cloudLogin } from '@fkn/lib/cloud/frame'
import * as fs from '@fkn/lib/cloud/fs'

// Keep the FKN client out of the initial guest browsing bundle.
export default {
  attachFrame, cloudLogin, fetch, isExtensionExposed, readExtensionHandshake, extensionEvents: extension.events,
  supportsOperation, requiresNetworkForFrameSignIn, askPermissions: extension.permissions.request,
  isLocatorInvalid, isLocatorUnsupported, isPermissionDenied,
  settings: { fs, account },
  onUpdateTaken: shell.onUpdateTaken,
  packages: () => import('@fkn/lib/packages'),
}
