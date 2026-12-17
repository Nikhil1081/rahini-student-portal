// Security and administrator audit trail. Never stores passwords, tokens or keys.
export async function audit(q, { actorId = null, actor, action, targetType = null, targetId = null, ip = null, details = {} }) {
  await q(
    `insert into audit_log (actor_id, actor, action, target_type, target_id, ip, details)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [actorId, actor, action, targetType, targetId ? String(targetId) : null, ip, JSON.stringify(details)]
  );
}
