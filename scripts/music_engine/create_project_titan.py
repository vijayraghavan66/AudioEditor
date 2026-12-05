#!/usr/bin/env python3
"""Create a sample-verified, three-direction Project Titan CineScore comparison."""
from __future__ import annotations
import hashlib, json, os, sqlite3, subprocess, urllib.request
from pathlib import Path
import mido

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'projects/project-titan'
CAT = ROOT / 'samples/catalog.sqlite'
INDIAN_CAT = ROOT / 'samples/indian/catalog.sqlite'
INDIAN_ROOT = ROOT / 'samples'
PORT = int(os.environ.get('PORT', '4318'))
BASE = f'http://127.0.0.1:{PORT}'
BPM = 136
TPQN = 480
STEP = 60 / BPM / 4
BAR = STEP * 16
DURATION = BAR * 8
NAME = 'PROJECT TITAN — Villain Reveal | 8-Bar Groove Auditions'

SAMPLES = {
  'kick': 'smp_f5c4a0fb2790ae0790728a08e8f1752a33dacc4f',
  'kick_alt': 'smp_5b72cfcb0ae6c9facedfa94227787019ff4cc688',
  'snare': 'smp_06190371988991c700e6c1e6ca7504eea9b26cd4',
  'snare_alt': 'smp_0cae3f82281ced355ed26ebe6f71b90e6f8edf9c',
  'hat_closed': 'smp_bb50bd47fab548c41c33fc091e8aa05beeaf6912',
  'hat_open': 'smp_ec83bc92d7e970491ba8900b1dc7274029fad73c',
  'tom_low': 'smp_20f14fce2a2779464f2d728f505a8073f65522de',
  'tom_high': 'smp_5f96934494a71daf149064c5287b0b18f8befaef',
  'darbuka': 'smp_b56f0f2063d4985397b1028b26c091e77f775f14',
  'sub_c1': 'smp_ed5b935eed0c215b687cbc7863438809694b4c96',
  'sub_g1': 'smp_b3251b4ed0ca76f79a86a67d9cc64d938332ae4e',
  'bass_a1': 'smp_578ae19eabd39a8deab2d480492b9e76f838893c',
  'bass_e2': 'smp_cfcfa731e2ee8dd658d2662d623401c05fa7745a',
  'metal_big': 'smp_c76ed72f7b193e470a96b74042eefff8e3f7f42d',
  'metal_accent': 'smp_40debabc760418678b6db9d2e239e89e39f7f688',
  'brass_bb3': 'smp_1170cc4d9a70ab637e505ebd04528094d14271aa',
}

# One shared palette selected from the 22,639-row catalogue, then checked by
# waveform/transient analysis. CC0 only for the repeating hit/bass source pool.
def verified_master_samples():
    db = sqlite3.connect(CAT); db.row_factory = sqlite3.Row
    result = {}
    try:
        for role, sid in SAMPLES.items():
            row = db.execute('SELECT * FROM assets WHERE asset_id=?', (sid,)).fetchone()
            if not row: raise RuntimeError(f'Missing sample {role}: {sid}')
            info = dict(row)
            if not (info.get('license') or '').lower().startswith('cc0'):
                raise RuntimeError(f'Refusing non-CC0 repeated sample {role}: {info.get("license")}')
            path = ROOT / 'samples' / info['relative_path']
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            if digest != info['sha256']: raise RuntimeError(f'SHA-256 mismatch for {role}')
            result[role] = {**info, 'path':str(path)}
    finally: db.close()
    return result

def verified_indian_texture():
    db = sqlite3.connect(INDIAN_CAT); db.row_factory = sqlite3.Row
    try:
        row = db.execute("SELECT * FROM assets WHERE asset_id=?", ('ind_9054aecac8f3280ef3aa091f0e8068c9e430ffd4',)).fetchone()
        if not row: raise RuntimeError('Verified Indian texture catalogue row missing')
        info = dict(row); path = INDIAN_ROOT / info['relative_path']
        if info['validation_status'] != 'valid' or not info['automatic_commercial_selection'] or not info['commercial_production_permissions']:
            raise RuntimeError('Indian texture is not cleared for commercial production')
        if info['license'] != 'CC BY 4.0': raise RuntimeError(f'Unexpected Indian texture licence: {info["license"]}')
        if hashlib.sha256(path.read_bytes()).hexdigest() != info['sha256']:
            raise RuntimeError('Indian texture SHA-256 mismatch')
        return {**info, 'path':str(path)}
    finally: db.close()

