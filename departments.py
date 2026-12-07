"""Department reporting for completed runs in the private leaderboard."""

DEPARTMENTS = (
    'Essity Outbound',
    'Essity Inbound',
    'Essity VAS',
    'ResMed Outbound',
    'ResMed Inbound',
    'ResMed VAS',
    'IVC',
    'Office',
)


def department_statistics(runs):
    totals = {
        department: {'department': department, 'points': 0, 'games': 0, 'bestScore': None}
        for department in DEPARTMENTS
    }
    players = {department: set() for department in DEPARTMENTS}
    unassigned = 0

    for run in runs:
        department = run.get('department')
        if department not in DEPARTMENTS:
            unassigned += 1
            continue
        result = totals[department]
        score = run['score']
        result['points'] += score
        result['games'] += 1
        best = result['bestScore']
        result['bestScore'] = score if best is None else max(best, score)
        email = (run.get('email') or '').strip().casefold()
        name = ' '.join((run.get('name') or '').casefold().split())
        players[department].add(email or name)

    for department, result in totals.items():
        result['players'] = len(players[department])
        result['averageScore'] = round(result['points'] / result['games'], 1) if result['games'] else None

    return {
        'departments': sorted(totals.values(), key=lambda row: (-row['points'], -row['games'], row['department'])),
        'unassignedRuns': unassigned,
    }
