import pytest
import takt_spotify as spotify
from app import create_app

TRACK = '0VjIjW4GlUZAMYd2vXMi3b'
COVER = 'https://i.scdn.co/image/' + 'a' * 40

@pytest.fixture
def client(tmp_path, monkeypatch):
    spotify.metadata.cache_clear()
    app = create_app({'TESTING': True, 'DATABASE': str(tmp_path/'audit.sqlite3'), 'UPLOAD_FOLDER': str(tmp_path/'uploads'), 'SECRET_KEY':'fixture'})
    yield app.test_client()
    spotify.metadata.cache_clear()

def login(client):
    assert client.post('/api/auth/demo').status_code == 200

def test_track_card_and_cover_are_authenticated_cached_and_same_origin(client, monkeypatch):
    calls=[]
    def fetch(url, limit):
        calls.append(url)
        if url == COVER:return b'fixture-image', 'image/jpeg'
        return (f'<meta property="og:title" content="Song &amp; title"><meta content="Artist · Album · Song" property="og:description"><meta property="og:image" content="{COVER}">'.encode(), 'text/html')
    monkeypatch.setattr(spotify,'fetch',fetch)
    path=f'/api/link-preview/spotify/track/{TRACK}'
    assert client.get(path).status_code==401
    assert client.get(path+'/cover').status_code==401
    assert not calls
    login(client)
    assert client.get(path).json=={'title':'Song & title','artist':'Artist','cover_url':path+'/cover'}
    assert client.get(path).status_code==200
    assert calls==[f'https://open.spotify.com/track/{TRACK}']
    response=client.get(path+'/cover')
    assert response.status_code==200 and response.data==b'fixture-image'
    assert response.headers['X-Content-Type-Options']=='nosniff'

@pytest.mark.parametrize('url',['http://i.scdn.co/image/'+'a'*40,'https://evil.test/image/'+'a'*40,'https://i.scdn.co.evil.test/image/'+'a'*40,'https://user@i.scdn.co/image/'+'a'*40,'https://i.scdn.co:443/image/'+'a'*40,'https://i.scdn.co:bad/image/'+'a'*40,'https://i.scdn.co/image/'+'a'*40+'?x=1','https://i.scdn.co/image/../../private'])
def test_rejects_arbitrary_cover_urls(url):
    assert spotify.cover_url(url)==''

def test_invalid_track_and_network_failure_keep_bounded_route(client,monkeypatch):
    login(client)
    def fail(url,limit):raise OSError('network')
    monkeypatch.setattr(spotify,'fetch',fail)
    assert client.get('/api/link-preview/spotify/track/not-a-track').status_code==404
    assert client.get(f'/api/link-preview/spotify/track/{TRACK}').status_code==502
    assert client.get(f'/api/link-preview/spotify/track/{TRACK}/cover').status_code==502

def test_html_cover_is_not_served(client,monkeypatch):
    login(client)
    def fetch(url,limit):
        if url==COVER:return b'<script>bad</script>','text/html'
        return f'<meta property="og:title" content="Track"><meta property="og:image" content="{COVER}">'.encode(),'text/html'
    monkeypatch.setattr(spotify,'fetch',fetch)
    assert client.get(f'/api/link-preview/spotify/track/{TRACK}/cover').status_code==502

def test_redirects_and_oversized_responses_are_rejected(monkeypatch):
    assert spotify.NoRedirects().redirect_request(None,None,None,None,None,None) is None
    class Upstream:
        def __enter__(self):return self
        def __exit__(self,*args):pass
        def read(self,size):return b'x'*size
    class Opener:
        def open(self,request,timeout):assert timeout==4;return Upstream()
    monkeypatch.setattr(spotify,'build_opener',lambda *args:Opener())
    with pytest.raises(ValueError):spotify.fetch('https://open.spotify.com/track/'+TRACK,20)
