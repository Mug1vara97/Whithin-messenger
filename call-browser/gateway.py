"""Only CONNECT to public HTTPS origins. Browser network has no default route."""
import asyncio
import ipaddress
import re
import socket
from aiohttp import web, ClientSession, ClientTimeout

async def copy(reader, writer):
    while chunk := await asyncio.wait_for(reader.read(65536), 45):
        writer.write(chunk)
        await writer.drain()

async def connect(reader, writer):
    upstream = None
    tasks = []
    try:
        req = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 6)
        host = re.fullmatch(rb'CONNECT ([A-Za-z0-9.-]{1,253}):443 HTTP/1\.[01]',req.split(b'\r\n')[0])
        if not host:
            return
        domain = host[1].decode().lower().rstrip('.')
        if '.' not in domain or domain.endswith(('.internal','.localhost','.local','.whithin.ru')) or domain == 'whithin.ru':
            return
        answers = await asyncio.get_running_loop().getaddrinfo(domain,443,family=socket.AF_INET,type=socket.SOCK_STREAM)
        ip = ipaddress.ip_address(answers[0][4][0])
        if not ip.is_global or ip.is_multicast or ip.is_reserved or str(ip) == '2.59.41.26':
            return
        incoming, upstream = await asyncio.wait_for(asyncio.open_connection(str(ip),443),8)
        writer.write(b'HTTP/1.1 200 Connection Established\r\n\r\n')
        await writer.drain()
        tasks = [asyncio.create_task(copy(reader,upstream)), asyncio.create_task(copy(incoming,writer))]
        await asyncio.wait(tasks,return_when=asyncio.FIRST_COMPLETED)
    except (OSError,ValueError,asyncio.IncompleteReadError,asyncio.LimitOverrunError):
        pass
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks,return_exceptions=True)
        if upstream:
            upstream.close()
        writer.close()

async def relay(request):
    if request.remote != await asyncio.to_thread(socket.gethostbyname,'backend'):
        raise web.HTTPForbidden()
    path = request.path
    if not re.fullmatch(r'/[a-f0-9-]{36}/[a-f0-9-]{36}',path):
        raise web.HTTPBadRequest()
    client = request.app['client']
    async with client.get('http://voice-server:3099'+path) as check:
        room = await check.text()
        if check.status != 200 or not re.fullmatch('[a-f0-9-]{36}',room):
            raise web.HTTPForbidden()
    async with client.post('http://call-engine:8097/'+room,data=await request.read()) as result:
        return web.Response(body=await result.read(),status=result.status,content_type='application/json')

async def lifetime(app):
    async with ClientSession(timeout=ClientTimeout(total=9)) as client:
        app['client']=client
        async with await asyncio.start_server(connect,'0.0.0.0',3128,limit=16384):
            yield

if __name__ == '__main__':
    app=web.Application(client_max_size=8192)
    app.cleanup_ctx.append(lifetime)
    app.router.add_post('/{room}/{user}',relay)
    web.run_app(app,port=8098,access_log=None)

