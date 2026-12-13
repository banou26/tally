import { attachFrame, cloud, extension, fetch, isExtensionExposed, waitForExtensionExposure, isLocatorInvalid, isLocatorUnsupported, isPermissionDenied } from '@fkn/lib'

// Keep the FKN client out of the initial guest browsing bundle.
export default {
  // The Twitch cloud attachment is confined to the capped live check until frame growth is fixed.
  cloudLogin: import.meta.env.MODE === 'cloud-check' ? cloud.attachFrame : undefined,
  attachFrame, fetch, isExtensionExposed, waitForExtensionExposure, extensionEvents: extension.events,
  isLocatorInvalid, isLocatorUnsupported, isPermissionDenied,
}
