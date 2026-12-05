#!/usr/bin/env python3
"""Use ACE-Step's local 0.6B audio-understanding path on a generated WAV."""
from __future__ import annotations

import argparse
import json
import time
import urllib.request
import uuid
from pathlib import Path


def post_json(base: str, route: str, payload: dict) -> dict:
    data = json.dumps(payload).encode()
    req = urllib.request.Request(base.rstrip("/") + route, data=data,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=1800) as response:
        return json.load(response)


def submit_audio(base: str, audio: Path) -> dict:
    boundary = "----CineScore" + uuid.uuid4().hex
    fields = {"full_analysis_only": "true", "task_type": "text2music"}
    chunks: list[bytes] = []
    for key, value in fields.items():
        chunks.extend([
            f"--{boundary}\r\n".encode(),
            f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode(),
            value.encode(), b"\r\n",
        ])
    chunks.extend([
        f"--{boundary}\r\n".encode(),
        f'Content-Disposition: form-data; name="src_audio"; filename="{audio.name}"\r\n'.encode(),
        b"Content-Type: audio/wav\r\n\r\n", audio.read_bytes(), b"\r\n",
        f"--{boundary}--\r\n".encode(),
    ])
    req = urllib.request.Request(
        base.rstrip("/") + "/release_task", data=b"".join(chunks),
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    with urllib.request.urlopen(req, timeout=1800) as response:
        return json.load(response)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--base-url", default="http://127.0.0.1:8017")
    args = parser.parse_args()
    audio = args.audio.resolve()
    if not audio.is_file():
        raise SystemExit(f"Audio file not found: {audio}")
    submitted = submit_audio(args.base_url, audio)
    task_id = submitted["data"]["task_id"]
    started = time.perf_counter()
    while time.perf_counter() - started < 900:
        result = post_json(args.base_url, "/query_result", {"task_id_list": json.dumps([task_id])})["data"][0]
        if result.get("status") in (1, 2):
            break
        print(result.get("progress_text", "analysing"), flush=True)
        time.sleep(2)
    else:
        raise SystemExit(f"ACE-Step audio analysis timed out: {task_id}")
    if result.get("status") != 1:
        raise SystemExit(result.get("progress_text", "audio analysis failed"))
    payload = json.loads(result["result"])[0]
    report = {
        "source_audio": str(audio),
        "mode": "ACE-Step full_analysis_only via local 0.6B LM + local audio encoder",
        "reported_structure": payload,
        "elapsed_seconds": round(time.perf_counter() - started, 3),
    }
    out = args.out or audio.with_suffix(audio.suffix + ".analysis.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
