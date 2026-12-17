-- Database integrity after a load test. Every "problems" value must be 0.
begin;
select set_config('app.ctx', 'system', true);
select 'duplicate emails' as check, count(*) as problems from (select lower(email) from users group by 1 having count(*) > 1) d
union all select 'duplicate mobile numbers', count(*) from (select mobile_bidx from users where mobile_bidx is not null group by 1 having count(*) > 1) d
union all select 'students without referral code', count(*) from users where role = 'student' and referral_code is null
union all select 'duplicate referral codes', count(*) from (select referral_code from users where referral_code is not null group by 1 having count(*) > 1) d
union all select 'self referrals', count(*) from referral_registrations where referee_id = referrer_id
union all select 'students with two referral assignments', count(*) from (select referee_id from referral_registrations group by 1 having count(*) > 1) d
union all select 'referral rows pointing at missing users', count(*) from referral_registrations r where not exists (select 1 from users u where u.id = r.referee_id) or not exists (select 1 from users u where u.id = r.referrer_id)
union all select 'referred_by out of sync with referral table', count(*) from users u join referral_registrations r on r.referee_id = u.id where u.referred_by is distinct from r.referrer_id
union all select 'unencrypted mobile numbers', count(*) from users where mobile is not null
union all select 'duplicate open leads for one number', count(*) from (select friend_mobile_bidx from referrals where status <> 'closed' and registered_user_id is null group by 1 having count(*) > 1) d
union all select 'jobs stuck running', count(*) from jobs where status = 'running' and locked_at < now() - interval '10 minutes';
commit;
