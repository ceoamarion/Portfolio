'use strict';
// These tiny prerecorded samples are buffered locally so seeking also works on
// static hosts that ignore HTTP Range requests. No media leaves the browser.
const mediaUrls=[];
document.querySelectorAll('video').forEach(async video=>{
 try {
  const response=await fetch(video.querySelector('source').getAttribute('src'));
  if(!response.ok)throw new Error('Sample unavailable');
  const url=URL.createObjectURL(await response.blob());mediaUrls.push(url);
  video.src=url;video.load();
 } catch {
  document.querySelector('#error').textContent='A recorded sample could not load. Reload to retry; scene evidence remains available below.';
 }
});
addEventListener('pagehide',()=>mediaUrls.forEach(url=>URL.revokeObjectURL(url)));
const stages = [
 ['Ingest','Recorded metadata','app/pipeline/ingest.py + ffmpeg_utils.py','The original stage probes media and creates proxies and a filmstrip. This sample records an actual ffprobe result; full ingest was not run.'],
 ['Transcribe','Not executed','app/pipeline/transcribe.py','Whisper supports CUDA float16, CUDA int8 and CPU int8 fallback. This color sample has no speech. No transcript is claimed.'],
 ['Scene detect','Recorded execution','app/pipeline/scenes.py','The original FFmpeg scene-score stage detected two cuts at 2 and 4 seconds and extracted three keyframes. These are real outputs from synthetic footage.'],
 ['AI annotate','Not executed','app/pipeline/annotate.py','Scene descriptions and take analysis depend on the configured Gemini or local Ollama model. No model results are simulated here.'],
 ['Edit plan','Local interaction','app/pipeline/plan.py','The original application uses AI planning. The scene selection above is a separate browser-only planning exercise, with a downloadable plan clearly labeled as manual.'],
 ['AI director','Not executed','app/pipeline/polish.py + director.py','The original pipeline can plan camera moves, overlays and generated b-roll. These features need configured models; this demonstration makes no successful execution claim.'],
 ['Reframe','Not executed','app/pipeline/reframe.py','The original pipeline tracks subjects for vertical cropping. The recorded color example uses a fixed CPU center crop instead; no subject tracking is claimed.'],
 ['Render','CPU helper only','app/pipeline/render.py + ffmpeg_utils.py','The original renderer has NVENC and CPU encoding paths. The shown result was genuinely cropped and encoded with FFmpeg through the existing helper, without invoking the full render stage.'],
 ['Quality control','Not executed','app/pipeline/qc.py','The original code supports AI review and iterative repair. No generated QC score or report is claimed. Verify final output manually before use.']
];
const buttons = document.querySelector('#stages');
stages.forEach((stage,i)=>{const b=document.createElement('button');b.textContent=stage[0];b.type='button';b.setAttribute('aria-pressed','false');b.addEventListener('click',()=>showStage(i));buttons.append(b);});
function showStage(i){[...buttons.children].forEach((b,n)=>b.setAttribute('aria-pressed',String(n===i)));const [name,status,source,description]=stages[i];const d=document.querySelector('#detail');d.replaceChildren();for(const [tag,text] of [['h3',name],['p',status],['p',description],['code',source]]){const e=document.createElement(tag);e.textContent=text;if(text===status)e.className='status';d.append(e);}}
showStage(2);
let evidence;const selected=new Set();
function update(){const scenes=evidence.scenes.filter(s=>selected.has(s.id));document.querySelector('#plan-status').textContent=`${scenes.length} scenes selected · ${scenes.reduce((total,s)=>total+s.end-s.start,0).toFixed(1)} seconds in local plan`;}
fetch('evidence.json').then(r=>{if(!r.ok)throw Error('Evidence unavailable');return r.json();}).then(data=>{evidence=data;document.querySelector('#measurement').textContent=`Recorded scene-stage runtime: ${data.scene_detection_seconds} s`;for(const scene of data.scenes){selected.add(scene.id);const card=document.createElement('div');card.className='scene';const img=document.createElement('img');img.src=scene.keyframe;img.alt=`Generated color keyframe for scene ${scene.id+1}`;const seek=document.createElement('button');seek.textContent=`Scene ${scene.id+1} · ${scene.start}–${scene.end}s`;seek.addEventListener('click',()=>{document.querySelector('#source').currentTime=scene.start;});const label=document.createElement('label');const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.checked=true;checkbox.dataset.id=scene.id;checkbox.addEventListener('change',()=>{checkbox.checked?selected.add(scene.id):selected.delete(scene.id);update();});label.append(checkbox,document.createTextNode('Include in local plan'));card.append(img,seek,label);document.querySelector('#timeline').append(card);}update();}).catch(()=>{document.querySelector('#error').textContent='Recorded evidence could not be loaded. Reload this page or consult the technical case study.';document.querySelector('#measurement').textContent='Evidence unavailable';});
document.querySelector('#reset').addEventListener('click',()=>{if(!evidence)return;evidence.scenes.forEach(s=>selected.add(s.id));document.querySelectorAll('input[type=checkbox]').forEach(c=>c.checked=true);update();});
document.querySelector('#download').addEventListener('click',()=>{if(!evidence)return;const result={mode:'manual-browser-plan',disclosure:'User-selected scenes. No AI processing or new render performed.',source_sha256:evidence.source_sha256,segments:evidence.scenes.filter(s=>selected.has(s.id)).map(s=>({start:s.start,end:s.end}))};const url=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='vertical-manual-plan.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
