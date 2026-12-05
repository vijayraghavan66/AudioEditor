#!/usr/bin/env python3
"""Add verified local CC0 sample layers to the six ACE concept WAVs.

Usage from repository root:
  python3 scripts/music_engine/render_six_sample_layers.py
  python3 scripts/music_engine/render_six_sample_layers.py --validate

Reads the original ACE WAVs without modifying them. All added samples are resolved
by catalogue ID and re-hashed before use. Requires NumPy and ffmpeg.
"""
from __future__ import annotations
import hashlib, json, math, sqlite3, struct, subprocess, sys, wave
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
LIBRARY = Path(os.environ.get("SAMPLE_CATALOGUE_ROOT", ROOT / "samples")).expanduser().resolve()
CONCEPT_DIR = Path(os.environ.get("CINESCORE_CONCEPTS_DIR", ROOT / "projects/villain-original/model-demos/six_concepts")).expanduser().resolve()
OUT_DIR = CONCEPT_DIR / "sample_enhanced"
MANIFEST_PATH = CONCEPT_DIR / "six_concepts_manifest.json"
RATE = 48_000
DURATION = 15.0
NFRAMES = round(RATE * DURATION)
BEAT = 60.0 / 96.0

# These IDs were resolved and verified against samples/catalog.sqlite. A1's stable
# ID is deliberately looked up by filename at runtime to guard against stale notes.
SAMPLE_ROLES = (
    "kick",
    "snare",
    "hat",
    "timpani",
    "darbuka",
    "bass_a1",
    "bass_c2",
    "bass_e1",
    "bass_loop",
    "brass_bb3",
    "brass_f4",
    "psaltery_d4",
    "psaltery_d5",
    "synth_strings_e4",
    "impact",
    "riser",
    "metal_big",
    "metal_massive",
    "metal_heavy",
    "fuzz_texture",
)


def sample_role_ids():
    try:
        mapping = json.loads(os.environ.get("CINESCORE_LAYER_SAMPLE_IDS", "{}"))
    except json.JSONDecodeError as error:
        raise RuntimeError("CINESCORE_LAYER_SAMPLE_IDS must be a JSON object") from error
    if not isinstance(mapping, dict) or any(not isinstance(mapping.get(role), str) or not mapping[role] for role in SAMPLE_ROLES):
        missing = [role for role in SAMPLE_ROLES if not isinstance(mapping, dict) or not mapping.get(role)]
        raise RuntimeError("Configure local sample IDs for roles: " + ", ".join(missing))
    return {role: mapping[role] for role in SAMPLE_ROLES}


def db_rows():
    db = sqlite3.connect(LIBRARY / "catalog.sqlite")
    db.row_factory = sqlite3.Row
    try:
        return {r["asset_id"]: dict(r) for r in db.execute("select * from assets")}
    finally:
        db.close()

CAT = db_rows()

def asset(key):
    aid = sample_role_ids()[key]
    row = CAT.get(aid)
    if not row:
        raise RuntimeError(f"Sample ID not in local catalog: {key}={aid}")
    if not row["license"].lower().startswith("cc0"):
        raise RuntimeError(f"Non-CC0 sample rejected: {aid} ({row['license']})")
    path = LIBRARY / row["relative_path"]
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != row["sha256"]:
        raise RuntimeError(f"SHA-256 mismatch: {aid} at {row['relative_path']}")
    return row, path

PCM_CACHE: dict[str, np.ndarray] = {}
def pcm(key):
    if key not in PCM_CACHE:
        _, path = asset(key)
        data = subprocess.check_output([
            "ffmpeg", "-v", "error", "-i", str(path), "-f", "f32le",
            "-ac", "2", "-ar", str(RATE), "pipe:1"
        ])
        PCM_CACHE[key] = np.frombuffer(data, dtype="<f4").reshape(-1, 2).copy()
    return PCM_CACHE[key]

def read_wav(path: Path) -> np.ndarray:
    data = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path), "-f", "f32le",
        "-ac", "2", "-ar", str(RATE), "pipe:1"
    ])
    x = np.frombuffer(data, dtype="<f4").reshape(-1, 2).copy()
    if len(x) != NFRAMES:
        raise RuntimeError(f"{path.name}: expected {DURATION}s at {RATE} Hz, got {len(x)/RATE:.6f}s")
    return x

