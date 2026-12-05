#!/usr/bin/env python3
"""Add exact CineScore-rendered core/full comparison files to the active rhythm project."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import wave
from pathlib import Path


ROOT=Path(__file__).resolve().parents[2]
DEFAULT_PROJECT="Villain Reveal — Rhythm-First 30s"
OPTIONS=[("A","Distorted syncopation"),("B","Tamil-cinema-inspired 2+3+3"),("C","Industrial half-time 5+3")]
MODES=[("core","Core drums + bass, 8 bars"),("full","Full 30s arrangement")]
COLORS={"A":"#e6a15f","B":"#78b5d1","C":"#bd8fa4"}


def studio(port:int,*args:str)->dict:
    env=dict(os.environ,PORT=str(port))
    return json.loads(subprocess.check_output(["node","scripts/studio.mjs",*args],cwd=ROOT,env=env,text=True))


def main()->None:
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port",type=int,default=4318)
    parser.add_argument("--out",type=Path,default=Path("projects/villain-original/rhythm_first/exports"))
    parser.add_argument("--project-name",default=DEFAULT_PROJECT)
    args=parser.parse_args()
    exports=ROOT/args.out if not args.out.is_absolute() else args.out
    state=studio(args.port,"get")
    if state["project"]["name"]!=args.project_name:
        raise SystemExit(f"Active project is {state['project']['name']!r}, expected {args.project_name!r}; refusing to alter another project.")
    if any(t["id"].startswith("rhythm-preview-") for t in state["project"]["tracks"]):
        raise SystemExit("Preview tracks already exist; refusing to duplicate them.")

    previews=[]
    for letter,title in OPTIONS:
        for mode,mode_title in MODES:
            path=exports/f"demo_{letter}_{mode}.wav"
            if not path.is_file():
                raise SystemExit(f"Missing rendered preview: {path}")
            asset=studio(args.port,"upload",str(path))
            with wave.open(str(path),"rb") as wav:
                duration=wav.getnframes()/wav.getframerate()
                if wav.getframerate()!=48000 or wav.getnchannels()!=2 or wav.getsampwidth()!=3:
                    raise SystemExit(f"Expected 48 kHz stereo PCM24: {path}")
            track_id=f"rhythm-preview-{letter.lower()}-{mode}"
            label=f"Demo {letter} — {mode_title}"
            previews.append({
                "id":track_id,"name":label,"color":COLORS[letter],"gain":1,"pan":0,
                "mute":not (letter=="A" and mode=="core"),"solo":False,"kind":"audio",
                "clips":[{"id":f"{track_id}-clip","name":label,"asset":asset["id"],
                          "start":0,"offset":0,"duration":round(duration,6),"gain":1,"fadeIn":0,"fadeOut":0}],
                "source_path":str(path),"source_sha256":hashlib.sha256(path.read_bytes()).hexdigest(),
            })

    project=state["project"]
    project["loop"]=None
    project["duration"]=30
    project["buses"]=[{**bus,"mute":False} for bus in project.get("buses",[])]
    for track in project["tracks"]:
        track["mute"]=True
        track["solo"]=False
    timeline_tracks=[]
    for item in previews:
        saved={k:v for k,v in item.items() if k!="source_path" and k!="source_sha256"}
        timeline_tracks.append(saved)
    project["tracks"]=timeline_tracks+project["tracks"]
    payload={"revision":state["revision"],"project":project}
    tmp=Path("/tmp/rhythm_preview_import.json")
    tmp.write_text(json.dumps(payload))
    result=studio(args.port,"put",str(tmp),"Add core/full rhythm audition tracks")

    manifest_path=ROOT/"projects/villain-original/rhythm_first/production_manifest.json"
    manifest=json.loads(manifest_path.read_text())
    manifest["preview_tracks"]={
        "project_revision":result["revision"],
        "active_by_default":"Demo A — Core drums + bass, 8 bars",
        "one_active_only":True,
        "tracks":previews,
    }
    manifest_path.write_text(json.dumps(manifest,indent=2,ensure_ascii=False)+"\n")
    print(json.dumps({"project_id":state["projectId"],"project_name":project["name"],"revision":result["revision"],"preview_count":len(previews),"instrument_tracks":len(project["tracks"])-len(previews),"active_track":previews[0]["name"]},indent=2))


if __name__=="__main__":
    main()
