"""Server-owned visits, timed stage checkpoints and authoritative replay grading."""
import hashlib
import json
import math
import re
import secrets
import time
from http.cookies import SimpleCookie, CookieError
from pathlib import Path
from dataclasses import dataclass
from departments import DEPARTMENTS
from verifier_pool import verify, InvalidTrace, VerificationUnavailable

ROOT = Path(__file__).resolve().parent
SCHEMA = '''
CREATE TABLE IF NOT EXISTS public_sessions (token_hash TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, created REAL NOT NULL, seen REAL NOT NULL, visible INTEGER NOT NULL, last_write REAL NOT NULL DEFAULT 0, expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS game_sessions (id TEXT PRIMARY KEY, owner TEXT NOT NULL, created REAL NOT NULL, expires REAL NOT NULL, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS request_limits (key TEXT PRIMARY KEY, started REAL NOT NULL, count INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS game_sessions_owner_created ON game_sessions(owner,created DESC);
CREATE INDEX IF NOT EXISTS public_sessions_expiry ON public_sessions(expires);
CREATE INDEX IF NOT EXISTS request_limits_expiry ON request_limits(started);
'''

class APIError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def limit(db, key, maximum, seconds, now):
    # One atomic statement: concurrent requests cannot all pass the same count.
    row = db.execute('''INSERT INTO request_limits VALUES (?, ?, 1)
        ON CONFLICT(key) DO UPDATE SET
          started=CASE WHEN ?-started>=? THEN ? ELSE started END,
          count=CASE WHEN ?-started>=? THEN 1 ELSE count+1 END
        WHERE ?-started>=? OR count<? RETURNING count''',
        (key, now, now, seconds, now, now, seconds, now, seconds, maximum)).fetchone()
    if row is None:
        raise APIError(429, 'Too many requests. Try again later.')


@dataclass
class VerificationWork:
    payload: dict
    owner: str
    operation: str
    game_id: str = ''
    expected_state: str = ''
    name: str = ''
    email: str = ''
    received_at: float = 0
    department: str = ''


def worker(data):
    try:
        return verify(data)
    except InvalidTrace:
        raise APIError(400, 'Invalid gameplay trace') from None
    except VerificationUnavailable:
        raise APIError(503, 'Gameplay verification unavailable') from None


def cookie_token(handler):
    try:
        value = SimpleCookie(handler.headers.get('Cookie', '')).get('ceva_visit')
        return value.value if value else ''
    except CookieError:
        return ''


def visit(db, handler, now):
    token = cookie_token(handler)
    row = db.execute('SELECT token_hash,id,seen,visible,last_write FROM public_sessions WHERE token_hash=? AND expires>?', (digest(token), now)).fetchone() if token else None
    if not row:
        raise APIError(401, 'A server visit session is required')
    return row


def visit_device(headers):
    user_agent = headers.get('User-Agent', '').casefold()
    is_mobile = headers.get('Sec-CH-UA-Mobile', '').strip() == '?1'
    if is_mobile or any(marker in user_agent for marker in ('mobile', 'android', 'iphone', 'ipod', 'ipad', 'windows phone', 'blackberry')):
        return 'mobile'
    if any(marker in user_agent for marker in ('windows nt', 'macintosh', 'x11', 'cros', 'linux x86', 'linux i686')):
        return 'desktop'
    return 'unknown'


def ensure_play_time_row(db, visitor_id):
    # Older rows still contribute the visits that were counted before page views.
    db.execute('INSERT OR IGNORE INTO statistics_visits (id, counts_visit) VALUES (?, 0)', (visitor_id,))


def record_page_view(db, page_view_id, visitor_id, headers, now):
    inserted = db.execute('INSERT OR IGNORE INTO statistics_visits (id, device) VALUES (?, ?)',
                          ('page:' + page_view_id, visit_device(headers))).rowcount
    if inserted:
        limit(db, 'page-views:' + visitor_id, 120, 60, now)