def pitch(x: np.ndarray, semitones: float) -> np.ndarray:
    if not semitones:
        return x
    ratio = 2 ** (semitones / 12)
    n = max(1, round(len(x) / ratio))
    ix = np.minimum((np.arange(n) * ratio).astype(np.int64), len(x) - 1)
    return x[ix]

def pan_gains(pan: float) -> tuple[float, float]:
    angle = (pan + 1) * math.pi / 4
    return math.cos(angle) * math.sqrt(2), math.sin(angle) * math.sqrt(2)

def place(stem: np.ndarray, sample: np.ndarray, at: float, gain_db: float,
          duration: float, pan: float = 0.0, semitones: float = 0.0,
          attack: float = .008, release: float = .08, normalize_peak: bool = True) -> None:
    if at < 0 or at >= DURATION:
        return
    y = pitch(sample, semitones)
    n = min(len(y), round(duration * RATE), NFRAMES - round(at * RATE))
    if n <= 0:
        return
    y = y[:n].copy()
    if normalize_peak:
        peak = float(np.max(np.abs(y)))
        if peak > 1e-9:
            y /= peak
    env = np.ones(n, dtype=np.float32)
    an, rn = min(n, round(attack * RATE)), min(n, round(release * RATE))
    if an:
        env[:an] = np.linspace(0, 1, an, endpoint=True, dtype=np.float32)
    if rn:
        env[-rn:] *= np.linspace(1, 0, rn, endpoint=True, dtype=np.float32)
    lg, rg = pan_gains(pan)
    y *= (10 ** (gain_db / 20)) * env[:, None]
    i = round(at * RATE)
    stem[i:i+n, 0] += y[:, 0] * lg
    stem[i:i+n, 1] += y[:, 1] * rg

def loop_place(stem, sample, at, duration, gain_db, pan=0):
    # Time-fit a licensed CC0 loop to four bars (10 s at 96 BPM), then use a
    # short overlap to make a seamless 15-second excerpt without altering source.
    target_n = round(10 * RATE)
    ix = np.linspace(0, len(sample)-1, target_n).astype(np.int64)
    loop = sample[ix]
    full = np.concatenate([loop, loop[:5*RATE]], axis=0)[:NFRAMES]
    peak = float(np.max(np.abs(full))) or 1.0
    full /= peak
    lg, rg = pan_gains(pan)
    g = 10 ** (gain_db / 20)
    stem[:, 0] += full[:, 0] * lg * g
    stem[:, 1] += full[:, 1] * rg * g

