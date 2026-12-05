#!/usr/bin/env python3
"""Build a separate 30s rhythm-first CineScore project from local sampled instruments.

The 8-bar core previews contain only drums and bass. Full previews add the hook and
short cinematic accents in bars 9-16. Everything is rendered through CineScore's
own sampleMap engine; no ACE-Step output or foundation-model weights are used here.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import subprocess
import tempfile
import urllib.request
import wave
from pathlib import Path

import mido


ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / "samples/catalog.sqlite"
SAMPLE_ROOT = ROOT / "samples"
BPM = 132
TPQN = 480
BEAT_SEC = 60.0 / BPM
STEP_SEC = BEAT_SEC / 4.0
BAR_SEC = BEAT_SEC * 4.0
CORE_END = BAR_SEC * 8.0
PROJECT_END = 30.0

SAMPLE_IDS = {
    "kick": "smp_f5c4a0fb2790ae0790728a08e8f1752a33dacc4f",
    "kick_alt": "smp_5b72cfcb0ae6c9facedfa94227787019ff4cc688",
    "snare": "smp_06190371988991c700e6c1e6ca7504eea9b26cd4",
    "snare_alt": "smp_0cae3f82281ced355ed26ebe6f71b90e6f8edf9c",
    "hat_closed": "smp_bb50bd47fab548c41c33fc091e8aa05beeaf6912",
    "hat_open": "smp_ec83bc92d7e970491ba8900b1dc7274029fad73c",
    "tom_high": "smp_5f96934494a71daf149064c5287b0b18f8befaef",
    "tom_low": "smp_20f14fce2a2779464f2d728f505a8073f65522de",
    "darbuka": "smp_b56f0f2063d4985397b1028b26c091e77f775f14",
    "sub_c1": "smp_ed5b935eed0c215b687cbc7863438809694b4c96",
    "sub_g1": "smp_b3251b4ed0ca76f79a86a67d9cc64d938332ae4e",
    "bass_a1": "smp_578ae19eabd39a8deab2d480492b9e76f838893c",
    "bass_e1": "smp_886ba842fc973ede12054ded8002f08f4c7b2f9b",
    "bass_e2": "smp_cfcfa731e2ee8dd658d2662d623401c05fa7745a",
    "fuzz": "smp_3ca445c374bc05430c679defc9cacc8e0ad23684",
    "brass_bb3": "smp_1170cc4d9a70ab637e505ebd04528094d14271aa",
    "brass_f4": "smp_6c8579d0ef90d2d1f555513432bcafc2b44ca9c3",
    "psaltery_d4": "smp_c7da902f77a64d11710fd538794ff17823c0ded1",
    "psaltery_d5": "smp_5ac8007c72e2db052fe1d2960f23f21e5e7929cc",
    "timpani": "smp_ce257351e97df71b0c302beebde3d14ce268e6de",
    "metal_big": "smp_c76ed72f7b193e470a96b74042eefff8e3f7f42d",
    "metal_massive": "smp_39d1d0181bc691962a0b7facf1317f9b5e662067",
    "metal_heavy": "smp_1a68f4daa29bb9891b12aa500e4ed85d23d07baa",
    "impact": "smp_88e6382f09a13cfa637279a6c5124d6079236774",
    "thrum_texture": "smp_3ca445c374bc05430c679defc9cacc8e0ad23684",
}

DEMOS = {
    "A": {"name": "Distorted syncopation · 3+3+2", "core_bus": "demo-a-core", "layer_bus": "demo-a-layers"},
    "B": {"name": "World-percussion call · 2+3+3", "core_bus": "demo-b-core", "layer_bus": "demo-b-layers"},
    "C": {"name": "Industrial half-time · 5+3", "core_bus": "demo-c-core", "layer_bus": "demo-c-layers"},
}


def run_studio(port: int, *args: str) -> dict:
    env = dict(os.environ, PORT=str(port))
    return json.loads(subprocess.check_output(["node", "scripts/studio.mjs", *args], cwd=ROOT, env=env, text=True))


def api(base: str, route: str, token: str | None = None, payload: dict | None = None) -> dict:
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(base.rstrip("/") + route, data=data, headers=headers)
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def catalog_rows() -> dict[str, dict]:
    import sqlite3

    db = sqlite3.connect(CATALOG)
    db.row_factory = sqlite3.Row
    try:
        result = {}
        for role, asset_id in SAMPLE_IDS.items():
            row = db.execute("SELECT * FROM assets WHERE asset_id=?", (asset_id,)).fetchone()
            if row is None:
                raise RuntimeError(f"Missing local sample {role}: {asset_id}")
            meta = dict(row)
            if not meta["license"].lower().startswith("cc0"):
                raise RuntimeError(f"Refusing non-CC0 sample for this demo: {role} {meta['license']}")
            sample_path = SAMPLE_ROOT / meta["relative_path"]
            if hashlib.sha256(sample_path.read_bytes()).hexdigest() != meta["sha256"]:
                raise RuntimeError(f"SHA mismatch: {role} {asset_id}")
            result[role] = meta
        return result
    finally:
        db.close()


def upload_samples(port: int, rows: dict[str, dict]) -> dict[str, str]:
    known = {item["id"] for item in run_studio(port, "assets")}
    runtime_ids = {}
    for role, row in rows.items():
        asset_id = row["sha256"]
        if asset_id not in known:
            uploaded = run_studio(port, "upload", str(SAMPLE_ROOT / row["relative_path"]))
            if uploaded["id"] != asset_id:
                raise RuntimeError(f"Studio asset ID differs from catalogue hash for {role}")
        runtime_ids[role] = asset_id
    return runtime_ids


def event(track: dict, bar: int, step: int, pitch: int, velocity: int,
          duration_steps: float = 3.0, gate: str = "core") -> None:
    start = (bar - 1) * BAR_SEC + step * STEP_SEC
    duration = max(0.01, duration_steps * STEP_SEC)
    track["notes"].append({
        "id": f"{track['id']}-n{len(track['notes'])+1}",
        "pitch": pitch,
        "start": round(start, 6),
        "duration": round(duration, 6),
        "velocity": min(1.0, max(0.0, velocity / 127.0)),
    })


def mk_midi_track(demo: str, role: str, name: str, color: str, bank: list[tuple[int, str]],
                  gain: float, bus: str, instrument_notes: dict[str, str],
                  fx: list[dict] | None = None, duck: dict | None = None) -> dict:
    sample_map = [{"pitch": pitch, "asset": instrument_notes[sample_role]} for pitch, sample_role in bank]
    track_id = f"rhythm-{demo.lower()}-{role}"
    track = {
        "id": track_id,
        "name": f"Demo {demo} — {name}",
        "color": color,
        "gain": gain,
        "pan": 0,
        "mute": False,
        "solo": False,
        "kind": "midi",
        "instrument": "sample",
        "sampleMap": sample_map,
        "sampleBank": f"rhythm-{demo.lower()}-{role}",
        "notes": [],
        "clips": [],
        "bus": bus,
    }
    if fx:
        track["fx"] = fx
    if duck:
        track["duck"] = duck
    instrument_notes[track_id] = role
    return track


def add_core_patterns(demo: str, track_by_role: dict[str, dict]) -> None:
    for bar in range(1, 17):
        phase = ((bar - 1) % 8) + 1
        is_second_half = bar > 8
        kick, snare, hats, perc = (track_by_role[x] for x in ("kick", "snare", "hats", "percussion"))
        sub, mid = track_by_role["sub"], track_by_role["midbass"]
        velocity_boost = 5 if is_second_half and phase in (6, 8) else 0

        if demo == "A":
            kick_map = {1:[0,12],2:[0,6,12],3:[0,12],4:[0,6,12],5:[0,6,12],6:[0,12],7:[0,4],8:[0,6,12,14]}
            kick_steps = kick_map[phase]
            if is_second_half and phase == 5:
                kick_steps = [0,2,6,12]
            for step in kick_steps:
                event(kick, bar, step, 36 if step != 6 else 35, 122 if step == 0 else 108+velocity_boost, 4)
            if phase != 7:
                for step in [6,14] if phase < 8 else [6,12,14]:
                    event(snare, bar, step, 38, 116 if step == 6 else 108+velocity_boost, 3)
            if phase in (2,4,6):
                event(snare, bar, 10, 40, 38, 1.5)
            hat_steps = [2,6,10,14] if phase not in (7,8) else ([2,4,6,8,10,12,14] if phase == 8 else [])
            if is_second_half and phase in (6,8):
                hat_steps += [1,5,9,13]
            for step in hat_steps:
                event(hats, bar, step, 46 if step in (14,) and phase in (4,8) else 42,
                      (72 if step in (2,10) else 46) if step not in (1,5,9,13) else 32, 0.8)
            if phase in (4,8):
                for step,pitch,vel in [(12,45,82),(14,50,102),(15,45,62)]:
                    event(perc,bar,step,pitch,vel,2.5)
            if phase == 7:
                event(sub,bar,0,26,108,3)
            else:
                event(sub,bar,0,26,112+velocity_boost,3)
                if phase in (1,3,5,8): event(sub,bar,12,27,94,2)
                if phase in (2,4,6): event(sub,bar,6,27,86,2)
            if phase not in (7,):
                for step,pitch in [(3,38),(9,39),(15,38)]:
                    if step!=15 or phase in (2,4,6,8): event(mid,bar,step,pitch,90 if step!=9 else 78,2)

        elif demo == "B":
            kick_steps = [0,10] if phase not in (7,8) else ([0,4] if phase == 7 else [0,4,10,14])
            if is_second_half and phase == 8: kick_steps = [0,4,10,12,14]
            for step in kick_steps: event(kick,bar,step,36,118 if step==0 else 104+velocity_boost,4)
            if phase not in (7,):
                for step in [4,14] if phase != 8 else [4,12,14]: event(snare,bar,step,38,110 if step==4 else 100,3)
            if phase in (2,4,6): event(snare,bar,12,38,42,1.2)
            for step in [2,6,8,12,14]:
                event(hats,bar,step,42,38 if step%4==2 else 50,0.8)
            for step in ([2,8,12] if phase not in (4,8) else [2,8,12,13,14,15]):
                event(perc,bar,step,60,85 if step in (2,12) else 68,2)
            if phase in (4,8):
                for step,pitch,vel in [(12,45,70),(13,50,82),(14,45,90),(15,50,72)]: event(perc,bar,step,pitch,vel,1.5)
            event(sub,bar,0,26,106,3)
            if phase in (1,3,5,7): event(sub,bar,10,27,96,2)
            for step,pitch in [(4,38),(14,39)]:
                if phase not in (7,): event(mid,bar,step,pitch,82 if step==4 else 72,2)

        else:  # C — industrial 5+3, half-time snare, deliberate break at bars 5/13.
            if phase in (5,): kick_steps=[0]
            elif phase==6: kick_steps=[0,10]
            elif phase==7: kick_steps=[0,6,10,14]
            elif phase==8: kick_steps=[0,6,10,14]
            else: kick_steps=[0,10]
            if is_second_half and phase==8: kick_steps=[0,4,6,10,12,14]
            for step in kick_steps: event(kick,bar,step,36,122 if step==0 else 100+velocity_boost,4)
            if phase not in (5,): event(snare,bar,8,38,116 if phase in (4,8) else 102,3.5)
            if phase in (4,8):
                event(snare,bar,14,40,38,1.0)
                event(snare,bar,15,38,70,1.0)
            if phase not in (5,):
                for step in [6,14]: event(perc,bar,step,50 if step==6 else 45,90 if step==14 else 74,2.2)
            for step in ([4] if phase%2 else [12]):
                event(perc,bar,step,60,80,2)
            if phase in (1,3,4,6,7,8):
                for step in [4,12]: event(hats,bar,step,42,36 if step==4 else 50,0.75)
            if phase==5:
                event(sub,bar,0,26,112,2.5)
            elif phase in (7,8):
                event(sub,bar,0,26,115+velocity_boost,3)
                event(sub,bar,10,27,96,2)
            else:
                event(sub,bar,0,26,105,3)
                if phase in (2,4,6): event(sub,bar,10,27,88,2)
            if phase not in (5,):
                for step,pitch in [(6,38),(14,39)]: event(mid,bar,step,pitch,78 if step==6 else 88,1.7)


def add_hooks(demo: str, track: dict) -> None:
    # Hook starts in bar 9 so the first eight-bar pass is genuinely drums + bass only.
    if demo == "A":
        for bar in range(9,16):
            phase=((bar-1)%8)+1
            if phase in (7,): continue
            for step,pitch,vel in [(0,62,106),(6,63,98),(12,62 if phase%2 else 57,112)]:
                event(track,bar,step,pitch,vel,1.4)
        for step,pitch,vel in [(0,62,120),(6,63,108),(12,62,124)]: event(track,16,step,pitch,vel,1.5)
    elif demo == "B":
        for bar in range(9,15):
            phase=((bar-1)%8)+1
            notes=[(0,62,116),(4,63,98),(10,57,112)]
            if phase in (5,6): notes=[(0,74,114),(4,75,98),(10,69,110)]
            for step,pitch,vel in notes: event(track,bar,step,pitch,vel,1.8)
        for step,pitch,vel in [(0,62,120),(4,63,104),(10,50,116)]: event(track,16,step,pitch,vel,2.0)
    else:
        for bar in range(9,15):
            phase=((bar-1)%8)+1
            for step,pitch,vel in [(0,38,118),(9,53,88),(14,39,110)]:
                if phase in (4,): continue
                event(track,bar,step,pitch,vel,1.0)
        for step,pitch,vel in [(0,38,122),(9,51,100),(14,26,125)]: event(track,16,step,pitch,vel,1.4)


def drum_track_template(demo: str, role: str, bus: str, color: str, sample_map: list[tuple[int,str]],
                        runtime_assets: dict[str,str], gain: float, fx=None, duck=None) -> dict:
    return {
        "id":f"rhythm-{demo.lower()}-{role}","name":f"Demo {demo} — {role.replace('_',' ').title()}",
        "color":color,"gain":gain,"pan":0,"mute":False,"solo":False,"kind":"midi",
        "instrument":"sample","sampleMap":[{"pitch":p,"asset":runtime_assets[key]} for p,key in sample_map],
        "sampleBank":f"rhythm-{demo.lower()}-{role}","notes":[],"clips":[],"bus":bus,
        **({"fx":fx} if fx else {}),**({"duck":duck} if duck else {}),
    }


def add_midi_file(path: Path, demo: str, tracks: list[dict], duration_bars: int) -> None:
    tempo_us=int(round(60_000_000/BPM))
    midi=mido.MidiFile(type=1,ticks_per_beat=TPQN)
    meta=mido.MidiTrack();midi.tracks.append(meta)
    meta.extend([mido.MetaMessage("set_tempo",tempo=tempo_us,time=0),mido.MetaMessage("time_signature",numerator=4,denominator=4,time=0),mido.MetaMessage("text",text="D Phrygian; rhythm-first sample-based arrangement",time=0)])
    for track in tracks:
        notes=track.get("notes",[])
        if not notes: continue
        mt=mido.MidiTrack();midi.tracks.append(mt)
        role=track["name"].lower()
        channel=9 if any(k in role for k in ("kick","snare","hat","percussion","toms")) else (1 if "sub" in role else 2 if "bass" in role else 3 if "hook" in role else 4)
        midi_track_name=track["name"].encode("ascii","replace").decode("ascii")
        mt.append(mido.MetaMessage("track_name",name=midi_track_name,time=0))
        events=[]
        for note in notes:
            start_tick=round(note["start"]*BPM/60*TPQN)
            end_tick=round((note["start"]+note["duration"])*BPM/60*TPQN)
            if note["start"] >= duration_bars*BAR_SEC: continue
            events.append((start_tick,1,mido.Message("note_on",channel=channel,note=note["pitch"],velocity=max(1,round(note["velocity"]*127)))) )
            events.append((max(start_tick+1,end_tick),0,mido.Message("note_off",channel=channel,note=note["pitch"],velocity=0)))
        events.sort(key=lambda x:(x[0],x[1]))
        last=0
        for tick,_,msg in events:
            msg.time=max(0,tick-last);mt.append(msg);last=tick
        mt.append(mido.MetaMessage("end_of_track",time=0))
    path.parent.mkdir(parents=True,exist_ok=True);midi.save(path)


def main() -> None:
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port",type=int,default=4318)
    parser.add_argument("--name",default="Villain Reveal — Rhythm-First 30s")
    parser.add_argument("--out",type=Path,default=Path("projects/villain-original/rhythm_first"))
    parser.add_argument("--skip-project",action="store_true",help="Only create MIDI/provenance; do not create the CineScore workspace")
    args=parser.parse_args()
    out=ROOT/args.out if not args.out.is_absolute() else args.out
    midi_dir=out/"midi";export_dir=out/"exports"
    midi_dir.mkdir(parents=True,exist_ok=True);export_dir.mkdir(parents=True,exist_ok=True)
    rows=catalog_rows();runtime=upload_samples(args.port,rows)
    tracks=[];track_groups={"A":{"core":[],"layers":[]},"B":{"core":[],"layers":[]},"C":{"core":[],"layers":[]}}
    track_lookup={}
    colors={"A":"#e6a15f","B":"#78b5d1","C":"#bd8fa4"}
    for demo in DEMOS:
        core_bus=DEMOS[demo]["core_bus"];layer_bus=DEMOS[demo]["layer_bus"]
        kick=drum_track_template(demo,"kick",core_bus,colors[demo],[(35,"kick_alt"),(36,"kick")],runtime,.92,[{"type":"highpass","frequency":25},{"type":"lowpass","frequency":180}])
        snare=drum_track_template(demo,"snare",core_bus,colors[demo],[(38,"snare"),(40,"snare_alt")],runtime,.82,[{"type":"highpass","frequency":100}])
        hats=drum_track_template(demo,"hats",core_bus,colors[demo],[(42,"hat_closed"),(46,"hat_open")],runtime,.46,[{"type":"highpass","frequency":3500}])
        perc=drum_track_template(demo,"toms_percussion",core_bus,colors[demo],[(45,"tom_low"),(50,"tom_high"),(60,"darbuka"),(43,"timpani")],runtime,.56)
        sub=drum_track_template(demo,"sub_bass",core_bus,colors[demo],[(24,"sub_c1"),(31,"sub_g1")],runtime,1.20,[{"type":"highpass","frequency":26},{"type":"lowpass","frequency":90}],{"source":kick["id"],"amount":.48})
        mid=drum_track_template(demo,"distorted_midbass",core_bus,colors[demo],[(28,"bass_e1"),(33,"bass_a1"),(40,"bass_e2")],runtime,.70,[{"type":"highpass","frequency":90},{"type":"lowpass","frequency":750},{"type":"saturation","drive":3.5,"mix":.22}],{"source":kick["id"],"amount":.28})
        hook_map=[(58,"brass_bb3"),(65,"brass_f4")] if demo=="B" else ([(33,"fuzz"),(40,"bass_e2")] if demo in ("A","C") else [(62,"psaltery_d4"),(74,"psaltery_d5")])
        hook=drum_track_template(demo,"hook",layer_bus,colors[demo],hook_map,runtime,.42,[{"type":"highpass","frequency":120}])
        tracks.extend([kick,snare,hats,perc,sub,mid,hook])
        track_groups[demo]["core"] += [t["id"] for t in [kick,snare,hats,perc,sub,mid]]
        track_groups[demo]["layers"].append(hook["id"])
        for t in [kick,snare,hats,perc,sub,mid,hook]: track_lookup[t["id"]]=t
        add_core_patterns(demo,{"kick":kick,"snare":snare,"hats":hats,"percussion":perc,"sub":sub,"midbass":mid})
        add_hooks(demo,hook)

        fx_id=f"rhythm-{demo.lower()}-cinematic-fx"
        fx_clips=[]
        if demo=="A":
            fx_specs=[("metal_big",15,12,.55), ("impact",16,0,.9)]
        elif demo=="B":
            fx_specs=[("timpani",15,12,.8), ("impact",16,0,.9)]
        else:
            fx_specs=[("metal_heavy",13,0,.65), ("metal_massive",15,12,.75), ("impact",16,0,.9)]
        for ci,(key,bar,step,duration) in enumerate(fx_specs):
            meta=rows[key]
            start=(bar-1)*BAR_SEC+step*STEP_SEC
            dur=min(duration,float(meta.get("duration_seconds") or duration),30.0-start)
            fx_clips.append({"id":f"{fx_id}-clip-{ci+1}","name":f"{key} accent","asset":runtime[key],"start":round(start,6),"offset":0,"duration":round(max(.001,dur),6),"gain":.36,"fadeIn":0,"fadeOut":min(.12,dur/2)})
        fx_track={"id":fx_id,"name":f"Demo {demo} — Cinematic hits","color":colors[demo],"gain":1,"pan":0,"mute":False,"solo":False,"kind":"audio","clips":fx_clips,"bus":layer_bus}
        tracks.append(fx_track);track_groups[demo]["layers"].append(fx_id);track_lookup[fx_id]=fx_track

    project={
        "name":args.name,"bpm":BPM,"key":"D Phrygian","fps":24,"duration":PROJECT_END,"master":1,
        "markers":[
            {"id":"rhythm-start","name":"Core grooves — drums and bass only","time":0},
            {"id":"rhythm-core-boundary","name":"8-bar core ends; full arrangements add motif","time":round(CORE_END,6)},
            {"id":"rhythm-c-break","name":"Demo C breakdown / re-entry","time":round(12*BAR_SEC,6)},
            {"id":"rhythm-drop","name":"Bar 16 drop / final hit","time":round(15*BAR_SEC,6)},
            {"id":"rhythm-project-end","name":"30-second audition workspace end","time":PROJECT_END},
        ],
        "loop":None,"video":None,
        "buses":[
            {"id":DEMOS[d]["core_bus" if part=="core" else "layer_bus"],"name":f"Demo {d} — {'Core D&B' if part=='core' else 'Hook + FX'}","gain":1,"pan":0,
             "mute":not (d=="A" and part=="core"),
             "fx":[{"type":"compressor","threshold":-10,"knee":6,"ratio":2.2,"attack":.006,"release":.12}]}
            for d in DEMOS for part in ("core","layers")
        ],
        "tracks":tracks,
    }

    # Leave the first hit of the final drop intact, but thin the crowded last beat
    # so overlapping kick/snare/tom accents retain true-peak headroom.
    final_bar_start=15*BAR_SEC
    last_beat_start=final_bar_start+12*STEP_SEC
    for track in tracks:
        if track["kind"]!="midi": continue
        for note in track["notes"]:
            if last_beat_start <= note["start"] < final_bar_start+16*STEP_SEC:
                note["velocity"]*=.75

    # Shape the actual loudest drop-entry stacks per groove. This is an event-local
    # headroom adjustment, not a master-level change; bass and motif entries remain
    # rhythmically aligned with the kick.
    peak_event_times={"A":[12*BAR_SEC+6*STEP_SEC,final_bar_start+6*STEP_SEC],"B":[final_bar_start+4*STEP_SEC],"C":[final_bar_start]}
    for demo, event_times in peak_event_times.items():
        for track in tracks:
            if not track["id"].startswith(f"rhythm-{demo.lower()}-") or track["kind"]!="midi": continue
            if track["id"].endswith(("-kick","-snare","-sub_bass","-hook")):
                for note in track["notes"]:
                    if any(abs(note["start"]-event_time)<.001 for event_time in event_times):
                        note["velocity"]*=.88

    for demo in DEMOS:
        full_mid=midi_dir/f"demo_{demo}_full_16bars.mid"
        core_mid=midi_dir/f"demo_{demo}_core_8bars.mid"
        demo_tracks=[t for t in tracks if t["id"].startswith(f"rhythm-{demo.lower()}-")]
        add_midi_file(full_mid,demo,demo_tracks,16)
        add_midi_file(core_mid,demo,[t for t in demo_tracks if t["id"] in track_groups[demo]["core"]],8)

    # Rich provenance for every local sample assignment; audio bytes stay in the ignored sample library.
    provenance={
        "project_name":args.name,"bpm":BPM,"time_signature":"4/4","key":"D Phrygian",
        "bar_count":16,"full_arrangement_seconds":round(16*BAR_SEC,4),"core_demo_bars":8,"core_demo_seconds":round(CORE_END,4),
        "authoring":"Sample-based MIDI arrangements from separate drum, bass, motif and arrangement subagents; no foundation-model audio generation.",
        "sample_assignments":{key:{k:row.get(k) for k in ("asset_id","relative_path","sha256","license","sample_pack","attribution","source_url")} for key,row in rows.items()},
        "demos":{d:{"tracks":{t["id"]:t["name"] for t in tracks if t["id"].startswith(f"rhythm-{d.lower()}-")},"groups":track_groups[d]} for d in DEMOS},
        "mixing_plan":{"kick_gain":.92,"snare_gain":.82,"hat_gain":.46,"toms_percussion_gain":.56,"sub_gain":1.20,"midbass_gain":.70,"sub_sidechain_amount":.48,"midbass_sidechain_amount":.25,"sub_lowpass_hz":90,"midbass_highpass_hz":90,"midbass_lowpass_hz":750,"core_bus_compressor":{"threshold_db":-10,"ratio":2.2,"attack_seconds":.006,"release_seconds":.12},"final_bar_last_beat_velocity_scale":.75,"drop_entry_event_scales":{"A":[{"bar":13,"sixteenth_step":6,"scale":.88},{"bar":16,"sixteenth_step":6,"scale":.88}],"B":{"bar":16,"sixteenth_step":4,"scale":.88},"C":{"bar":16,"sixteenth_step":0,"scale":.88}},"master_gain":.89},
    }
    (out/"production_manifest.json").write_text(json.dumps(provenance,indent=2,ensure_ascii=False)+"\n")
    if args.skip_project:
        print(json.dumps({"tracks":len(tracks),"note_counts":{t["id"]:len(t.get("notes",[])) for t in tracks if t["kind"]=="midi"},"provenance":str(out/"production_manifest.json")},indent=2))
        return

    base=f"http://127.0.0.1:{args.port}"
    workspaces=api(base,"/api/projects")
    if any(w["name"]==args.name for w in workspaces):
        raise SystemExit(f"Project {args.name!r} already exists; refusing to overwrite it.")
    previous=run_studio(args.port,"get")
    session=api(base,"/api/session")
    created=api(base,"/api/projects",session["token"],{"globalRevision":previous["globalRevision"],"label":"Create rhythm-first 30s sample project","project":project})
    midi_manifest={"project_id":created["projectId"],"project_name":args.name,"project_revision":created["revision"],"previous_project_id":previous["projectId"],"previous_project_name":previous["project"]["name"],"previous_project_preserved":True,"bpm":BPM,"core_duration_seconds":round(CORE_END,4),"project_duration_seconds":PROJECT_END,"midi_files":[str(p.relative_to(ROOT)) for p in sorted(midi_dir.glob("*.mid"))]}
    (out/"production_manifest.json").write_text(json.dumps({**provenance,"project":midi_manifest},indent=2,ensure_ascii=False)+"\n")
    print(json.dumps(midi_manifest,indent=2))


if __name__=="__main__":
    main()
