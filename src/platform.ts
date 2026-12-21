import { account, attachFrame, cloud, extension, fetch, isExtensionExposed, isLocatorInvalid, isLocatorUnsupported, isPermissionDenied, readExtensionHandshake } from '@fkn/lib'

// Keep the FKN client out of the initial guest browsing bundle.
export default {
  attachFrame, cloudLogin: cloud.attachFrame, fetch, isExtensionExposed, readExtensionHandshake, extensionEvents: extension.events,
  isLocatorInvalid, isLocatorUnsupported, isPermissionDenied,
  settings: { fs: cloud.fs, account },
  packages: () => import('@fkn/lib/packages'),
}
