#!/usr/bin/env python3
"""Independent aiortc smoke test using only relay candidates on local coturn."""
import asyncio
import os
from pathlib import Path
import re
import sys

from aiortc import (
    AudioStreamTrack, RTCConfiguration, RTCIceServer, RTCPeerConnection, RTCSessionDescription, VideoStreamTrack,
)

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from takt_calls import routes  # noqa: E402


def endpoint(secret):
    url = os.environ["TAKT_FIXTURE_TURN"]
    if not re.fullmatch(r"turn:127\.0\.0\.1:\d{4,5}\?transport=(tcp|udp)", url):
        raise ValueError("Use the disposable loopback fixture only")
    result = routes({"STUN_URLS":"", "TURN_URLS":url, "TURN_SECRET":secret})
    return RTCPeerConnection(RTCConfiguration(iceServers=[RTCIceServer(**result["ice_servers"][0])]))


def relay_only(description):
    lines = []
    for line in description.sdp.splitlines():
        if line.startswith("a=candidate:") and " typ relay " not in line:
            continue
        if line.startswith("a=candidate:") and line.split()[4] != "127.0.0.1":
            raise AssertionError("Expected a loopback relay")
        lines.append(line)
    if not any(line.startswith("a=candidate:") and " typ relay " in line for line in lines):
        raise AssertionError("No TURN allocation")
    return RTCSessionDescription(sdp="\r\n".join(lines)+"\r\n",type=description.type)


async def test():
    secret = sys.stdin.read().strip()
    participants = [endpoint(secret),endpoint(secret)]
    inbound = []
    for peer in participants:
        peer.on("track",inbound.append)
        peer.addTrack(AudioStreamTrack())
        peer.addTrack(VideoStreamTrack())
    a, b = participants
    try:
        await a.setLocalDescription(await a.createOffer())
        await b.setRemoteDescription(relay_only(a.localDescription))
        await b.setLocalDescription(await b.createAnswer())
        await a.setRemoteDescription(relay_only(b.localDescription))
        assert len(inbound)==4
        async def collect(track):
            first = await track.recv()
            second = await track.recv()
            assert second.pts > first.pts
            if track.kind == "audio":
                assert second.samples > 0
            else:
                assert second.width > 0 and second.height > 0
            return track.kind
        types = await asyncio.wait_for(asyncio.gather(*(collect(track) for track in inbound)), timeout=15)
        assert types.count("audio") == 2 and types.count("video") == 2
        assert all(p.connectionState=="connected" for p in participants)
        print("Independent aiortc TURN", os.environ["TAKT_FIXTURE_TURN"].split("=")[1], "OK, 2 audio + 2 video streams")
    finally:
        await asyncio.gather(*(p.close() for p in participants))


if __name__=="__main__":
    asyncio.run(test())
