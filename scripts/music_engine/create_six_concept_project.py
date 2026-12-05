#!/usr/bin/env python3
"""Create a new CineScore workspace with six aligned villain concept auditions."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
COLORS = ["#e6a15f", "#78b5d1", "#c985a8", "#aaa0e5", "#b88a64", "#83b4a0"]


def studio(port: int, *args: str) -> dict:
    env = dict(os.environ, PORT=str(port))
    raw = subprocess.check_output(["node", "scripts/studio.mjs", *args], cwd=ROOT, env=env, text=True)
    return json.loads(raw)


def api(base: str, route: str, token: str | None = None, payload: dict | None = None) -> dict:
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(base.rstrip("/") + route, data=data, headers=headers)
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--concept-dir", type=Path, default=Path("projects/villain-original/model-demos/six_concepts/sample_enhanced"))
    parser.add_argument("--port", type=int, default=4318)
    parser.add_argument("--name", default="Villain Reveal — Six Concept Comparison")
    args = parser.parse_args()
    concept_dir = (ROOT / args.concept_dir).resolve() if not args.concept_dir.is_absolute() else args.concept_dir.resolve()
    summary = json.loads((concept_dir / "six_concepts_sample_layer_summary.json").read_text())
    concepts = summary["concepts"]
    if len(concepts) != 6:
        raise SystemExit(f"Expected six enhanced concepts, found {len(concepts)}")

    previous = studio(args.port, "get")
    workspaces = api(f"http://127.0.0.1:{args.port}", "/api/projects")
    if any(w["name"] == args.name for w in workspaces):
        raise SystemExit(f"A project named {args.name!r} already exists; refusing to overwrite it.")

    assets: list[dict] = []
    for concept in concepts:
        path = ROOT / concept["output"]
        asset_id = studio(args.port, "upload", str(path))
        assets.append({"concept_id": concept["concept_id"], "path": str(path), "asset_id": asset_id["id"]})

    tracks = []
    for index, (concept, asset) in enumerate(zip(concepts, assets), start=1):
        title = next(x["title"] for x in json.loads((ROOT / "projects/villain-original/model-demos/six_concepts/six_concepts_manifest.json").read_text())["concepts"] if x["id"] == concept["concept_id"])
        track_id = f"six-concept-{index:02d}"
        clip_name = f"{index:02d} — {title}"
        tracks.append({
            "id": track_id,
            "name": clip_name,
            "color": COLORS[index - 1],
            "gain": 1,
            "pan": 0,
            "mute": index != 1,
            "solo": False,
            "kind": "audio",
            "clips": [{
                "id": f"{track_id}-clip",
                "name": clip_name,
                "asset": asset["asset_id"],
                "start": 0,
                "offset": 0,
                "duration": 15,
                "gain": 1,
                "fadeIn": 0,
                "fadeOut": 0,
            }],
        })

    template = previous["project"]
    project = {
        "name": args.name,
        "bpm": 96,
        "key": "D Phrygian",
        "fps": template.get("fps", 24),
        "duration": 15,
        "master": 1,
        "markers": [
            {"id": "audition-start", "name": "Concept 01 active — mute one before unmuting another", "time": 0},
            {"id": "audition-end", "name": "End of 15-second sketches", "time": 15},
        ],
        "loop": None,
        "video": None,
        "buses": [],
        "tracks": tracks,
    }
    session = api(f"http://127.0.0.1:{args.port}", "/api/session")
    created = api(f"http://127.0.0.1:{args.port}", "/api/projects", session["token"], {
        "globalRevision": previous["globalRevision"],
        "label": "Create six-concept villain audition workspace",
        "project": project,
    })
    verify = api(f"http://127.0.0.1:{args.port}", "/api/projects")
    old_still_saved = any(w["id"] == previous["projectId"] and w["name"] == previous["project"]["name"] for w in verify)
    if not old_still_saved:
        raise RuntimeError("Previous project workspace was not preserved after comparison-project creation")

    manifest_path = ROOT / "projects/villain-original/model-demos/six_concepts/six_concepts_manifest.json"
    manifest = json.loads(manifest_path.read_text())
    manifest["comparison_project"] = {
        "project_id": created["projectId"], "name": created["project"]["name"],
        "revision": created["revision"], "previous_project_id": previous["projectId"],
        "previous_project_name": previous["project"]["name"], "previous_project_preserved": old_still_saved,
        "asset_ids": assets,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2))
    print(json.dumps(manifest["comparison_project"], indent=2))


if __name__ == "__main__":
    main()
