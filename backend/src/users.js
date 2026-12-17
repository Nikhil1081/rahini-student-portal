import { config } from './config.js';
import { isAdminRow } from './sessions.js';

export const referralLink = (code) => (code ? `${config.apiPublicUrl}/r/${code}` : null);

/** What a user may see about their own account. */
export function publicUser(u, mobile = null) {
  const admin = isAdminRow(u);
  return {
    id: u.id,
    studentId: u.student_id,
    role: admin ? 'admin' : 'student',
    isAdmin: admin,
    fullName: u.full_name,
    email: u.email,
    mobile,
    courseId: u.course_id,
    createdAt: u.created_at,
    emailVerified: Boolean(u.email_verified_at),
    referralCode: admin ? null : u.referral_code,
    referralLink: admin ? null : referralLink(u.referral_code),
    mfaEnabled: admin ? Boolean(u.mfa_enabled_at) : undefined,
    mfaSetupRequired: admin ? Boolean(config.adminRequireMfa && !u.mfa_enabled_at) : undefined
  };
}