def credit(db, owner, now, state=None):
    row = db.execute('SELECT id,seen,visible FROM public_sessions WHERE token_hash=?', (owner,)).fetchone()
    if not row:
        return
    ensure_play_time_row(db, row[0])
    if state is None:
        active = db.execute('SELECT state FROM game_sessions WHERE owner=? AND expires>? ORDER BY created DESC LIMIT 1', (owner, now)).fetchone()
        state = json.loads(active[0]) if active else None
    seconds = 0
    if state and row[2] and now-row[1] <= 30:
        if state.get('active'):
            config = state['plan']['configs'][state['index']]
            seconds = max(0, min(now, state['started']+config['time'])-max(row[1], state['started']))
    db.execute('UPDATE statistics_visits SET play_ms=play_ms+? WHERE id=?', (round(min(seconds, 20)*1000), row[0]))
    db.execute('UPDATE public_sessions SET seen=MAX(seen,?) WHERE token_hash=?', (now, owner))


def handle(db, handler, route, data):
    now = time.time()
    received_at = getattr(handler, 'request_received_at', now)
    if not isinstance(data, dict):
        raise APIError(400, 'Expected JSON object')
    ip = handler.client_address[0]  # Never trust arbitrary forwarded client addresses.
    if route == '/api/session':
        if set(data) - {'pageViewId'}:
            raise APIError(400, 'Session identifiers are generated by the server')
        page_view_id = data.get('pageViewId', '')
        if 'pageViewId' in data and (not isinstance(page_view_id, str) or not re.fullmatch(r'[0-9a-f]{32}', page_view_id)):
            raise APIError(400, 'Invalid page view identifier')
        cookie = None
        try:
            identifier = visit(db, handler, now)[1]
        except APIError:
            limit(db, 'visit-minute:'+ip, 120, 60, now)
            limit(db, 'visit-hour:'+ip, 600, 3600, now)
            db.execute('DELETE FROM public_sessions WHERE expires<?', (now,))
            db.execute('DELETE FROM game_sessions WHERE expires<?', (now-86400,))
            db.execute('DELETE FROM request_limits WHERE started<?', (now-86400,))
            token, identifier = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
            db.execute('INSERT INTO public_sessions VALUES (?, ?, ?, ?, 1, 0, ?)', (digest(token), identifier, now, now, now+21600))
            cookie = handler.make_cookie('ceva_visit', token, 21600, '/api')
        ensure_play_time_row(db, identifier)
        if page_view_id:
            record_page_view(db, page_view_id, identifier, handler.headers, now)
        return {'session': True}, cookie
    row = visit(db, handler, now)
    owner = row[0]
    if route == '/api/statistics':
        if set(data)-{'visible'} or type(data.get('visible', True)) is not bool:
            raise APIError(400, 'Client visit IDs and play durations are not accepted')
        if received_at < row[4]:
            return {'saved': True, 'superseded': True}, None
        changed = int(data.get('visible', True)) != row[3]
        if changed:
            limit(db, 'visibility:'+owner, 10, 60, now)
        if now-row[4] < 5 and not changed:
            return {'saved': True, 'throttled': True}, None
        credit(db, owner, received_at)
        db.execute('UPDATE public_sessions SET visible=?,last_write=? WHERE token_hash=?', (int(data.get('visible', True)), received_at, owner))
        return {'saved': True}, None
    limit(db, 'game-api:'+owner, 360, 60, now)
    if route == '/api/game/start':
        if set(data)-{'name', 'email', 'department'} or not isinstance(data.get('name'), str) or not 1 <= len(data['name'].strip()) <= 100 or not isinstance(data.get('email'), str) or len(data['email']) > 254 or '@' not in data['email']:
            raise APIError(400, 'Valid participant details required')
        if data.get('department') not in DEPARTMENTS:
            raise APIError(400, 'Select a valid department')
        limit(db, 'game-start:'+owner, 10, 60, now)
        return VerificationWork({'op':'plan','seed':secrets.token_urlsafe(32)}, owner, 'start', name=data['name'].strip(), email=data['email'].strip(), department=data['department']), None
    allowed = {'/api/game/stage': {'gameId', 'id'}, '/api/game/events': {'gameId', 'nonce', 'seq', 'events'}, '/api/game/end': {'gameId', 'nonce'}, '/api/game/finish': {'gameId'}}
    if route not in allowed or set(data)-allowed[route]:
        raise APIError(400, 'Client result fields are not accepted')
    identifier = data.get('gameId')
    game = db.execute('SELECT state,created FROM game_sessions WHERE id=? AND owner=? AND expires>?', (identifier, owner, now)).fetchone() if isinstance(identifier, str) else None
    if not game:
        raise APIError(401, 'Invalid or expired game session')
    state, created = json.loads(game[0]), game[1]
    def save():
        db.execute('UPDATE game_sessions SET state=? WHERE id=?', (json.dumps(state), identifier))
    if route == '/api/game/finish':
        if state['index'] != len(state['plan']['configs']) or state['active']:
            raise APIError(409, 'All stages must be verified first')
        if state['finished']:
            result = db.execute('SELECT payload FROM runs WHERE id=?', (identifier,)).fetchone()
            if not result:
                raise APIError(410, 'Result has been removed')
            return {'run': json.loads(result[0])}, None
        results = state['results']; attempts = sum(r['attempts'] for r in results)
        run = {'id': identifier, 'name': state['name'], 'email': state['email'], 'normalizedName': ' '.join(state['name'].lower().split()), 'score': sum(r['score'] for r in results), 'accuracy': round(sum(r['correct'] for r in results)/attempts*100) if attempts else 0, 'mistakes': sum(r['mistakes'] for r in results), 'minigameScores': {r['id']: r['score'] for r in results}, 'timestamp': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(now)), 'startedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(created)), 'verification': 'server-v1', 'runSeed': state['plan']['seed']}
        if state.get('department'):
            run['department'] = state['department']
        db.execute('INSERT INTO runs VALUES (?, ?)', (identifier, json.dumps(run)))
        db.execute('INSERT OR IGNORE INTO statistics_runs VALUES (?, ?, ?)', (identifier, state['name'], state['email']))
        state['finished'] = True; save()
        return {'run': run}, None
    # Only the identical last request can recover its lost acknowledgement.
    # Owner, expiry, allowed fields and per-visitor limits were checked above.
    if route == '/api/game/events':
        receipt = state.get('checkpoint_receipt')
        fingerprint = digest(json.dumps(data, sort_keys=True, separators=(',', ':'), allow_nan=False))
        if receipt and secrets.compare_digest(fingerprint, receipt['fingerprint']):
            return receipt['response'], None
    if route == '/api/game/end' and isinstance(data.get('nonce'), str):
        receipt = state.get('end_receipt')
        if receipt and secrets.compare_digest(digest(data['nonce']), receipt['nonce']):
            return {'result': receipt['result']}, None
    if state['finished'] or state['index'] >= len(state['plan']['configs']):
        raise APIError(409, 'Game already completed')
    config = state['plan']['configs'][state['index']]
    if route == '/api/game/stage':
        if state['active'] or data.get('id') != config['id']:
            raise APIError(409, 'Invalid stage sequence')
        nonce = secrets.token_urlsafe(24)
        state.update(active=True, started=now, nonce=digest(nonce), seq=0, events=[])
        state.pop('last_received', None)
        state.pop('checkpoint_receipt', None)
        db.execute('UPDATE public_sessions SET seen=?,visible=1,last_write=? WHERE token_hash=?', (now, now, owner))
        save()
        return {'nonce': nonce}, None
    if not state['active'] or not isinstance(data.get('nonce'), str) or not secrets.compare_digest(digest(data['nonce']), state['nonce']):
        raise APIError(409, 'Invalid stage checkpoint')
    elapsed = max(0, received_at-state['started'])
    if elapsed > config['time']+10:
        raise APIError(410, 'Stage expired')
    if route == '/api/game/events':
        events = data.get('events'); previous = state['events'][-1]['at'] if state['events'] else 0
        if type(data.get('seq')) is not int or data['seq'] != state['seq']+1 or not isinstance(events, list) or not 1 <= len(events) <= 400 or len(events)+len(state['events']) > 6000:
            raise APIError(400, 'Invalid action checkpoint')
        fields = {'pick': {'type','at','sku'}, 'sort': {'type','at','id','carrier'}, 'miss': {'type','at','id'}, 'place': {'type','at','id','x','y'}, 'load': {'type','at','id','index'}, 'toggle': {'type','at','value'}, 'submit': {'type','at','action'}, 'wrap': {'type','at','dt','y','holding'}}
        if len(json.dumps(state['events']))+len(json.dumps(events)) > 600000:
            raise APIError(400, 'Gameplay trace too large')
        for event in events:
            if not isinstance(event, dict) or not isinstance(event.get('type'), str) or event['type'] not in fields or set(event)-fields[event['type']] or len(json.dumps(event)) > 512:
                raise APIError(400, 'Invalid action format')
            if not isinstance(event, dict) or type(event.get('at')) not in (int,float) or not math.isfinite(event['at']) or not previous <= event['at'] <= min(config['time']*1000+100, elapsed*1000+150):
                raise APIError(400, 'Invalid action timing')
            previous = event['at']
        if elapsed*1000-previous > 2500:
            raise APIError(400, 'Stale gameplay checkpoint')
        state['events'].extend(events); state['seq'] += 1
        credit(db, owner, received_at, state=state)
        state['last_received'] = received_at
        nonce = secrets.token_urlsafe(24); state['nonce'] = digest(nonce)
        response = {'nonce': nonce, 'seq': state['seq']}
        state['checkpoint_receipt'] = {'fingerprint':fingerprint, 'response':response}
        save()
        return response, None
    if route == '/api/game/end':
        payload = {'op':'replay', 'config':config, 'task':state['plan']['tasks'][config['id']], 'events':state['events'], 'elapsed':min(elapsed,config['time']), 'completionElapsed':min(elapsed,config['time'],max(0,state.get('last_received',received_at)-state['started']))}
        return VerificationWork(payload, owner, 'end', game_id=identifier, expected_state=game[0], received_at=received_at), None
    raise APIError(404, 'Not found')


