"""Short-lived Chromium sessions, one isolated process per call."""
import asyncio
import base64
import hashlib
import re
import socket
import time
import uuid
from urllib.parse import urlsplit, quote_plus
from aiohttp import web
from playwright.async_api import async_playwright, Error

WIDTH, HEIGHT = 1152, 720
LIMIT = 6
sessions = {}

def target(text):
    text = text.strip()[:2048]
    if not text:
        return 'about:blank'
    if '://' not in text:
        text = 'https://'+text if '.' in text and ' ' not in text else 'https://www.google.com/search?q='+quote_plus(text)
    parsed = urlsplit(text)
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.port not in (443,None):
        raise ValueError()
    return text

def public(url):
    return url == 'about:blank' or url.startswith('https://')

async def route(r):
    if public(r.request.url):
        await r.continue_()
    else:
        await r.abort()

class Session:
    def __init__(self):
        self.lock=asyncio.Lock()
        self.seen=time.monotonic()
        self.browser=None
        self.active=None
        self.pages={}
        self.serial=0
        self.message=''
        self.snapshot=''
        self.captured=0
        self.prefix=uuid.uuid4().hex+'-'
        self.version=''
        self.jobs=set()

    async def open(self, pw):
        self.browser=await pw.chromium.launch(executable_path='/usr/bin/chromium',headless=True,
            proxy={'server':'http://call-gateway:3128','bypass':'<-loopback>'},
            args=['--disable-quic','--disable-background-networking','--disable-extensions',
                  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--mute-audio'])
        self.ctx=await self.browser.new_context(viewport={'width':WIDTH,'height':HEIGHT},
            locale='ru-RU',accept_downloads=False,service_workers='block',permissions=[])
        await self.ctx.route('**/*',route)
        self.ctx.on('page',self.add)
        await self.ctx.new_page()

    def schedule(self,job):
        task=asyncio.create_task(job)
        self.jobs.add(task)
        task.add_done_callback(self.jobs.discard)

    def add(self,page):
        if len(self.pages)>=LIMIT:
            self.schedule(page.close())
            return
        self.serial+=1
        number=self.serial
        self.pages[number]=page
        self.active=number
        self.captured=0
        page.on('close',lambda _:self.remove(number))
        page.on('download',lambda d:self.schedule(d.cancel()))

    def remove(self,number):
        self.pages.pop(number,None)
        if number==self.active:
            self.active=next(reversed(self.pages),None)
            self.captured=0

    async def navigate(self, page, action, text):
        try:
            if action=='go':
                await page.goto(text,wait_until='commit',timeout=15000)
            else:
                await getattr(page,action)(wait_until='commit',timeout=15000)
        except Error:
            if not page.is_closed():
                self.message='Страница недоступна. Проверьте адрес или попробуйте другой сайт.'

    async def handle(self,cmd):
        action=cmd.get('action','view')
        number=cmd.get('tab')
        self.seen=time.monotonic()
        if not self.pages:
            await self.ctx.new_page()
        page=self.pages[self.active]
        if action!='view':
            self.message=''
            self.captured=0
        if action=='new':
            if len(self.pages)>=LIMIT:
                self.message='В звонке можно открыть до шести вкладок.'
            else:
                await self.ctx.new_page()
        elif action=='select' and number in self.pages:
            self.active=number
            await self.pages[number].bring_to_front()
        elif action=='close' and number in self.pages:
            await self.pages[number].close()
            if not self.pages:
                await self.ctx.new_page()
        elif number==self.active:
            if action in ('go','go_back','go_forward','reload'):
                url=target(cmd.get('text','')) if action=='go' else ''
                self.schedule(self.navigate(page,action,url))
            elif action=='click':
                await page.mouse.click(min(WIDTH-1,max(0,int(cmd['x']))),min(HEIGHT-1,max(0,int(cmd['y']))))
            elif action=='scroll':
                await page.mouse.wheel(0,max(-1800,min(1800,int(cmd['y']))))
            elif action=='text':
                await page.keyboard.insert_text(cmd['text'][:1500])
            elif action=='key' and cmd['text'] in ('Enter','Backspace','Tab','Escape','Delete','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','Control+a'):
                await page.keyboard.press(cmd['text'])
        if action not in ('view','select','close','new'):
            await asyncio.sleep(.075)
        active=self.active
        page=self.pages[active]
        now=time.monotonic()
        if now-self.captured>.24:
            raw=await page.screenshot(type='jpeg',quality=72,timeout=3000)
            if active!=self.active:
                raise ValueError()
            self.version=self.prefix+str(active)+'-'+hashlib.sha256(raw).hexdigest()[:20]
            self.snapshot=base64.b64encode(raw).decode()
            self.captured=now
        tabs=[]
        for n,p in list(self.pages.items()):
            url=p.url if public(p.url) else 'about:blank'
            try:
                title=await asyncio.wait_for(p.title(),.35)
            except (Error,TimeoutError):
                title=''
            tabs.append(dict(id=n,title=title[:80] or urlsplit(url).hostname or 'Новая вкладка',url=url[:2048]))
        return dict(active=active,tabs=tabs,notice=self.message,version=self.version,
                    image=self.snapshot if cmd.get('version')!=self.version else '')

    async def close(self):
        for task in self.jobs:
            task.cancel()
        if self.browser:
            await self.browser.close()

async def execute(request):
    if request.remote!=await asyncio.to_thread(socket.gethostbyname,'call-gateway'):
        raise web.HTTPForbidden()
    room=request.match_info['room']
    if not re.fullmatch('[a-f0-9-]{36}',room):
        raise web.HTTPBadRequest()
    cmd=await request.json()
    if not isinstance(cmd,dict):
        raise web.HTTPBadRequest()
    if cmd.get("version") and (room not in sessions or not str(cmd["version"]).startswith(sessions[room].prefix)):
        return web.json_response({"stopped":True})
    if room not in sessions and len(sessions)>=3:
        raise web.HTTPServiceUnavailable()
    session=sessions.setdefault(room,Session())
    async with session.lock:
        if sessions.get(room) is not session:
            raise web.HTTPConflict()
        if cmd.get('action')=='stop':
            sessions.pop(room,None)
            await session.close()
            return web.json_response({'stopped':True})
        if not session.browser or not session.browser.is_connected():
            await session.open(request.app['pw'])
        try:
            return web.json_response(await session.handle(cmd))
        except (ValueError,TypeError,KeyError,AttributeError,Error):
            raise web.HTTPBadRequest()

async def cleanup():
    while True:
        await asyncio.sleep(10)
        for key,s in list(sessions.items()):
            if not s.lock.locked() and time.monotonic()-s.seen>60:
                sessions.pop(key)
                await s.close()

async def lifetime(app):
    async with async_playwright() as pw:
        app['pw']=pw
        task=asyncio.create_task(cleanup())
        yield
        task.cancel()
        await asyncio.gather(*(s.close() for s in sessions.values()),return_exceptions=True)

if __name__=='__main__':
    app=web.Application(client_max_size=8192)
    app.cleanup_ctx.append(lifetime)
    app.router.add_post('/{room}',execute)
    web.run_app(app,port=8097,access_log=None)

