/* Static adapter for the ORIGINAL editor UI. No backend/AI requests are made. */
'use strict';
const DEMO_KEY='vertical-original-ui-v1';
let model;const clipUrls={};
const base=new URL('.',location.href);const nativeFetch=window.fetch.bind(window);
window.fetch=(input,options={})=>{
 const url=new URL(input instanceof Request?input.url:String(input),base);
 const method=options.method||(input instanceof Request?input.method:'GET');
 if(method.toUpperCase()!=='GET'||url.origin!==base.origin||!url.pathname.startsWith(base.pathname)||url.pathname.includes('/api/'))return Promise.reject(new Error('Static demo blocks uploads and backend requests.'));
 return nativeFetch(input,options);
};
XMLHttpRequest.prototype.open=function(){throw new Error('Uploads are unavailable in this static demo.');};

const ready=fetch('seed.json').then(r=>{if(!r.ok)throw Error('Demo seed unavailable');return r.json()}).then(seed=>{
 model=seed;try{const saved=JSON.parse(localStorage.getItem(DEMO_KEY));if(saved?.project?.id===seed.project.id&&saved.analysis?.plan?.segments)model={...seed,...saved};}catch{}
 return Promise.all(['source.mp4','vertical.mp4'].map(async name=>{const r=await fetch('media/'+name);if(!r.ok)throw Error('Recorded media unavailable');clipUrls[name]=URL.createObjectURL(await r.blob());})).then(()=>model);
});
const copy=v=>structuredClone(v);
function persist(){try{localStorage.setItem(DEMO_KEY,JSON.stringify({project:model.project,analysis:model.analysis}));}catch{throw Error('Browser storage unavailable; changes remain in this tab only.');}}
window.reviewerMedia=p=>clipUrls[p==='proxy.mp4'?'source.mp4':p==='output.mp4'?'vertical.mp4':p]||('media/'+p);
window.reviewerApi=async(path,opts={})=>{
 await ready;const method=opts.method||(opts.json!==undefined?'POST':'GET');const data=opts.json||{};
 if(path==='/api/system')return {defaults:model.defaults,stages:model.stages,transitions:['cut','fade','dissolve','wipeleft','wiperight','slideleft','slideright'],ffmpeg:null,ffmpeg_error:'Not running: recorded CPU outputs only',nvenc:false,ollama:false,ollama_models:[],ollama_error:'No local model in static demo',gemini:false,gemini_spend:{month:0,budget:0},worker:{current:null,queued:[]},gemini_models:[],gemini_image_models:[]};
 if(path==='/api/health')return [{level:'warning',name:'Recorded demo',detail:'Original editor UI; scene detection is recorded, edits save locally. AI/Whisper/GPU processing is not running.'}];
 if(path==='/api/queue')return {max:0,jobs:[]};
 if(path==='/api/library')return {music:[],sounds:[]};
 if(path==='/api/support')return [];
 if(path==='/api/taste')return {rules:[],settings:{},history:[]};
 if(path==='/api/doctor')return [{name:'Static browser demonstration',status:'warn',detail:'Python, GPU and AI providers are not connected.',fix:'Use the original local application for full processing.'}];
 if(path==='/api/usage')throw Error('No API calls or costs occur here. Production usage is not connected.');
 if(path==='/api/projects'&&method==='GET')return [{...copy(model.project),stages:Object.fromEntries(Object.entries(model.project.stages).map(([k,v])=>[k,v.status]))}];
 const route=path.replace('/api/projects/recorded-colors','');
 if(route===''&&method==='GET')return copy(model.project);
 if(route==='/analysis'&&method==='GET')return copy(model.analysis);
 if(route==='/name'&&method==='PUT'){model.project.name=String(data.name).slice(0,120)||'Recorded synthetic scene test';persist();return copy(model.project);}
 if(route==='/settings'&&method==='PUT'){for(const [k,v]of Object.entries(data))if(k in model.defaults)model.project.settings[k]=v;persist();return copy(model.project.settings);}
 if(route==='/plan'&&method==='PUT'){
  if(!Array.isArray(data.segments)||data.segments.some(s=>!Number.isFinite(s.start)||!Number.isFinite(s.end)||s.start<0||s.end>6||s.end<=s.start))throw Error('Keep each clip inside the six-second recorded source.');
  model.analysis.plan={...model.analysis.plan,title:String(data.title||'').slice(0,120),segments:copy(data.segments),source:'manual browser edit',edited:true};persist();return copy(model.analysis.plan);
 }
 if(route==='/sounds'&&method==='GET')return [];
 throw Error('Unavailable in static demo: '+(route||path)+'. No processing, uploads or paid AI calls were performed.');
};
document.querySelector('#demoReset').onclick=()=>{localStorage.removeItem(DEMO_KEY);localStorage.removeItem('ve.pid');location.reload();};
// Capture uploads and processing actions before original handlers can use XHR.
// Original editing/navigation controls remain attached to the original app code.
document.addEventListener('click',event=>{
 const button=event.target.closest('button,label');if(!button)return;
 if(button.matches('#newBtn,#bigPick,#deleteBtn,#upGo,#upRefPick')||button.querySelector('input[type=file]')){
  event.preventDefault();event.stopImmediatePropagation();alert('This static review uses the recorded synthetic sample only. Uploads and server processing are unavailable. Use Reset demo to restore edits.');
 }
},true);
document.addEventListener('drop',event=>{event.preventDefault();event.stopImmediatePropagation();alert('File uploads are unavailable in this static demonstration.');},true);

document.addEventListener('change',event=>{if(event.target.matches('input[type=file]')){event.stopImmediatePropagation();event.target.value='';alert('Uploads are unavailable in this static demo.');}},true);
