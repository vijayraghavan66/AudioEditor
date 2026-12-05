# Video-to-music research and implementation direction

Research snapshot: 2026-12-05. This note records ideas that can inform CineScore's provider-independent film-scoring workflow. It is not an evaluation of model quality, a model integration, or evidence that any cited model runs on the target Mac.

## What the cited work contributes

| Work | Research contribution | Reusable product idea | Integration caveat |
| --- | --- | --- | --- |
| [CMT (ACM MM 2021)](https://arxiv.org/abs/2111.08380) | A symbolic controllable transformer maps video timing to musical beat, optical-flow motion speed to note density, and motion saliency to chord/event strength; genre and instruments are global controls. Its formulation does not require paired video/music training data. | Keep tempo, rhythmic density, accent strength, genre, and instrument choice as separate controls. Treat shot changes and motion peaks as *soft* musical hit-point evidence. Make the cue curve editable. | Stronger rhythm matching can reduce musical structure in the paper's evaluation. Never force each cut into an accent or keep maximum density throughout. Its instrument set is narrow for Tamil cinema. |
| [V-MusProd / SymMV (ICCV 2023)](https://arxiv.org/abs/2211.11248) | A symbolic-video benchmark with annotated music and a staged chord → melody → accompaniment generation approach, conditioned on semantic, color, and motion features; the paper also proposes a retrieval-based video/music correspondence metric (VMCP). | Keep semantic, visual-tone, and motion evidence as distinct signals. Compose the harmony and main motif first; arrange accompaniment around them. Add retrieval-based correspondence to offline evaluation, alongside human review. | The official [SymMV repository](https://github.com/zhuole1025/SymMV) currently says its code will be released later; its dataset/sample terms must be reviewed before use. The paper's benchmark is not a production engine. |
| [Video2Music (2024)](https://arxiv.org/abs/2311.00968) | MuVi-Sync annotations combine semantics, scene offset, motion, and emotion with MIDI/chords, note density, and loudness. An Affective Multimodal Transformer and a post-generation regressor model affective similarity and vary density/loudness across the clip. | Use an emotional/energy *trajectory* and section-relative density/loudness controls rather than a single scene label. Preserve timestamped scene offsets. Learn style/affect separately from exact note content. | The [official implementation](https://github.com/AMAAI-Lab/Video2Music) uses Python/PyTorch, downloaded checkpoints and a SoundFont, and is built around music-video data. Its README still lists adding drums as TODO for its demo. Its weights, SoundFont, and dataset are separate assets; their licenses and target-Mac behavior need checking. |
| [Diff-BGM (CVPR 2024)](https://arxiv.org/abs/2405.11913) | Uses dynamic video features for rhythm and semantic features for melody/atmosphere, with segment-aware cross-attention to align the sequence. BGM909 includes shot and multimodal annotations. | Maintain time-indexed video segments and align sections/cues to them. Pass local rhythmic controls separately from global semantic/style controls. The audio and symbolic adapters should both consume the same cue sheet. | The [official repository](https://github.com/sizhelee/Diff-BGM) expects pretrained VideoCLIP/BLIP/BERT/TransNetV2-related assets and extracted datasets; it is a research stack, not a light drop-in provider. No reuse license was apparent in the repository metadata at this review, so do not copy its code or assets without checking. |
| [FilmComposer (CVPR 2025)](https://openaccess.thecvf.com/content/CVPR2025/papers/Xie_FilmComposer_LLM-Driven_Music_Production_for_Silent_Film_Clips_CVPR_2025_paper.pdf) | Models film workflow stages: visual processing and motion spotting, rhythm-conditioned MusicGen, melody assessment, multi-agent arrangement, then DAW mix. It combines symbolic and waveform generation and exposes intervention at production stages. | Keep the workflow inspectable: analyze/spot → compose → arrange → mix, with user approval and section-level revision. Use symbolic plans to keep edits and mappings inspectable, and a waveform renderer for final sound. | The [official repository](https://github.com/Apple-jun/FilmComposer) currently says the model and training pipeline are “coming soon.” MusicPro-7k access requires following its Terms of Use. The paper's full method is therefore not presently an installable, independently verified CineScore engine. |

The survey requested by the user, [Vision-to-Music Generation: A Survey (ISMIR 2025)](https://arxiv.org/abs/2503.21254), categorizes general videos, human-motion videos, and images separately, and distinguishes symbolic from waveform outputs. Its companion [curated list](https://github.com/wzk1015/Awesome-Vision-to-Music-Generation) is a discovery index; primary papers and current code/data terms remain the sources of truth.

## CineScore architecture recommendation

Use one normalized, revisioned **film cue sheet** as the boundary between vision and composition. The analyzer should emit a bounded sequence of records such as:

```json
{
  "timeSeconds": 32.1,
  "kind": "character-reveal",
  "description": "A figure steps into the lit doorway",
  "visualEvidence": ["frame-012"],
  "motionEnergy": 0.74,
  "emotion": "menacing",
  "confidence": 0.66,
  "musicalIntent": {
    "energy": 0.82,
    "density": 0.62,
    "accent": "downbeat-hit",
    "preserveMotif": true
  }
}
```

These fields are an adapter contract proposal, not a claim that the current application already produces character-reveal detections. Each visual statement should point to a sampled frame or bounded clip interval, include uncertainty, and remain editable. Motion features should be numerically labeled as motion measures; a cut detector alone must never be shown as action/emotion understanding.

Recommended stages:

1. **Local media pass:** FFprobe metadata, scene-cut candidates, time base/audio streams, and bounded frame extraction. In one decoder pass, favor scene representatives and frames just before/after cuts; add a modest uniform sample for long shots. Downscale before inference. Never submit every frame.
2. **Motion pass:** calculate a low-cost frame-to-frame motion-energy curve; optionally a maintained optical-flow provider when available. Normalize per shot and expose the curve. Motion energy can suggest rhythmic density; it cannot identify a person, gesture, or intent.
3. **Semantic pass:** a configurable vision provider receives selected timestamped frames and requests structured event/action/atmosphere observations grounded in frame IDs. A local endpoint is preferred. Remote processing remains opt-in per media. If unavailable, preserve the cue sheet as “technical cuts only” with no semantic labels.
4. **Spotting pass:** merge cuts, motion peaks, user notes, and model observations into proposed hit points. Keep multiple evidence sources visible and allow correction. Use bar/phrase-aware snapping as a composer proposal, not a hard sync rule.
5. **Composition pass:** call any configured symbolic or waveform engine through an adapter. The contract takes a validated cue sheet, style brief, production profile, seed, duration, and optional available sample IDs; it returns a score plan or render plus provenance/capabilities. Reject unknown operations and preserve track/note IDs. Engine identity must be chosen by configuration/task, not baked into the film scorer.
6. **Production/evaluation pass:** map tracks to the user's local sample/instrument catalogue, render a bounded preview, and show timeline changes. Evaluate cue coverage, phrase continuity, density/energy trajectory, and loudness; use human A/B preference for subjective quality. Never claim that objective metrics prove a score is good.

CMT and Diff-BGM motivate **soft local control signals**, while V-MusProd and FilmComposer motivate **staged composition and inspectable arrangement**. Together these suggest a better fit for CineScore than one opaque end-to-end “video in, soundtrack out” model: let visual inference describe/spot, let pluggable engines compose, and let CineScore retain arrangement, sample mapping, render, and revision authority.

## M5, 16 GB local target

No model in this survey was benchmarked here on the user's Apple M5. Treat local performance as an acceptance measurement, not an assumption. Keep heavy steps sequential: probe/extract → vision pass → release its model/cache where supported → symbolic composition → sample render/mix. Cap image dimensions/frame count, batch frames, avoid holding full-resolution decoded video and model weights simultaneously, cancel promptly, and persist intermediate artifacts outside Git. A local OpenAI-compatible endpoint boundary can accommodate MLX or another runtime without making the application require MLX/MPS. Do not add a model download to the application or silently fall back to remote inference.

An initial Mac benchmark should record provider/model/version, cold and warm latency, peak resident memory, frame count/bytes, generation duration, and cancellation behavior over short and longer clips. Compare semantic grounding and timestamp error against a small manually annotated clip set. Quality acceptance must separately listen to the mix and assess Tamil musical identity, groove, cue alignment, and musical development.

## Current application boundary

At the `50489fb` checkpoint, CineScore has bounded FFmpeg cut detection, representative frames, an optional consent-gated vision client, normalized timestamp-grounded observations, editable cue sheet, a synthetic deterministic fixture, and a provider-independent composition-task layer. Those pieces do **not** implement the above research models. No CMT, V-MusProd, Video2Music, Diff-BGM, or FilmComposer inference has been run as part of this review. Synthetic QA confirms pipeline contracts only, not real-world semantic accuracy or musical quality.

Before integrating external implementation or weights, inspect repository/model/data licenses, dependencies, checkpoints, training-data terms, hardware needs, and whether inference runs without an undocumented hosted service. A paper's availability or a public repository does not itself grant permission to redistribute a dataset, soundfont, pretrained weight, or generated sample.

## Primary references

- [Vision-to-Music Generation: A Survey (ISMIR 2025)](https://arxiv.org/abs/2503.21254); [curated repository](https://github.com/wzk1015/Awesome-Vision-to-Music-Generation).
- [Video Background Music Generation with Controllable Music Transformer (CMT)](https://arxiv.org/abs/2111.08380); [official code](https://github.com/wzk1015/video-bgm-generation).
- [Video Background Music Generation: Dataset, Method and Evaluation (V-MusProd/SymMV)](https://arxiv.org/abs/2211.11248); [official dataset/code repository](https://github.com/zhuole1025/SymMV).
- [Video2Music: Suitable Music Generation from Videos using an Affective Multimodal Transformer](https://arxiv.org/abs/2311.00968); [official implementation](https://github.com/AMAAI-Lab/Video2Music); [MuVi-Sync dataset record](https://zenodo.org/records/10057093).
- [Diff-BGM: A Diffusion Model for Video Background Music Generation](https://arxiv.org/abs/2405.11913); [official implementation](https://github.com/sizhelee/Diff-BGM).
- [FilmComposer: LLM-Driven Music Production for Silent Film Clips (CVPR 2025)](https://openaccess.thecvf.com/content/CVPR2025/papers/Xie_FilmComposer_LLM-Driven_Music_Production_for_Silent_Film_Clips_CVPR_2025_paper.pdf); [project page](https://apple-jun.github.io/FilmComposer.github.io/); [official repository and dataset terms](https://github.com/Apple-jun/FilmComposer).
