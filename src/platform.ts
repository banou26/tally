import { attachFrame, isExtensionExposed, waitForExtensionExposure, isLocatorInvalid, isLocatorUnsupported, isPermissionDenied } from '@fkn/lib'

// Keep FKN's frame implementation out of guest playback and load it on sign-in intent.
export default { attachFrame, isExtensionExposed, waitForExtensionExposure, isLocatorInvalid, isLocatorUnsupported, isPermissionDenied }
