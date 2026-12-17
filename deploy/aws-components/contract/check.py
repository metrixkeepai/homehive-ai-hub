"""Exercise real services on the runner's internal network. Never print session data."""
import json, re, secrets, time, html
from urllib.request import Request, urlopen, HTTPRedirectHandler,build_opener
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse,parse_qs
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
def verify(email,seen=()):
    msg=retry(lambda: next((m for m in call(mail+'/messages')['messages'] if m['ID'] not in seen and any(x['Address']==email for x in m['To'])),None))
    text=call(mail+'/message/'+msg['ID'])['HTML']
    link=html.unescape(re.search(r'http://mk-auth:9999/verify\?[^"<>\s]+',text)[0])
    try:build_opener(NoRedirect).open(link,timeout=10)
    except HTTPError as e:
        assert e.code in (302,303) and 'error=' not in e.headers['Location']
        return parse_qs(urlparse(e.headers['Location']).fragment)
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
    # Two authenticated sessions exercise the same disposable API resource.
    base='http://mk-rest:3000'
    # Exercise typed JSON RPC and query-string conversion on the internal fixture.
    decimal=base+'/rpc/mk_decimal'
    for amount in (0, -0.125, 1.5e3, 0.000001, 1234567.5):
        assert call(decimal,{'amount':amount},token)==amount
    assert call(decimal+'?amount=1.25e2',token=token)==125
    for raw in (b'{"amount":1e}', b'{"amount":1.2.3}', b'{"amount":"invalid"}',
                b'{"amount":1e150000}', b'{"amount":1e-150000}'):
        req=Request(decimal,raw,headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
        try:
            with urlopen(req,timeout=5) as res:
                raise AssertionError('Invalid decimal accepted')
        except HTTPError as err:
            assert 400<=err.code<500,err.code
        assert call(decimal,{'amount':-5.25},token)==-5.25
    print('PASS bounded decimal RPC and malformed input with post-request liveness')
    table=base+'/mk_contract'
    rpc=base+'/rpc/mk_contract_count'
    assert call(rpc,{},token)==0
    denied(lambda:call(table,{'label':''},token))
    call(table,{'label':'first'},token)
    where=table+'?owner_id=eq.'+uid
    call(where,{'label':'updated'},token,'PATCH')
    mine=[{'owner_id':uid,'label':'updated'}]
    assert call(table,token=token)==mine and call(rpc,{},token)==1
    if n==0:
        other=uid
    else:
        foreign=table+'?owner_id=eq.'+other
        assert call(foreign,token=token)==[]
        denied(lambda:call(where,{'owner_id':other},token,'PATCH'))
        call(foreign,{'label':'outside'},token,'PATCH')
        call(foreign,token=token,method='DELETE')
        assert call(table,token=token)==mine
        assert call(table,token=first_token)==[{'owner_id':other,'label':'updated'}]
        call(where,token=token,method='DELETE')
        assert call(rpc,{},token)==0
        assert call(rpc,{},first_token)==1
        print('PASS CRUD, invoker RPC, malformed input rejection and cross-user isolation')
    replacement=secrets.token_hex(20)
    call(auth+'/user',{'password':replacement},token,'PUT')
    denied(login)
    credentials['password']=replacement
    session=login()
    call(auth+'/token?grant_type=refresh_token',{'refresh_token':session['refresh_token']})
    if n==0:
        time.sleep(2)
        seen={m['ID'] for m in call(mail+'/messages')['messages']}
        call(auth+'/recover',{'email':email})
        reset=verify(email,seen)
        assert reset['type']==['recovery']
        new=secrets.token_hex(20)
        call(auth+'/user',{'password':new},reset['access_token'][0],'PUT')
        denied(login)
        credentials['password']=new
        restored=login()
        assert restored['user']['id']==uid
        first_token=restored['access_token']
        print('PASS SMTP password recovery and old password rejection')
print('PASS two synthetic users, SMTP confirmation, password change, refresh, signed JWT and profile RLS')