def call(path, method='GET', payload=None, token=None):
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {'Content-Type':'application/json'}
    if token: headers['Authorization'] = f'Bearer {token}'
    req = urllib.request.Request(BASE+path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=90) as res: return json.load(res)

def upload_if_missing(path: str, known: set[str]) -> str:
    digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    if digest not in known:
        env = dict(os.environ, PORT=str(PORT))
        info = json.loads(subprocess.check_output(['node','scripts/studio.mjs','upload',path],cwd=ROOT,env=env,text=True))
        if info['id'] != digest: raise RuntimeError('Studio content ID does not match source SHA-256')
        known.add(digest)
    return digest

def event(track, bar, step, pitch, velocity, gate=1.5):
    t = round((bar-1)*BAR + step*STEP, 6)
    track['notes'].append({'id':f"{track['id']}-n{len(track['notes'])+1}",'pitch':pitch,'start':t,'duration':round(max(.025,gate*STEP),6),'velocity':round(max(1,min(127,velocity))/127,6)})

def midi_track(demo, role, label, bus, mapping, gain, fx=None, duck=None, color=None):
    track={'id':f'titan-{demo.lower()}-{role}','name':f'Demo {demo} — {label}','color':color or {'A':'#e6a15f','B':'#78b5d1','C':'#bd8fa4'}[demo],
      'gain':gain,'pan':0,'mute':False,'solo':False,'kind':'midi','instrument':'sample',
      'sampleMap':[{'pitch':pitch,'asset':mapping[asset]} for pitch,asset in mapping.get('_zones',[])],
      'sampleBank':f'titan-{demo.lower()}-{role}','notes':[],'clips':[],'bus':bus}
    # mapping value is keyed asset -> runtime SHA, zones are passed separately below
    track['sampleMap']=[{'pitch':pitch,'asset':mapping[asset]} for pitch,asset in mapping['_zones']]
    if fx: track['fx']=fx
    if duck: track['duck']=duck
    return track

