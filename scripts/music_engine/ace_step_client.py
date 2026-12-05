#!/usr/bin/env python3
"""Submit local ACE-Step jobs through its loopback REST API."""
from __future__ import annotations

import argparse
import json
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


def request(base: str, route: str, payload: dict | None = None, timeout: int = 3600) -> dict:
    body = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(base.rstrip("/") + route, data=body, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.URLError as exc:
        raise SystemExit(f"Cannot reach local ACE-Step API at {base}: {exc}") from exc


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8017")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("health")
    gen = sub.add_parser("generate")
    gen.add_argument("--prompt", required=True)
    gen.add_argument("--out", type=Path, required=True)
    gen.add_argument("--duration", type=float, default=15)
    gen.add_argument("--bpm", type=int, default=96)
    gen.add_argument("--key", default="D Phrygian")
    gen.add_argument("--seed", type=int, default=91024)
    gen.add_argument("--steps", type=int, default=8)
    gen.add_argument("--thinking", action=argparse.BooleanOptionalAction, default=True)
    args = parser.parse_args()

    if args.command == "health":
        print(json.dumps(request(args.base_url, "/health"), indent=2))
        return

    payload = {
        "prompt": args.prompt,
        "thinking": args.thinking,
        "bpm": args.bpm,
        "key_scale": args.key,
        "time_signature": "4/4",
        "inference_steps": args.steps,
        "guidance_scale": 3.0,
        "use_random_seed": False,
        "seed": args.seed,
        "audio_duration": args.duration,
        "batch_size": 1,
        "task_type": "text2music",
        "lyrics": "",
        "model": "acestep-v15-turbo",
    }
    submitted = request(args.base_url, "/release_task", payload)
    task_id = submitted["data"]["task_id"]
    started = time.perf_counter()
    while time.perf_counter() - started < 1800:
        result = request(args.base_url, "/query_result", {"task_id_list": json.dumps([task_id])})["data"][0]
        if result.get("status") in (1, 2):
            break
        print(result.get("progress_text", "working"), flush=True)
        time.sleep(2)
    else:
        raise SystemExit(f"ACE-Step job timed out: {task_id}")
    if result.get("status") != 1:
        raise SystemExit(result.get("progress_text", "ACE-Step job failed"))

    item = json.loads(result["result"])[0]
    audio_url = urllib.parse.urljoin(args.base_url.rstrip("/") + "/", item["file"])
    args.out.parent.mkdir(parents=True, exist_ok=True)
    downloaded = args.out if args.out.suffix.lower() != ".wav" else args.out.with_suffix(".mp3")
    with urllib.request.urlopen(audio_url, timeout=1800) as response:
        downloaded.write_bytes(response.read())
    if args.out.suffix.lower() == ".wav":
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(downloaded),
            "-ar", "48000", "-ac", "2", "-c:a", "pcm_s24le", str(args.out),
        ], check=True)
    report = {
        "task_id": task_id,
        "model": "ACE-Step 1.5 Turbo + local 0.6B LM",
        "prompt": args.prompt,
        "seed": args.seed,
        "duration_seconds": args.duration,
        "bpm": args.bpm,
        "key_scale": args.key,
        "generation_info": item.get("generation_info"),
        "output": str(args.out.resolve()),
    }
    args.out.with_suffix(args.out.suffix + ".json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
