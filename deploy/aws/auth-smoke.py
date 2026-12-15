"""Exercise real services on the runner's internal network. Never print session data."""
import json, re, secrets, time, html
from urllib.request import Request, urlopen, HTTPRedirectHandler,build_opener
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
auth='http://mk-auth:9999'
mail='http://mk-smtp:8025/api/v1'
rest='http://mk-rest:3000/profiles?select=id'
def call(url,data=None,token=None,method=None):
    headers={'Content-Type':'application/json'}
    if token:headers['Authorization']='Bearer '+token
    with urlopen(Request(url,None if data is None else json.dumps(data).encode(),headers,method=method),timeout=8) as r:
        raw=r.read()
        return json.loads(raw) if raw else None
def retry(fn):
    for _ in range(40):
        try:
            x=fn()
            if x:return x
        except (URLError,TimeoutError):pass
        time.sleep(1)
    raise RuntimeError('Service or local delivery unavailable')
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args):return None
def verify(email):
    msg=retry(lambda: next((m for m in call(mail+'/messages')['messages'] if any(x['Address']==email for x in m['To'])),None))
    text=call(mail+'/message/'+msg['ID'])['HTML']
    link=html.unescape(re.search(r'http://mk-auth:9999/verify\?[^"<>\s]+',text)[0])
    try:build_opener(NoRedirect).open(link,timeout=10)
    except HTTPError as e:
        assert e.code in (302,303) and 'error=' not in e.headers['Location']
def denied(fn):
    try:fn()
    except HTTPError as e:
        assert e.code in (400,401,403,422)
        return
    raise AssertionError('Unexpected access')
retry(lambda:call(auth+'/health'))
for n in range(2):
    email=f'qa{n}@example.test'
    credentials={'email':email,'password':secrets.token_hex(18)}
    call(auth+'/signup',credentials)
    login=lambda:call(auth+'/token?grant_type=password',credentials)
    denied(login)
    verify(email)
    session=login()
    token=session['access_token']
    uid=session['user']['id']
    assert call(rest,token=token)==[{'id':uid}]
    denied(lambda:call(rest,token=token[:-5]+'xxxxx'))
    replacement=secrets.token_hex(20)
    call(auth+'/user',{'password':replacement},token,'PUT')
    denied(login)
    credentials['password']=replacement
    session=login()
    call(auth+'/token?grant_type=refresh_token',{'refresh_token':session['refresh_token']})
print('PASS two synthetic users, SMTP confirmation, password change, refresh, signed JWT and profile RLS')