def add_patterns(demo, tr):
    kick,snare,hats,perc,sub,mid = (tr[x] for x in ('kick','snare','hats','perc','sub','mid'))
    # All three grooves are different original arrangements; no old comparison pattern is copied.
    if demo == 'A':  # 3+2+3 eighth-cell accents: 0 / 6 / 10; hand-drum replies
        rows=[
          {'k':[0,10],'s':[4,12],'p':[6,14],'h':[2,6,10,14],'b':[(0,26),(7,27),(10,29)],'m':[(3,38),(9,41)]},
          {'k':[0,6,10],'s':[4,12],'p':[3,11,14],'h':[2,6,10,14],'b':[(0,26),(5,29),(13,27)],'m':[(3,38),(11,43)]},
          {'k':[0,10],'s':[4,12],'p':[6,11],'h':[2,6,10,14],'b':[(0,26),(7,27)],'m':[(5,41),(13,38)]},
          {'k':[0,6,10,14],'s':[4,12],'p':[3,6,11,14,15],'h':[2,6,10,12,14,15],'b':[(0,26),(5,27),(10,29),(15,26)],'m':[(3,38),(9,41),(14,43)]},
          {'k':[0],'s':[12],'p':[6],'h':[6,14],'b':[(0,26)],'m':[(9,38)]},
          {'k':[0,10],'s':[4,12],'p':[3,11,14],'h':[2,6,10,14],'b':[(0,26),(7,29),(13,27)],'m':[(3,38),(11,41)]},
          {'k':[],'s':[],'p':[15],'h':[],'b':[(15,26)],'m':[]},
          {'k':[0,6,10,13],'s':[4,12],'p':[3,6,11,14,15],'h':[2,4,6,8,10,12,14,15],'b':[(0,26),(5,27),(10,29),(14,26)],'m':[(3,38),(9,41),(15,43)]},
        ]
        for bi,r in enumerate(rows,1):
            for s in r['k']: event(kick,bi,s,36 if s%2==0 else 35,124 if s==0 else 106 if s in (6,10) else 92,1.2)
            for s in r['s']: event(snare,bi,s,38,116 if s==4 else 108,1.0)
            if bi in (2,4,6,8): event(snare,bi,10,40,34,0.6)
            for s in r['h']: event(hats,bi,s,46 if s==14 and bi in (4,8) else 42,67 if s%4==2 else 45,0.35)
            for j,s in enumerate(r['p']): event(perc,bi,s,[60,50,45][j%3],[101,78,88][j%3],.8)
            for s,p in r['b']: event(sub,bi,s,p,112 if s==0 else 94,2.4)
            for s,p in r['m']: event(mid,bi,s,p,91 if s%4 else 104,1.15)
    elif demo == 'B':  # shifting 5+5+6 sixteenth accent cycle; industrial half-time
        rows=[
          {'k':[0,5,10],'s':[8],'p':[3,11],'h':[2,7,13],'b':[(0,26),(6,27),(11,29)],'m':[(3,38),(9,41),(14,43)]},
          {'k':[0,5,10,14],'s':[8],'p':[1,6,11,15],'h':[2,5,9,13],'b':[(0,26),(5,29),(12,27)],'m':[(2,38),(7,41),(13,43)]},
          {'k':[0,10],'s':[8,14],'p':[3,8,13],'h':[1,5,11,15],'b':[(0,26),(7,27),(14,29)],'m':[(4,38),(11,41)]},
          {'k':[0,5,10,13,15],'s':[8],'p':[2,5,10,13,15],'h':[2,6,10,14],'b':[(0,26),(5,27),(10,29),(14,26)],'m':[(1,38),(7,41),(12,43)]},
          {'k':[0,10],'s':[8],'p':[4,12],'h':[2,10,14],'b':[(0,26),(8,27)],'m':[(3,38),(11,43)]},
          {'k':[0,5,10],'s':[8],'p':[1,6,11,14],'h':[2,5,9,13],'b':[(0,26),(6,29),(13,27)],'m':[(4,38),(12,41)]},
          {'k':[],'s':[],'p':[15],'h':[],'b':[],'m':[]},
          {'k':[0,5,10,13,15],'s':[8,14],'p':[2,5,10,13,15],'h':[2,6,10,14,15],'b':[(0,26),(5,27),(10,29),(14,26)],'m':[(1,38),(7,41),(12,43)]},
        ]
        for bi,r in enumerate(rows,1):
            for s in r['k']: event(kick,bi,s,36,126 if s==0 else 112 if s==10 else 98,1.1)
            for s in r['s']: event(snare,bi,s,38,119 if s==8 else 102,1.0)
            for s in r['h']: event(hats,bi,s,42,52 if s%2==0 else 38,.25)
            for j,s in enumerate(r['p']):
                pitch=70 if s in (3,11,15) else [45,50,60][j%3]
                velocity=104 if pitch==70 else [112,99,82][j%3]
                event(perc,bi,s,pitch,velocity,.6)
            for s,p in r['b']: event(sub,bi,s,p,112 if s==0 else 92,2.0)
            for s,p in r['m']: event(mid,bi,s,p,96 if s%2 else 84,1.0)
            if bi in (4,8): event(perc,bi,15,50,116,.5)
    else:  # duple low-end with 3-over-4 hand-drum cross-rhythm; kuthu-inspired, not transcription
        rows=[
          {'k':[0,8],'s':[4,12],'p':[0,5,10,15],'h':[2,6,10,14],'b':[(0,26),(8,29),(13,27)],'m':[(3,38),(11,43)]},
          {'k':[0,8,14],'s':[4,12],'p':[2,7,12],'h':[2,6,10,14],'b':[(0,26),(5,27),(8,29),(14,26)],'m':[(3,41),(9,38)]},
          {'k':[0,8],'s':[4,12],'p':[1,6,11,14],'h':[2,8,10,14],'b':[(0,26),(8,29),(12,27)],'m':[(3,38),(11,41)]},
          {'k':[0,6,8,14],'s':[4,12],'p':[0,5,10,13,15],'h':[2,6,10,12,14,15],'b':[(0,26),(6,27),(8,29),(13,26)],'m':[(1,38),(9,41),(14,43)]},
          {'k':[0,8],'s':[4,12],'p':[3,8,13],'h':[2,6,10,14],'b':[(0,26),(8,29)],'m':[(3,38),(11,43)]},
          {'k':[0,8,14],'s':[4,12],'p':[1,6,11,14],'h':[2,6,10,14],'b':[(0,26),(5,27),(8,29),(14,26)],'m':[(3,41),(9,38)]},
          {'k':[],'s':[],'p':[15],'h':[],'b':[(15,26)],'m':[]},
          {'k':[0,6,8,13,15],'s':[4,12],'p':[0,5,10,13,15],'h':[2,4,6,8,10,12,14,15],'b':[(0,26),(6,27),(8,29),(13,26)],'m':[(1,38),(9,41),(14,43)]},
        ]
        for bi,r in enumerate(rows,1):
            for s in r['k']: event(kick,bi,s,36,124 if s==0 else 108,1.2)
            for s in r['s']: event(snare,bi,s,38,115 if s==4 else 104,1.0)
            for s in r['h']: event(hats,bi,s,46 if s==14 and bi in (4,8) else 42,63 if s%4==2 else 42,.3)
            for j,s in enumerate(r['p']): event(perc,bi,s,[60,50,45][j%3],[104,82,91][j%3],.7)
            for s,p in r['b']: event(sub,bi,s,p,110 if s==0 else 91,2.1)
            for s,p in r['m']: event(mid,bi,s,p,95 if s%2 else 83,1.0)

