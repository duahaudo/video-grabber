import json
import os
import struct
import subprocess
import sys

HOST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "video_grabber_host.py")


def call(proc, msg):
    data = json.dumps(msg).encode()
    proc.stdin.write(struct.pack("<I", len(data)) + data)
    proc.stdin.flush()
    size = struct.unpack("<I", proc.stdout.read(4))[0]
    return json.loads(proc.stdout.read(size))


proc = subprocess.Popen([sys.executable, HOST], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
pong = call(proc, {"type": "ping"})
assert pong["ok"] and pong["ytdlp"], pong
meta = call(proc, {"type": "info", "url": "https://www.youtube.com/watch?v=jNQXAC9IVRw"})
assert meta["id"] == "jNQXAC9IVRw" and meta["heights"] == sorted(meta["heights"], reverse=True), meta
assert meta["title"] and meta["duration"], meta
proc.stdin.close()
proc.wait()
print("ok", pong["ytdlp"], meta["title"], meta["heights"])