def make_stems(concept_id: str) -> tuple[dict[str, np.ndarray], list[dict]]:
    stems: dict[str, np.ndarray] = {}
    used: list[dict] = []
    def lane(name):
        return stems.setdefault(name, np.zeros((NFRAMES, 2), dtype=np.float32))
    def hit(key, stem_name, times, gain_db, duration, pan=0, semitones=0):
        row, _ = asset(key)
        sample = pcm(key)
        for t in times:
            place(lane(stem_name), sample, t, gain_db, duration, pan, semitones)
        used.append({"asset_id": row["asset_id"], "relative_path": row["relative_path"],
                     "sha256": row["sha256"], "license": row["license"],
                     "sample_pack": row["sample_pack"], "source_url": row["source_url"],
                     "role": stem_name, "gain_db": gain_db, "pan": pan,
                     "semitone_transposition": semitones, "events_seconds": [round(t, 4) for t in times]})
    beat = BEAT
    if concept_id == "01_distorted_syncopation":
        # D2 bass on a 3+3+2 eighth-note grouping; bass is intentionally below ACE.
        hit("bass_a1", "bass", [i*beat/2 for bar in range(10) for i in [0,3,6,8,11,14] if bar*4*beat+i*beat/2 < 15], -12, .29, 0, 5)
        hit("kick", "kick", [bar*4*beat+i*beat/2 for bar in range(4) for i in [0,6,11,14]], -11, .48)
        hit("snare", "snare", [bar*4*beat+i*beat/2 for bar in range(4) for i in [4,12]], -15, .34, .08)
        hit("hat", "hat", [i*beat/2 for i in range(2,96,4)], -24, .12, .18)
    elif concept_id == "02_dark_club":
        hit("bass_c2", "bass", [i*beat for i in range(24) if i%4 in [0,2]], -14, .31, 0, 2)
        row,_=asset("bass_loop"); lane("bass")
        loop_place(lane("bass"),pcm("bass_loop"),0,15,-20,0)
        used.append({"asset_id":row["asset_id"],"relative_path":row["relative_path"],"sha256":row["sha256"],"license":row["license"],"sample_pack":row["sample_pack"],"source_url":row["source_url"],"role":"club bass loop","gain_db":-20,"pan":0,"semitone_transposition":0,"retime":"four bars retimed from catalog BPM to 96 BPM; 10s loop section, repeated/cropped to 15s"})
        hit("kick","kick",[i*beat for i in range(24) if i%4==0],-13,.43)
        hit("hat","hat",[i*beat/2 for i in range(2,96,2)],-26,.09,.20)
        hit("metal_big","cinematic_fx",[8.75,14.15],-18,1.2,.08)
    elif concept_id == "03_tamil_percussion_brass":
        # 2+3+3 eighth-note accent loop; these are darbuka/world-percussion recordings,
        # not authentic Tamil thavil/parai/urumi recordings.
        roll=[bar*4*beat+i*beat/2 for bar in range(4) for i in [0,2,5] if bar*4*beat+i*beat/2<15]
        hit("darbuka","darbuka",roll,-13,.48,.10)
        hit("kick","kick",[bar*4*beat for bar in range(4)],-13,.52)
        hit("snare","snare",[bar*4*beat+2.5*beat for bar in range(4)],-16,.35,-.08)
        hit("timpani","timpani",[0,5,10],-20,1.1)
        hit("brass_bb3","brass",[1.25,3.75,6.25,8.75,11.25,13.75],-18,.48,-.12)
        hit("brass_f4","brass",[2.5,7.5,12.5],-21,.38,.12)
    elif concept_id in {"04_minimal_bass", "04_minimal_bass_motif"}:
        # Sparse D2–Eb2 call and response, with long rests; no chord or FX bed.
        hit("bass_c2","bass",[0,3.75,7.5,11.25],-12,.72,0,2)
        hit("bass_e1","bass",[1.875,5.625,9.375,13.125],-17,.48,0,11)
        hit("kick","kick",[0,7.5,13.75],-17,.45)
        hit("timpani","timpani",[7.5],-23,.85)
    elif concept_id in {"05_industrial_texture", "05_experimental_industrial"}:
        # Five/three sixteenth grouping with varied metal impacts and a CC0 fuzz texture.
        grid=beat/4
        indices=[0,5,8,13,16,21,24,29,32,37,40,45,48,53,56,61,64,69,72,77,80,85,88,93]
        times=[i*grid for i in indices if i*grid<15]
        hit("bass_a1","bass",[i*beat for i in [0,2,4,6,8,10,12,14,16,18,20,22] if i*beat<15],-18,.24,0,5)
        hit("metal_big","industrial_percussion",times[::3],-18,.8,-.18)
        hit("metal_massive","industrial_percussion",times[1::6],-22,1.1,.15)
        hit("metal_heavy","industrial_percussion",times[2::4],-21,.42,.22)
        hit("fuzz_texture","synth_texture",[1.0,4.25,7.5,10.75,14],-25,.65,-.25)
    elif concept_id in {"06_orchestral_electronic", "06_orchestral_electronic_elevation"}:
        hit("bass_c2","bass",[i*beat for i in range(24) if i%2==0],-15,.38,0,2)
        hit("kick","kick",[i*beat for i in range(24) if i%4==0],-13,.55)
        hit("timpani","timpani",[0,5,9.5,12.5],-17,1.2)
        hit("brass_bb3","brass",[5,7.5,10,12.5,14],-20,.58,-.12)
        hit("psaltery_d4","bowed_psaltery",[1.25,3.75,6.25,8.75,11.25],-21,1.0,-.25)
        hit("psaltery_d5","bowed_psaltery",[2.5,5,7.5,10,12.5],-23,.8,.25)
        hit("synth_strings_e4","synthetic_strings",[6.25,10],-27,1.4,.18,-2)
        hit("riser","cinematic_fx",[5.5],-24,3.0,0)
        hit("impact","cinematic_fx",[14.1],-17,.9,0)
    else:
        raise KeyError(f"Unknown concept ID: {concept_id}")
    return stems, used

def write_wav(path: Path, audio: np.ndarray) -> None:
    q=np.rint(np.clip(audio,-1,0.999999)*8388607).astype(np.int32).reshape(-1)
    b=np.empty((len(q),3),np.uint8)
    b[:,0]=q&255; b[:,1]=(q>>8)&255; b[:,2]=(q>>16)&255
    with wave.open(str(path),"wb") as w:
        w.setnchannels(2); w.setsampwidth(3); w.setframerate(RATE); w.writeframes(b.tobytes())