def complete_work(db, handler, work, result):
    now = time.time()
    row = visit(db, handler, now)
    if row[0] != work.owner:
        raise APIError(401, 'Invalid visitor session')
    if work.operation == 'start':
        identifier = secrets.token_urlsafe(24)
        credit(db, work.owner, now)
        db.execute('UPDATE game_sessions SET expires=? WHERE owner=? AND expires>?', (now, work.owner, now))
        state = {'plan':result,'index':0,'active':False,'name':work.name,'email':work.email,'department':work.department,'results':[],'finished':False}
        db.execute('INSERT INTO game_sessions VALUES (?,?,?,?,?)', (identifier,work.owner,now,now+2700,json.dumps(state)))
        return {'id':identifier,**result}, None
    game = db.execute('SELECT state FROM game_sessions WHERE id=? AND owner=? AND expires>?', (work.game_id,work.owner,now)).fetchone()
    if not game:
        raise APIError(401, 'Invalid or expired game session')
    # Another checkpoint/end/start can win during verification; never overwrite it.
    if game[0] != work.expected_state:
        receipt = json.loads(game[0]).get('end_receipt')
        if receipt and secrets.compare_digest(receipt['nonce'], json.loads(work.expected_state)['nonce']):
            return {'result':receipt['result']}, None
        raise APIError(409, 'Stage changed during verification')
    state = json.loads(game[0])
    credit(db, work.owner, work.received_at)
    state['end_receipt'] = {'nonce':state['nonce'], 'result':result}
    state['results'].append(result);state['index']+=1;state['active']=False
    db.execute('UPDATE game_sessions SET state=? WHERE id=?', (json.dumps(state),work.game_id))
    return {'result':result}, None
