#!/usr/bin/env python3
"""Submit local ACE-Step jobs through its loopback REST API."""
from __future__ import annotations

import argparse
import json
import subprocess
import time
import uuid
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


def request_with_audio(base: str, route: str, payload: dict, audio: Path, timeout: int = 3600) -> dict:
    boundary = "----CineScore" + uuid.uuid4().hex
    chunks: list[bytes] = []
    for key, value in payload.items():
        chunks.extend([
            f"--{boundary}\r\n".encode(),
            f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode(),
            str(value).encode(), b"\r\n",
        ])
    chunks.extend([
        f"--{boundary}\r\n".encode(),
        f'Content-Disposition: form-data; name="src_audio"; filename="{audio.name}"\r\n'.encode(),
        b"Content-Type: audio/wav\r\n\r\n", audio.read_bytes(), b"\r\n",
        f"--{boundary}--\r\n".encode(),
    ])
    req = urllib.request.Request(base.rstrip("/") + route, data=b"".join(chunks),
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.URLError as exc:
        raise SystemExit(f"Cannot reach local ACE-Step API at {base}: {exc}") from exc


def wait_for_task(base: str, task_id: str) -> dict:
    started = time.perf_counter()
    while time.perf_counter() - started < 1800:
        result = request(base, "/query_result", {"task_id_list": json.dumps([task_id])})["data"][0]
        if result.get("status") in (1, 2):
            if result.get("status") != 1:
                raise SystemExit(result.get("progress_text", "ACE-Step job failed"))
            return result
        print(result.get("progress_text", "working"), flush=True)
        time.sleep(2)
    raise SystemExit(f"ACE-Step job timed out: {task_id}")


def save_audio(base: str, item: dict, out: Path) -> None:
    audio_url = urllib.parse.urljoin(base.rstrip("/") + "/", item["file"])
    out.parent.mkdir(parents=True, exist_ok=True)
    downloaded = out if out.suffix.lower() != ".wav" else out.with_suffix(".mp3")
    with urllib.request.urlopen(audio_url, timeout=1800) as response:
        downloaded.write_bytes(response.read())
    if out.suffix.lower() == ".wav":
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(downloaded),
            "-ar", "48000", "-ac", "2", "-c:a", "pcm_s24le", str(out),
        ], check=True)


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
    repaint = sub.add_parser("repaint", help="Replace a source-audio time segment with ACE-Step")
    repaint.add_argument("--source", type=Path, required=True)
    repaint.add_argument("--start", type=float, required=True)
    repaint.add_argument("--end", type=float, required=True)
    repaint.add_argument("--prompt", required=True)
    repaint.add_argument("--out", type=Path, required=True)
    repaint.add_argument("--bpm", type=int, default=96)
    repaint.add_argument("--key", default="D Phrygian")
    repaint.add_argument("--seed", type=int, default=93007)
    repaint.add_argument("--steps", type=int, default=8)
    repaint.add_argument("--crossfade", type=float, default=0.4)
    args = parser.parse_args()

    if args.command == "health":
        print(json.dumps(request(args.base_url, "/health"), indent=2))
        return

    if args.command == "repaint":
        source = args.source.resolve()
        if not source.is_file():
            raise SystemExit(f"Source audio not found: {source}")
        if args.end <= args.start:
            raise SystemExit("--end must be greater than --start")
        payload = {
            "prompt": args.prompt,
            "thinking": False,
            "bpm": args.bpm,
            "key_scale": args.key,
            "time_signature": "4/4",
            "inference_steps": args.steps,
            "guidance_scale": 3.0,
            "use_random_seed": False,
            "seed": args.seed,
            "task_type": "repaint",
            "repainting_start": args.start,
            "repainting_end": args.end,
            "repaint_mode": "balanced",
            "repaint_strength": 0.65,
            "repaint_wav_crossfade_sec": args.crossfade,
            "batch_size": 1,
            "model": "acestep-v15-turbo",
        }
        submitted = request_with_audio(args.base_url, "/release_task", payload, source)
        task_id = submitted["data"]["task_id"]
        result = wait_for_task(args.base_url, task_id)
        item = json.loads(result["result"])[0]
        save_audio(args.base_url, item, args.out)
        report = {
            "task_id": task_id,
            "model": "ACE-Step 1.5 Turbo + local 0.6B LM",
            "task_type": "repaint",
            "source": str(source),
            "segment_seconds": [args.start, args.end],
            "crossfade_seconds": args.crossfade,
            "prompt": args.prompt,
            "seed": args.seed,
            "generation_info": item.get("generation_info"),
            "output": str(args.out.resolve()),
        }
        args.out.with_suffix(args.out.suffix + ".json").write_text(json.dumps(report, indent=2))
        print(json.dumps(report, indent=2))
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
    result = wait_for_task(args.base_url, task_id)
    item = json.loads(result["result"])[0]
    save_audio(args.base_url, item, args.out)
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
