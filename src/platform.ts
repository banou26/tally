import { attachFrame, cloud, extension, fetch, isExtensionExposed, isLocatorInvalid, isLocatorUnsupported, isPermissionDenied } from '@fkn/lib'

// Keep the FKN client out of the initial guest browsing bundle.
export default {
  attachFrame, cloudLogin: cloud.attachFrame, fetch, isExtensionExposed, extensionEvents: extension.events,
  isLocatorInvalid, isLocatorUnsupported, isPermissionDenied,
  packages: () => import('@fkn/lib/packages'),
}
