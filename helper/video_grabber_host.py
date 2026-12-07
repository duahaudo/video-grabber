#!/usr/bin/env python3
import json
import os
import re
import shutil
import struct
import subprocess
import sys
from urllib.parse import urlparse

# Chrome starts native hosts with a minimal PATH that lacks Homebrew.
SEARCH_PATH = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")


def find(name):
    return shutil.which(name, path=SEARCH_PATH)


def read_message():
    header = sys.stdin.buffer.read(4)
    if len(header) < 4:
        return None
    return json.loads(sys.stdin.buffer.read(struct.unpack("<I", header)[0]))


def send(msg):
    data = json.dumps(msg).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)) + data)
    sys.stdout.buffer.flush()


def run(args):
    return subprocess.run(args, capture_output=True, text=True)


def ytdlp_version():
    ytdlp = find("yt-dlp")
    return run([ytdlp, "--version"]).stdout.strip() if ytdlp else None


def ping(_msg):
    version = ytdlp_version()
    send({"ok": version is not None, "ytdlp": version})


COOKIES = ["--cookies-from-browser", "chrome"]
LOGIN_ERROR = re.compile(r"sign in|log ?in|login|\bage\b|\bmembers\b|\bprivate\b|authenticat|confirm you.re not a bot", re.I)


def cookie_attempts(msg):
    # X refuses sensitive posts to logged-out clients, so it always uses the login. YouTube goes logged-out
    # first because Google may flag accounts used by download tools; login is only the retry.
    # macOS asks once for Keychain access to "Chrome Safe Storage".
    use_login = msg.get("useLogin", True)
    host = (urlparse(msg["url"]).hostname or "").removeprefix("www.").removeprefix("mobile.")
    if host in ("x.com", "twitter.com"):
        return [COOKIES] if use_login else [[]]
    return [[], COOKIES] if use_login else [[]]


def info(msg):
    for cookies in cookie_attempts(msg):
        result = run([find("yt-dlp"), *cookies, "-J", "--no-playlist", "--no-warnings", msg["url"]])
        if not result.returncode or not LOGIN_ERROR.search(result.stderr):
            break
    if result.returncode:
        send({"error": last_line(result.stderr)})
        return
    data = json.loads(result.stdout)
    heights = {f["height"] for f in data.get("formats", []) if f.get("height") and f.get("vcodec") != "none"}
    send({
        "id": data.get("id"),
        "title": data.get("title"),
        "duration": data.get("duration"),
        "thumbnail": data.get("thumbnail"),
        "heights": sorted(heights, reverse=True),
    })


def last_line(text):
    lines = [l for l in text.strip().splitlines() if l.strip()]
    return lines[-1] if lines else "unknown error"


def download_once(msg, cookies):
    job = msg["jobId"]
    height = int(msg["height"])
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", msg["filename"]).strip() or "video"
    out = os.path.join(os.path.expanduser("~/Downloads"), name + ".%(ext)s")
    fmt = f"bv*[height<={height}]+ba/b[height<={height}]/b"
    cmd = [
        find("yt-dlp"), *cookies, "--no-playlist", "-f", fmt, "-S", "vcodec:h264,res,acodec:m4a", "--merge-output-format", "mp4",
        "--ffmpeg-location", find("ffmpeg") or "", "--newline", "--progress",
        "--progress-template", "download:VG %(progress._percent_str)s",
        "-o", out, "--print", "after_move:filepath", msg["url"],
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    stream, last, path = 0, 0.0, None
    for line in proc.stdout:
        line = line.strip()
        if line.startswith("VG "):
            match = re.search(r"([\d.]+)%", line)
            if not match:
                continue
            pct = float(match.group(1))
            if pct < last - 20:  # video and audio download as two passes
                stream += 1
            last = pct
            send({"type": "progress", "jobId": job, "percent": pct * 0.9 if stream == 0 else 90 + pct * 0.1})
        elif line.startswith("/"):
            path = line
    err = proc.stderr.read()
    return (path if proc.wait() == 0 else None), err


def download(msg):
    for cookies in cookie_attempts(msg):
        path, err = download_once(msg, cookies)
        if path or not LOGIN_ERROR.search(err):
            break
    if path:
        send({"type": "done", "jobId": msg["jobId"], "path": path})
    else:
        send({"type": "error", "jobId": msg["jobId"], "error": last_line(err)})


def reveal(msg):
    run(["open", "-R", msg["path"]])
    send({"ok": True})


def update(_msg):
    brew = find("brew")
    if not brew:
        send({"ok": False, "output": "Homebrew not found"})
        return
    result = run([brew, "upgrade", "yt-dlp"])
    tail = "\n".join((result.stdout + result.stderr).strip().splitlines()[-5:])
    send({"ok": result.returncode == 0, "output": tail, "ytdlp": ytdlp_version()})


HANDLERS = {"ping": ping, "info": info, "download": download, "reveal": reveal, "update": update}

if __name__ == "__main__":
    while (message := read_message()) is not None:
        try:
            HANDLERS[message["type"]](message)
        except Exception as e:  # keep the port alive and report instead of dying silently
            send({"type": "error", "jobId": message.get("jobId"), "error": str(e)})
