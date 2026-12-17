"""Turns loadtest/results/* into results/SUMMARY.md (measured values only)."""
import csv, json, os
R = os.path.join(os.path.dirname(__file__), 'results')
levels = [l for l in ['50', '100', '250', '500', '1000', 'recovery'] if os.path.exists(f'{R}/k6-{l}.json')]
def m(d, name, stat):
    v = d['metrics'].get(name, {})
    return v.get(stat, v.get('values', {}).get(stat))
rows, prev_reg, prev_lead = [], 0, 0
for l in levels:
    d = json.load(open(f'{R}/k6-{l}.json'))
    res = list(csv.DictReader(open(f'{R}/resources-{l}.csv')))
    num = lambda k: [float(r[k]) for r in res if r.get(k) not in (None, '')]
    integ = [line.split('|') for line in open(f'{R}/integrity-{l}.txt').read().strip().splitlines()]
    problems = sum(int(x[1]) for x in integ if len(x) > 1)
    db_reg = int(open(f'{R}/db-registrations-after-{l}.txt').read().strip() or 0)
    db_lead = int(open(f'{R}/db-leads-after-{l}.txt').read().strip() or 0)
    k6_reg = int(m(d, 'registrations_created', 'count') or 0)
    k6_lead = int(m(d, 'referrals_created', 'count') or 0)
    rows.append({
        'level': l, 'requests': int(m(d, 'http_reqs', 'count')), 'rps': round(m(d, 'http_reqs', 'rate'), 1),
        'avg': round(m(d, 'http_req_duration', 'avg')), 'med': round(m(d, 'http_req_duration', 'med')),
        'p95': round(m(d, 'http_req_duration', 'p(95)')), 'p99': round(m(d, 'http_req_duration', 'p(99)')),
        'failed_pct': round(100 * (m(d, 'http_req_failed', 'value') or 0), 2),
        'checks_pct': round(100 * (m(d, 'checks', 'value') or 0), 2),
        'unexpected': int(m(d, 'unexpected_errors', 'count') or 0),
        'crit_p95': round(m(d, 'critical_ms', 'p(95)') or 0),
        'api_cpu_max': round(max(num('api_cpu') or [0])), 'api_cpu_avg': round(sum(num('api_cpu'))/max(1,len(num('api_cpu')))), 'api_rss_max': round(max(num('api_rss_mb') or [0])),
        'pg_cpu_max': round(max(num('pg_cpu') or [0])), 'db_conn_max': round(max(num('db_connections') or [0])),
        'queue_max': round(max(num('jobs_queued') or [0])), 'queue_wait_max': round(max(num('oldest_job_s') or [0])),
        'reg_k6': k6_reg, 'reg_db': db_reg - prev_reg, 'lead_k6': k6_lead, 'lead_db': db_lead - prev_lead, 'integrity_problems': problems
    })
    prev_reg, prev_lead = db_reg, db_lead
with open(f'{R}/SUMMARY.md', 'w') as f:
    f.write('| Virtual users | Requests | Req/s | Avg ms | Median ms | p95 ms | p99 ms | Failed % | Checks % | 5xx | Critical p95 ms | API CPU avg / max % | API RAM max MB | DB CPU max % | DB conns max | Queue max | Queue wait max s | Registrations k6 / DB | Leads k6 / DB | Integrity problems |\n')
    f.write('|' + '---|' * 20 + '\n')
    for r in rows:
        f.write(f"| {r['level']} | {r['requests']} | {r['rps']} | {r['avg']} | {r['med']} | {r['p95']} | {r['p99']} | {r['failed_pct']} | {r['checks_pct']} | {r['unexpected']} | {r['crit_p95']} | {r['api_cpu_avg']} / {r['api_cpu_max']} | {r['api_rss_max']} | {r['pg_cpu_max']} | {r['db_conn_max']} | {r['queue_max']} | {r['queue_wait_max']} | {r['reg_k6']} / {r['reg_db']} | {r['lead_k6']} / {r['lead_db']} | {r['integrity_problems']} |\n")
json.dump(rows, open(f'{R}/summary.json', 'w'), indent=1)
print(open(f'{R}/SUMMARY.md').read())