def add_hook(demo, track):
    # Four-note, single-line D Phrygian character cells; hooks are independently muted.
    motifs={
      'A':[(5,0,62,2),(5,6,63,1),(6,0,57,2),(6,10,62,1),(8,0,62,2),(8,6,63,1),(8,12,57,2)],
      'B':[(4,0,50,1),(4,7,51,1),(4,13,57,1),(6,0,50,2),(6,9,53,1),(8,0,50,1),(8,11,51,2)],
      'C':[(5,0,62,1),(5,5,65,1),(5,10,63,1),(6,0,62,2),(8,0,62,1),(8,5,65,1),(8,10,63,2)]}
    for bar,step,pitch,gate in motifs[demo]: event(track,bar,step,pitch,88,gate)

def write_midi(path, demo, tracks):
    midi=mido.MidiFile(type=1,ticks_per_beat=TPQN); meta=mido.MidiTrack(); midi.tracks.append(meta)
    midi_meta=[mido.MetaMessage('set_tempo',tempo=round(60_000_000/BPM),time=0),mido.MetaMessage('time_signature',numerator=4,denominator=4,time=0),mido.MetaMessage('key_signature',key='D',time=0),mido.MetaMessage('text',text='Original D Phrygian rhythm-first Project Titan test; step grid at 136 BPM',time=0)]
    meta.extend(midi_meta)
    for t in tracks:
        if t.get('kind')!='midi' or not t.get('notes'): continue
        mt=mido.MidiTrack(); midi.tracks.append(mt); mt.append(mido.MetaMessage('track_name',name=t['name'].encode('ascii','replace').decode('ascii'),time=0))
        ch=9 if any(x in t['id'] for x in ['kick','snare','hats','perc']) else (1 if 'sub' in t['id'] else 2 if 'mid' in t['id'] else 3)
        events=[]
        for n in t['notes']:
            start=round(n['start']*BPM/60*TPQN); end=round((n['start']+n['duration'])*BPM/60*TPQN)
            vel=round(n['velocity']*127)
            events += [(start,1,mido.Message('note_on',channel=ch,note=n['pitch'],velocity=max(1,vel))), (max(start+1,end),0,mido.Message('note_off',channel=ch,note=n['pitch'],velocity=0))]
        events.sort(key=lambda x:(x[0],x[1])); prev=0
        for tick,_,msg in events: msg.time=max(0,tick-prev);mt.append(msg);prev=tick
        mt.append(mido.MetaMessage('end_of_track',time=0))
    path.parent.mkdir(parents=True,exist_ok=True);midi.save(path)

