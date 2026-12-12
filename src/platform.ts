import { attachFrame, fetch, isExtensionExposed, waitForExtensionExposure, isLocatorInvalid, isLocatorUnsupported, isPermissionDenied } from '@fkn/lib'

// Keep the FKN client out of the initial guest browsing bundle.
export default { attachFrame, fetch, isExtensionExposed, waitForExtensionExposure, isLocatorInvalid, isLocatorUnsupported, isPermissionDenied }