def main():
    manifest=json.loads(MANIFEST_PATH.read_text())
    concepts=manifest.get("concepts",[])
    if "--validate" in sys.argv:
        for key in SAMPLE_ROLES:
            row,path=asset(key)
            print(f"OK {key}: {row['asset_id']} {row['license']} {row['sha256']} {row['relative_path']}")
        print(f"ACE manifest currently has {len(concepts)} concept records.")
        return 0
    if len(concepts)!=6:
        print(f"Waiting for all six concept records; manifest has {len(concepts)}. No outputs written.")
        return 2
    missing=[c["audio"] for c in concepts if not (CONCEPT_DIR/c["audio"]).is_file()]
    if missing:
        print("Waiting for all six ACE source WAVs; no outputs written. Missing:")
        print("\n".join(f"  - {x}" for x in missing))
        return 2
    OUT_DIR.mkdir(parents=True,exist_ok=True)
    results=[]
    for c in concepts:
        source=CONCEPT_DIR/c["audio"]
        ace=read_wav(source)
        stems,used=make_stems(c["id"])
        stem_mix=sum(stems.values()) if stems else np.zeros_like(ace)
        ace_rms=float(np.sqrt(np.mean(ace*ace)))
        layer_rms=float(np.sqrt(np.mean(stem_mix*stem_mix)))
        target_layer_delta_db=-8.0
        layer_gain=(10**(target_layer_delta_db/20)*ace_rms/max(layer_rms,1e-12)) if layer_rms>0 else 1.0
        stem_mix*=layer_gain
        for buffer in stems.values():
            buffer*=layer_gain
        mix=ace+stem_mix
        raw_peak=float(np.max(np.abs(mix)))
        ceiling=10**(-1.5/20)
        master_gain=min(1.0,ceiling/max(raw_peak,1e-9))
        mix*=master_gain
        stemdir=OUT_DIR/c["id"]/"stems"
        stemdir.mkdir(parents=True,exist_ok=True)
        for name,buf in stems.items():
            write_wav(stemdir/f"{name}.wav",buf*master_gain)
        outfile=OUT_DIR/f"{c['id']}_sample_enhanced.wav"
        write_wav(outfile,mix)
        rms=lambda x: float(20*math.log10(max(float(np.sqrt(np.mean(x*x))),1e-12)))
        qa={"concept_id":c["id"],"input":str(source.relative_to(ROOT)),"output":str(outfile.relative_to(ROOT)),
            "duration_seconds":len(mix)/RATE,"sample_rate_hz":RATE,"channels":2,"bit_depth":24,
            "ace_rms_dbfs":rms(ace),"sample_layers_rms_dbfs":rms(stem_mix),
            "sample_to_ace_rms_delta_db":rms(stem_mix)-rms(ace),
            "sample_layer_target_delta_db":target_layer_delta_db,
            "sample_layer_gain_applied":layer_gain,
            "output_rms_dbfs":rms(mix),"output_sample_peak_dbfs":20*math.log10(max(float(np.max(np.abs(mix))),1e-12)),
            "output_peak_ceiling_dbfs":-1.5,"master_attenuation_db":20*math.log10(max(master_gain,1e-12)),
            "clipped_samples":int(np.count_nonzero(np.abs(mix)>=1)),
            "source_label_notes":(["Darbuka is recorded CC0 world percussion, not authentic Tamil thavil/parai/urumi.","AudioTools BrassStab sources are synthesized brass one-shots."] if c["id"]=="03_tamil_percussion_brass" else []),
            "stems":{n:{"rms_dbfs":rms(b),"peak_dbfs":20*math.log10(max(float(np.max(np.abs(b))),1e-12)),
                                "alignment_frames":len(b)} for n,b in stems.items()},
            "sample_provenance":used}
        (OUT_DIR/c["id"]/"provenance-and-qa.json").write_text(json.dumps(qa,indent=2,ensure_ascii=False)+"\n")
        results.append(qa)
        print(f"Rendered {c['id']}: {outfile} peak {qa['output_sample_peak_dbfs']:.2f} dBFS; added-layer RMS delta {qa['sample_to_ace_rms_delta_db']:.1f} dB")
    (OUT_DIR/"six_concepts_sample_layer_summary.json").write_text(json.dumps({"sample_library":"local catalog.sqlite","license_filter":"CC0 only","sample_roles":SAMPLE_ROLES,"concepts":results},indent=2,ensure_ascii=False)+"\n")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
