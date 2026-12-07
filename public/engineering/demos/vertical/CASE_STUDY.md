# Vertical AI Editor — technical case study

Verified 2026-12-07 against source commit `2680b97345ec685634e8b165ab855547b280faf7`.

## Problem and implementation

The project automates the conversion of footage into short vertical videos. Its actual implementation is a Python FastAPI server with a vanilla JavaScript editor, a bounded in-process worker queue, disk-backed JSON projects and staged media artifacts. It integrates FFmpeg, faster-whisper, OpenCV, Gemini and Ollama. It is a local workstation application, not a multi-tenant hosted service.

Source references in the private repository (paths supplied instead of inaccessible public links):

| Concern | Source |
|---|---|
| HTTP routes, streaming uploads, project editing and media serving | `app/main.py` |
| Atomic JSON writes, project identifiers and stage definitions | `app/store.py` |
| Worker queue, cancellation and stage orchestration | `app/runner.py` |
| Encoding selection, probing and subprocess progress | `app/pipeline/ffmpeg_utils.py` |
| Scene scoring, shot boundaries and keyframes | `app/pipeline/scenes.py` |
| Whisper CUDA/CPU fallback | `app/pipeline/transcribe.py` |
| AI planning, rendering and iterative review | `app/pipeline/plan.py`, `render.py`, `qc.py` |
| Gemini and local model integrations | `app/gemini_client.py`, `app/ollama_client.py` |

```mermaid
flowchart LR
  UI[Vanilla JS editor] --> API[FastAPI]
  API --> Queue[Bounded worker queue]
  Queue --> Stages[Python processing stages]
  Stages --> FFmpeg[FFmpeg CPU or NVENC]
  Stages --> Models[Whisper / Gemini / Ollama]
  Stages --> Store[JSON artifacts and local media]
  Store --> UI
```

## Honest browser demonstration

The new isolated explorer ships no application credentials or private footage and makes no API calls. It includes an actually generated six-second synthetic color video, real results from the existing scene-detection stage, extracted keyframes and a genuine CPU center-crop encoding made through the existing FFmpeg helper. This is partial processing evidence, not a successful full-pipeline run.

Reviewers can seek detected scenes, include or exclude scenes from a browser-only manual plan, download that plan and explore the source-backed stage architecture. The original application and visual identity are preserved. Changes reset on refresh.

No prerecorded customer footage or completed AI outputs existed in the inspected repository. Transcription, AI planning, AI quality assurance and subject tracking are explicitly marked unexecuted. A full technical video walkthrough and authentic speech-based end-to-end sample remain pending.

## Recorded verification

- `python demo/generate_evidence.py`: passed; two cuts detected at 2 and 4 seconds, three keyframes; original stage duration 0.5379 seconds in one local run. This is not a benchmark.
- `python -m compileall -q app`: passed syntax compilation; not a full application build or runtime test.
- `node --check demo/app.js`: passed.
- `python demo/serve.py` then `node demo/verify.cjs`: Chromium headless passed selection, reset, seeking, disclosure, download and horizontal-overflow checks at 1280px and 390px; zero page JavaScript errors. Screenshots inspected.
- Initial video-seeking test failed under Python's basic HTTP server because it lacked byte-range handling. A small local verification server with range support resolved this; deployment hosting must support media ranges.

The machine-readable evidence records FFmpeg version, source SHA-256, source commit, UTC timestamp and actual metadata. No comparable optimization baseline, Lighthouse, cross-browser or full dependency-vulnerability result is claimed.

## Hosting and maintenance

Publish only this allowlist to static hosting: `index.html`, `style.css`, `app.js`, `evidence.json`, `CASE_STUDY.md`, `source.mp4`, `vertical.mp4` and `keyframes/`. All URLs are relative and work under `/demos/vertical/`. Do not publish the original project data directory, Python server or private source. Preserve the repository's private visibility.

To regenerate: Python 3, FFmpeg and the project's `requests` dependency are sufficient for this sample. Run the generator from the repository root. Review every regenerated artifact before publication. Production AI processing additionally requires configured models/API credentials; there is no reason to provision a GPU for the static explorer.

## Security and limitations

The original API has no authentication or role-based authorization and exposes mutation endpoints and project media. Streaming uploads have no enforced size limit. Dependencies are largely unpinned. These are blockers to exposing the workstation API publicly, not findings against the isolated static explorer. No credentials were added. Public demonstration uses synthetic data exclusively and cannot issue transactions or paid model calls. No production data was accessed.

The demo is a limited engineering exhibit. It is not a hosted AI editor, and does not demonstrate production scaling, user isolation or end-to-end AI quality.
