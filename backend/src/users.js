import { config } from './config.js';
import { isAdminRow, isOwnerRow, roleOf } from './sessions.js';

export const referralLink = (code) => (code ? `${config.apiPublicUrl}/r/${code}` : null);

/** What a user may see about their own account. */
export function publicUser(u, mobile = null) {
  const admin = isAdminRow(u);
  const owner = isOwnerRow(u);
  const staff = admin || owner;
  const mfaRequired = admin ? config.adminRequireMfa : owner ? config.ownerRequireMfa : false;
  return {
    id: u.id,
    studentId: staff ? null : u.student_id,
    role: admin ? 'admin' : owner ? 'owner' : 'student',
    accessRole: roleOf(u), // SUPER_ADMIN | COLLEGE_OWNER | STUDENT
    isAdmin: admin,
    isOwner: owner,
    isStaff: staff,
    fullName: u.full_name,
    email: u.email,
    mobile,
    courseId: staff ? null : u.course_id,
    createdAt: u.created_at,
    emailVerified: Boolean(u.email_verified_at),
    mustChangePassword: Boolean(u.must_change_password),
    referralCode: staff || !config.referralCodesEnabled ? null : u.referral_code,
    referralLink: staff || !config.referralCodesEnabled ? null : referralLink(u.referral_code),
    mfaEnabled: staff ? Boolean(u.mfa_enabled_at) : undefined,
    mfaSetupRequired: staff ? Boolean(mfaRequired && !u.mfa_enabled_at) : undefined
  };
}