def main():
    if not OUT.is_dir(): OUT.mkdir(parents=True)
    rows=verified_master_samples(); indian=verified_indian_texture()
    state=call('/api/project'); existing=call('/api/projects')
    if any(p['name']==NAME for p in existing): raise SystemExit(f'Project already exists: {NAME}; refusing duplicate/overwrite')
    assets=call('/api/assets'); known={x['id'] for x in assets}
    runtime={key:upload_if_missing(row['path'],known) for key,row in rows.items()}
    indian_asset=upload_if_missing(indian['path'],known)
    tracks=[]; buses=[]; midi_manifest={}
    groups={
      'A':('titan-a-core','titan-a-layers','#e6a15f'),
      'B':('titan-b-core','titan-b-layers','#78b5d1'),
      'C':('titan-c-core','titan-c-layers','#bd8fa4'),
    }
    maps={
      'kick':{'_zones':[(35,'kick_alt'),(36,'kick')], 'kick_alt':runtime['kick_alt'],'kick':runtime['kick']},
      'snare':{'_zones':[(38,'snare'),(40,'snare_alt')], 'snare':runtime['snare'],'snare_alt':runtime['snare_alt']},
      'hats':{'_zones':[(42,'hat_closed'),(46,'hat_open')], 'hat_closed':runtime['hat_closed'],'hat_open':runtime['hat_open']},
      'perc':{'_zones':[(45,'tom_low'),(50,'tom_high'),(60,'darbuka'),(70,'metal_accent')], 'tom_low':runtime['tom_low'],'tom_high':runtime['tom_high'],'darbuka':runtime['darbuka'],'metal_accent':runtime['metal_accent']},
      'sub':{'_zones':[(24,'sub_c1'),(31,'sub_g1')], 'sub_c1':runtime['sub_c1'],'sub_g1':runtime['sub_g1']},
      'mid':{'_zones':[(33,'bass_a1'),(40,'bass_e2')], 'bass_a1':runtime['bass_a1'],'bass_e2':runtime['bass_e2']},
    }
    for demo,(core,layers,color) in groups.items():
        buses += [
          {'id':core,'name':f'Demo {demo} — Drums + Bass Core','gain':1,'pan':0,'mute':demo!='A','fx':[{'type':'compressor','threshold':-11,'knee':5,'ratio':2.1,'attack':.006,'release':.12}]},
          {'id':layers,'name':f'Demo {demo} — Hook / Field Texture','gain':.62,'pan':0,'mute':True,'fx':[]},
        ]
        all=[]; by={}
        specs=[('kick','Kick',maps['kick'],.92,[{'type':'highpass','frequency':25},{'type':'lowpass','frequency':180}],None),
          ('snare','Snare',maps['snare'],.82,[{'type':'highpass','frequency':100}],None),
          ('hats','Hats',maps['hats'],.58,[{'type':'highpass','frequency':3500}],None),
          ('perc','Toms + Metal Accents' if demo=='B' else 'Hand Drum + Toms',maps['perc'],.72,[{'type':'highpass','frequency':70}],None),
          ('sub','Sub Bass',maps['sub'],1.12,[{'type':'highpass','frequency':26},{'type':'lowpass','frequency':90}],{'source':f'titan-{demo.lower()}-kick','amount':.48}),
          ('mid','Distorted Midbass',maps['mid'],.76,[{'type':'highpass','frequency':100},{'type':'lowpass','frequency':780},{'type':'saturation','drive':3.4,'mix':.25}],{'source':f'titan-{demo.lower()}-kick','amount':.30})]
        for role,label,mapping,gain,fx,duck in specs:
            t=midi_track(demo,role,label,core,mapping,gain,fx,duck,color);tracks.append(t);all.append(t);by[role]=t
        add_patterns(demo,by)
        hook={'id':f'titan-{demo.lower()}-hook','name':f'Demo {demo} — Original Villain Motif','color':color,'gain':.42,'pan':0,'mute':False,'solo':False,'kind':'midi','instrument':'sawtooth','notes':[],'clips':[],'bus':layers,'fx':[{'type':'lowpass','frequency':2100},{'type':'saturation','drive':2.2,'mix':.16}]}
        add_hook(demo,hook);tracks.append(hook);all.append(hook)
        midi_manifest[demo]=all
        if demo=='A':
            # Recorded thavil+nadaswaram field phrase: separate optional lane, not a quantized kit.
            field={'id':'titan-a-thavil-field','name':'Demo A — Thavil + Nadaswaram field excerpt (CC BY 4.0)','color':color,'gain':1,'pan':0,'mute':False,'solo':False,'kind':'audio','clips':[{'id':'titan-a-thavil-field-clip','name':'Thakil & Nadaswaram during temple Deeparadhana — excerpt','asset':indian_asset,'start':round(3*BAR,6),'offset':0,'duration':4.0,'gain':.24,'fadeIn':.12,'fadeOut':.35}],'bus':layers}
            tracks.append(field);all.append(field)

    project={'name':NAME,'bpm':BPM,'key':'D Phrygian','fps':24,'duration':round(DURATION,6),'master':.88,
      'markers':[{'id':'titan-start','name':'Core audition — drums + bass only','time':0},{'id':'titan-break','name':'Bar 7 — deliberate break','time':round(6*BAR,6)},{'id':'titan-drop','name':'Bar 8 — groove drop / final fill','time':round(7*BAR,6)},{'id':'titan-end','name':'Eight-bar audition end','time':round(DURATION,6)}],
      'loop':{'start':0,'end':round(DURATION,6)},'video':None,'buses':buses,'tracks':tracks}

    manifest={'project_name':NAME,'bpm':BPM,'meter':'4/4','key':'D Phrygian','bar_count':8,'duration_seconds':round(DURATION,4),
      'production_plan':{'A':'folk/electronic 3+2+3 eighth-cell accents; one CC BY field excerpt on independently muted layer bus','B':'industrial shifting 5+5+6 sixteenth accents, half-time snare','C':'kuthu-inspired duple kick with three-over-four hand-drum replies; not a transcription of a specific traditional tala'},
      'source_sample_palette':{k:{x:rows[k].get(x) for x in ('asset_id','relative_path','sha256','license','sample_pack','attribution')} for k in rows},
      'indian_field_texture':{x:indian.get(x) for x in ('asset_id','relative_path','sha256','license','license_url','attribution','instrument_tags','notes','authenticity','automatic_commercial_selection','commercial_production_permissions')},
      'signal_selection_evidence':{'kick':'CC0 Virtuosity close kick; analysis: strong early transient, 95% energy 60–120Hz; content hash verified','snare':'CC0 VCSL snare; early 100ms RMS about -9.8 dBFS','sub':'CC0 AudioTools sub C1, primarily <60Hz; kick sidechain 0.48','midbass':'CC0 AudioTools FatSaw A1/E2, filtered 100–780Hz + modest saturation; kick duck 0.30','tom_darbuka':'CC0 recorded samples used as sparse responses/fills; no claim they are Tamil folk instruments'},
      'sample_instrument_scope':'The only licensed Indian sample in the current audition is an optional combined thavil+nadaswaram field recording. It is not treated as isolated or tempo-locked hits. Staging, research-only, noncommercial and ShareAlike assets were not selected.',
      'project_revision':None,'project_id':None,'previous_projects_preserved':True,'midi_files':[]}
    # Save provenance and six editable MIDI files before project creation; no overwrite.
    OUT.mkdir(parents=True,exist_ok=True)
    for demo,ts in midi_manifest.items():
        core=[t for t in ts if t.get('kind')=='midi' and not t['id'].endswith('-hook')]
        with_hook=[t for t in ts if t.get('kind')=='midi']
        for suffix,selected in [('core_8bars',core),('with_motif_8bars',with_hook)]:
            path=OUT/'midi'/f'demo_{demo}_{suffix}.mid'; write_midi(path,demo,selected); manifest['midi_files'].append(str(path.relative_to(ROOT)))
    mp=OUT/'production_manifest.json';mp.write_text(json.dumps(manifest,indent=2,ensure_ascii=False)+'\n')
    session=call('/api/session'); token=session['token']
    saved=call('/api/projects','POST',{'globalRevision':state['globalRevision'],'label':'Create Project Titan three-groove audition project','project':project},token)
    manifest['project_revision']=saved['revision'];manifest['project_id']=saved['projectId'];mp.write_text(json.dumps(manifest,indent=2,ensure_ascii=False)+'\n')
    print(json.dumps({'project_id':saved['projectId'],'revision':saved['revision'],'project_name':NAME,'tracks':len(tracks),'buses':len(buses),'duration_seconds':round(DURATION,4),'midi_files':manifest['midi_files'],'manifest':str(mp)},indent=2))

if __name__=='__main__': main()
