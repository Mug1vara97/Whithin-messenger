import json, time, urllib.request, uuid
url='http://call-engine:8097/'+str(uuid.uuid4())
def send(action='view',**kw):
    req=urllib.request.Request(url,json.dumps(dict(action=action,**kw)).encode(),headers={'Content-Type':'application/json'})
    return json.load(urllib.request.urlopen(req,timeout=22))
try:
    assert send()['active']==1
    send('go',tab=1,text='https://example.org')
    for _ in range(16):
        time.sleep(.6)
        result=send()
        if 'Example Domain' in result['tabs'][0]['title']:
            break
    print('HTTPS',result['tabs'][0]['title'][:45],len(result['image']),result['notice'])
    assert 'Example Domain' in result['tabs'][0]['title'] and result['image']
    assert len(send('new')['tabs'])==2
    assert send('select',tab=1)['active']==1
    assert len(send('close',tab=2)['tabs'])==1
    print('Chromium tabs, navigation and rendering OK')
finally:
    send('stop')

