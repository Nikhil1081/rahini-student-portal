// Two apps from one codebase:
//   'student' - Rahini Student Portal (registration, courses, fees, Refer a friend)
//   'admin'   - Rahini Admin (super administrator and college owner)
// Phone builds fix this with EXPO_PUBLIC_APP_VARIANT. The website serves both:
// students at /, management at /manage. This only decides which screens exist;
// the server checks the account's role on every request.
import { Platform } from 'react-native';

export const MANAGE_PATH = '/manage';
const isWeb = Platform.OS === 'web';

function webVariant() {
  const p = typeof window !== 'undefined' ? window.location.pathname : '/';
  // /Admin/... are older bookmarks of the management pages.
  return /^\/(manage|Admin)(\/|$)/.test(p) ? 'admin' : 'student';
}

export const VARIANT = process.env.EXPO_PUBLIC_APP_VARIANT || (isWeb ? webVariant() : 'student');
export const IS_ADMIN_APP = VARIANT === 'admin';
export const APP_TITLE = IS_ADMIN_APP ? 'Rahini Admin' : 'Rahini Student Portal';

/** Website only: opens the other portal. */
export const openOtherPortal = isWeb ? () => window.location.assign(IS_ADMIN_APP ? '/' : MANAGE_PATH) : null;
