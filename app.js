/* 箱庭譜面工房 — browser-only chart editor and rhythm preview */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const q = (sel, root = document) => root.querySelector(sel);
  const qa = (sel, root = document) => [...root.querySelectorAll(sel)];
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const uid = () => Math.random().toString(36).slice(2, 10);
  const KEYS = ['d', 'f', 'g', 'h', 'j', 'k'];
  const COLORS = {tap:'#2f7bff', long:'#ff2e88', wide:'#35e6ff', offbeat:'#bd8cff', waltz:'#00b35c', skill:'#ffe46c', 'wide-waltz':'#9dff2e', 'wide-long':'#ff9ec7'};
  const isLongType=t=>t==='long'||t==='wide-long';
  const isWaltzType=t=>t==='waltz'||t==='wide-waltz';
  const isSpanType=t=>t==='wide'||t==='wide-long'||t==='wide-waltz';
  const finiteOr=(v,f)=>{const n=Number(v);return Number.isFinite(n)?n:f};
  const spanOf=n=>n.type==='wide-waltz'?2:isSpanType(n.type)?clamp(Math.round(finiteOr(n.span,n.type==='wide'?6:2)),1,6):1;
  // ワイド系は lane+span が 0..6 に収まるよう、幅を保ってレーン側を寄せる（wide-waltzは幅2固定・lane<=4）
  function normalizeWideLane(n){if(n.type==='wide-waltz'){n.span=2;n.lane=clamp(Math.round(finiteOr(n.lane,0)),0,4)}else if(n.type==='wide'||n.type==='wide-long'){n.span=spanOf(n);n.lane=clamp(Math.round(finiteOr(n.lane,0)),0,6-n.span)}else{n.lane=clamp(Math.round(finiteOr(n.lane,0)),0,5);delete n.span}return n}
  const tempoKey=()=>chart.initial.bpm+'|'+JSON.stringify(chart.tempos);
  const recordKeyFor=(meta,isUser)=>`${meta?.title||''}|${meta?.artist||''}|${String(meta?.difficulty||'NORMAL').toUpperCase()}`+(isUser?'|user':'');
  const GAME = {
    judgement: { perfect:41.7, great:83.3, ok:108.3, bad:125 },
    life: { start:100, miss:-8, bad:-8, good:2.2, failAt:0, clearAccuracy:0.50, clearMinimumShare:0.50 }, support:{adjacentBoundaryRatio:0.22,longReleaseGraceMs:120,longLaneDrift:1},
    score: { perfect:1000, great:800, ok:500, bad:0, miss:0 },
    technique: { perfect:1, great:0.8, ok:0.5, bad:0, missed:0 },
    ranks: [{min:1,rank:'P'},{min:0.93,rank:'S'},{min:0.85,rank:'A'},{min:0.75,rank:'B'},{min:0.60,rank:'C'},{min:0.40,rank:'D'},{min:0.20,rank:'E'},{min:0,rank:'F'}],
    skillDuration:3400, baseScrollPixelsPerSecond:600, leadInSeconds:4,
    calibration: { targetCount:8, pulseInterval:2000, tapIndex:3, trimMs:180 }
  };
  const GEOM = { ruler:62, wave:68, rulerH:31, laneH:52, lanes:6, lineBottom:50, noteWindowSeconds:4 };
  let chart = makeDemoChart(), media = {audioBlob:null,audioUrl:null,audioName:'',coverData:null,coverName:'',audioDuration:0};
  let selectedId = null, selectedIds = new Set(), rangePointer = null, tool = 'tap', snap = 1, pxPerBeat = 42, cursorBeat = 0, loopRange = {a:null,b:null,enabled:false};
  let undoStack = [], redoStack = [], clipboard = [], historyGuard = false, dirtyTimer = 0, timelineStatic=null, timelineStaticKey='';
  let waveform = null, audioLoadToken = 0, failedCoverSrc = null, playChartIsUser = false;
  // 曲はAudioBufferへデコードし、ゲーム／エディタの時計もAudioContext.currentTime基準にする（サンプル精度同期）
  let musicBuffer = null, musicBufferPromise = null, musicDecodeFailed = false, musicGain = null, musicSource = null;
  const scheduledSfxSources = new Set(), editorSfxTimers = new Set();
  let editPlaying = false, editStartedAt = 0, editStartOffset = 0, editRaf = 0, editCtxStartedAt = null;
  let playPointer = null, drawPointer = null, hoverBeat = 0;
  let game = null, gameRaf = 0, tutorial = null, calibration = null, calibrationRaf = 0, lastGameJudge = 0, gameStartToken = 0, editStartToken = 0;
  let dbPromise = null;
  // play.html はエディタDOMを隠して共用しているため、プレイ専用時はエディタ操作を一切受け付けない
  const isPlayOnly = () => !!tutorial || document.body?.classList.contains('play-only') || (globalThis.location?.pathname || '').endsWith('play.html');

  function makeDemoChart(){
    return {format:'hakoniwa-chart',version:1,metadata:{title:'硝子の人形劇',artist:'箱庭楽団',difficulty:'NORMAL',level:10,chartAuthor:''},initial:{bpm:120,numerator:4,denominator:4},tempos:[],meters:[],speeds:[],durationBeats:64,notes:[
      {id:uid(),beat:0,lane:0,type:'tap'},{id:uid(),beat:1,lane:2,type:'tap'},{id:uid(),beat:2,lane:4,type:'tap'},
      {id:uid(),beat:3,lane:1,type:'long',duration:1.5},{id:uid(),beat:4.5,lane:5,type:'tap'},
      {id:uid(),beat:6,lane:0,type:'wide',span:2},{id:uid(),beat:7,lane:0,type:'tap'},{id:uid(),beat:8,lane:4,type:'offbeat'},
      {id:uid(),beat:8.25,lane:4,type:'tap'},{id:uid(),beat:9,lane:1,type:'skill'},
      {id:uid(),beat:11,lane:3,type:'waltz'},{id:uid(),beat:12.5,lane:0,type:'tap'},
      {id:uid(),beat:13.5,lane:5,type:'long',duration:1},{id:uid(),beat:15,lane:2,type:'skill'},
      {id:uid(),beat:17,lane:1,type:'tap'},{id:uid(),beat:18,lane:4,type:'tap'},
      {id:uid(),beat:19,lane:3,type:'wide',span:3},{id:uid(),beat:21,lane:3,type:'offbeat'},
      {id:uid(),beat:22,lane:0,type:'tap'},{id:uid(),beat:23,lane:5,type:'waltz'},
      {id:uid(),beat:25,lane:2,type:'skill'},{id:uid(),beat:27,lane:1,type:'tap'},
      {id:uid(),beat:29,lane:4,type:'long',duration:2},{id:uid(),beat:32,lane:0,type:'skill'},
      {id:uid(),beat:35,lane:5,type:'tap'},{id:uid(),beat:37,lane:2,type:'skill'},{id:uid(),beat:40,lane:3,type:'tap'},{id:uid(),beat:42,lane:1,type:'skill'},{id:uid(),beat:44,lane:4,type:'tap'}
    ]};
  }

  function validateChart(data){
    if(!data || data.format!=='hakoniwa-chart' || !Array.isArray(data.notes) || !data.initial) throw new Error('箱庭譜面JSONとして読み込めません。');
    const next=clone(data);delete next.savedAt; next.version=finiteOr(next.version,1)||1;
    const difficulty=String(next.metadata?.difficulty||'').trim().toUpperCase();
    next.metadata={title:String(next.metadata?.title||'無題の譜面'),artist:String(next.metadata?.artist||''),difficulty:['EASY','NORMAL','HARD','EXPERT','MASTER','NIGHTMARE'].includes(difficulty)?difficulty:'NORMAL',level:clamp(Math.round(finiteOr(next.metadata?.level,1))||1,1,30),chartAuthor:String(next.metadata?.chartAuthor||'')};
    next.initial.bpm=clamp(finiteOr(next.initial.bpm,120)||120,20,400); next.initial.numerator=clamp(Math.round(finiteOr(next.initial.numerator,4))||4,1,32); next.initial.denominator=clamp(Math.round(finiteOr(next.initial.denominator,4))||4,1,32);
    next.tempos=Array.isArray(next.tempos)?next.tempos:[]; next.meters=Array.isArray(next.meters)?next.meters:[]; next.speeds=Array.isArray(next.speeds)?next.speeds:[];
    next.durationBeats=clamp(finiteOr(next.durationBeats,64)||64,16,100000);
    next.notes=next.notes.map(n=>{const type=['tap','long','wide','offbeat','waltz','skill','wide-waltz','wide-long'].includes(n.type)?n.type:'tap';const note={...n,id:n.id||uid(),type,beat:clamp(finiteOr(n.beat,0),0,100000),lane:finiteOr(n.lane,0)};if(isSpanType(type))note.span=n.span;if(isLongType(type))note.duration=clamp(finiteOr(n.duration,1)||1,.25,100000);return normalizeWideLane(note)});
    next.tempos=next.tempos.map(e=>({beat:clamp(finiteOr(e.beat,0),0,100000),bpm:clamp(finiteOr(e.bpm,120)||120,20,400),rampBeats:clamp(finiteOr(e.rampBeats,0),0,100000),toBpm:e.toBpm==null||!Number.isFinite(Number(e.toBpm))?null:clamp(Number(e.toBpm),20,400)})).sort((a,b)=>a.beat-b.beat);
    next.meters=next.meters.map(e=>({beat:clamp(finiteOr(e.beat,0),0,100000),numerator:clamp(Math.round(finiteOr(e.numerator,4))||4,1,32),denominator:clamp(Math.round(finiteOr(e.denominator,4))||4,1,32)})).sort((a,b)=>a.beat-b.beat);
    next.speeds=next.speeds.map(e=>({beat:clamp(finiteOr(e.beat,0),0,100000),multiplier:clamp(finiteOr(e.multiplier,1)||1,.1,8)})).sort((a,b)=>a.beat-b.beat);
    return next;
  }

  function beatToSeconds(beat){
    beat=Math.max(0,beat); if(!beat)return 0;
    const events=[{beat:0,bpm:chart.initial.bpm,rampBeats:0,toBpm:null},...chart.tempos].sort((a,b)=>a.beat-b.beat);
    const cuts=new Set([0,beat]);
    for(const e of events){if(e.beat>0&&e.beat<beat)cuts.add(e.beat);if(e.rampBeats>0&&e.beat+e.rampBeats<beat)cuts.add(e.beat+e.rampBeats)}
    const points=[...cuts].sort((a,b)=>a-b); let total=0;
    for(let i=0;i<points.length-1;i++){
      const a=points[i],b=points[i+1],mid=(a+b)/2; let ev=events[0]; for(const x of events){if(x.beat<=mid)ev=x;else break;}
      const ramp=ev.toBpm!=null&&ev.rampBeats>0&&mid<ev.beat+ev.rampBeats;
      const slope=ramp?(ev.toBpm-ev.bpm)/ev.rampBeats:0;
      const bpmA=clamp(ramp?ev.bpm+slope*(a-ev.beat):(ev.toBpm!=null&&ev.rampBeats>0&&a>=ev.beat+ev.rampBeats?ev.toBpm:ev.bpm),20,400);
      const bpmB=clamp(ramp?ev.bpm+slope*(b-ev.beat):bpmA,20,400);
      total+=Math.abs(slope)<1e-9?60*(b-a)/bpmA:60*Math.log(bpmB/bpmA)/slope;
    }
    return total;
  }
  let _stbCache={sec:-1,beat:0,key:''};function secondsToBeat(seconds){if(seconds<=0)return 0;const key=tempoKey();if(_stbCache.key===key&&Math.abs(_stbCache.sec-seconds)<1e-4)return _stbCache.beat;let hi=Math.max(4,seconds*8);while(beatToSeconds(hi)<seconds&&hi<100000)hi*=2;let lo=0;for(let i=0;i<24;i++){const m=(lo+hi)/2;if(beatToSeconds(m)<seconds)lo=m;else hi=m}const beat=(lo+hi)/2;_stbCache={sec:seconds,beat,key};return beat}
  function tempoAt(beat){let bpm=chart.initial.bpm;for(const e of [...chart.tempos].sort((a,b)=>a.beat-b.beat)){if(e.beat>beat)break;bpm=e.bpm;if(e.toBpm!=null&&e.rampBeats>0){const t=clamp((beat-e.beat)/e.rampBeats,0,1);bpm=e.bpm+(e.toBpm-e.bpm)*t;if(beat>=e.beat+e.rampBeats)bpm=e.toBpm}}return bpm}
  function speedAt(beat){let m=1;for(const e of [...chart.speeds].sort((a,b)=>a.beat-b.beat)){if(e.beat>beat)break;m=e.multiplier}return m}
  function scrollCoordinate(beat){if(beat<0)return beat*(60/tempoAt(0))*speedAt(0);if(beat===0)return 0;const cuts=new Set([0,beat]);for(const e of chart.speeds){if(e.beat>0&&e.beat<beat)cuts.add(e.beat)}for(const e of chart.tempos){if(e.beat>0&&e.beat<beat)cuts.add(e.beat);if(e.rampBeats>0&&e.beat+e.rampBeats<beat)cuts.add(e.beat+e.rampBeats)}const p=[...cuts].sort((a,b)=>a-b);let d=0;for(let i=0;i<p.length-1;i++)d+=(beatToSeconds(p[i+1])-beatToSeconds(p[i]))*speedAt((p[i]+p[i+1])/2);return d}
  function meterAt(beat){let n=chart.initial.numerator,d=chart.initial.denominator;for(const e of chart.meters){if(e.beat>beat)break;n=e.numerator;d=e.denominator}return {n,d}}
  function formatTime(sec){sec=Math.max(0,sec);const m=Math.floor(sec/60),s=Math.floor(sec%60),ms=Math.floor(sec%1*1000);return `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}.${String(ms).padStart(3,'0')}`}
  function beatLabel(beat){
    let bar=1,current=0;
    const events=[{beat:0,numerator:chart.initial.numerator,denominator:chart.initial.denominator},...chart.meters].sort((a,b)=>a.beat-b.beat);
    for(let i=0;i<events.length;i++){
      const e=events[i],barLen=e.numerator*4/e.denominator,end=events[i+1]?.beat??Infinity;
      if(beat<e.beat)break;
      const segmentEnd=Math.min(beat,end);
      const bars=Math.floor((segmentEnd-e.beat)/barLen);
      bar+=bars;current=e.beat+bars*barLen;
      if(beat<end)break;
      if(end===beat){current=end;break}
    }
    const beatInBar=Math.floor(beat-current)+1;
    return `${bar}小節 ${beatInBar}拍`;
  }
  function secondsToText(s){const m=Math.floor(s/60),sec=(s%60).toFixed(2).padStart(5,'0');return `${String(m).padStart(2,'0')}:${sec}`}
  function coverFileName(){if(media.coverName)return media.coverName;if(!media.coverData)return null;if(!String(media.coverData).startsWith('data:'))return String(media.coverData).split('/').pop()||null;const mime=/^data:image\/(\w+)/.exec(media.coverData)?.[1]||'jpeg';const ext=mime==='jpeg'?'jpg':mime;return `${(chart.metadata.title||'cover').replace(/[\\/:*?"<>|]/g,'_')}.${ext}`}
  let mediaRev='',lastSavedMediaBlob=undefined,lastSavedCoverData=undefined;
  function bumpMediaRev(){mediaRev=uid()+Date.now().toString(36)}
  function assetState(){return {audioName:media.audioName,audioDuration:media.audioDuration,audioFile:media.audioName||null,coverFile:coverFileName(),mediaRev}}
  function projectForAutosave(){return {...clone(chart),metadata:{...chart.metadata},media:assetState()}}
  function setDirty(){ $('save-state').textContent='保存中…';$('save-state').classList.add('unsaved');clearTimeout(dirtyTimer);dirtyTimer=setTimeout(saveProject,450)}
  function openDb(){if(dbPromise)return dbPromise;dbPromise=new Promise(resolve=>{if(!('indexedDB'in window)){resolve(null);return}const req=indexedDB.open('hakoniwa-studio',1);req.onupgradeneeded=()=>req.result.createObjectStore('assets');req.onsuccess=()=>resolve(req.result);req.onerror=()=>resolve(null)});return dbPromise}
  async function idbPut(key,value){const db=await openDb();if(!db)return;return new Promise(resolve=>{try{const tx=db.transaction('assets','readwrite');tx.objectStore('assets').put(value,key);tx.oncomplete=()=>resolve();tx.onerror=()=>resolve()}catch{resolve()}})}
  async function idbGet(key){const db=await openDb();if(!db)return null;return new Promise(resolve=>{try{const req=db.transaction('assets').objectStore('assets').get(key);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>resolve(null)}catch{resolve(null)}})}
  async function saveProject(){if(document.body.classList.contains('play-only')||globalThis.location?.pathname.endsWith('play.html'))return;try{const draft={...projectForAutosave(),savedAt:Date.now()};localStorage.setItem('hakoniwa-chart-draft',JSON.stringify(draft));await idbPut('draft',draft);
    // 音声Blob・ジャケット本体は変わった時だけIndexedDBへ書き直す（名前・長さだけの変化はdraft側で持つ）
    if(media.audioBlob!==lastSavedMediaBlob||media.coverData!==lastSavedCoverData){lastSavedMediaBlob=media.audioBlob;lastSavedCoverData=media.coverData;await idbPut('media',{audioBlob:media.audioBlob,coverData:media.coverData,coverName:coverFileName()||'',audioName:media.audioName,audioDuration:media.audioDuration,mediaRev})}
    $('save-state').textContent='自動保存済み';$('save-state').classList.remove('unsaved')}catch{$('save-state').textContent='保存容量を確認';$('save-state').classList.add('unsaved')}}
  async function restoreProject(){if(globalThis.location?.pathname.endsWith('play.html'))return false;try{const raw=localStorage.getItem('hakoniwa-chart-draft');const localData=raw?JSON.parse(raw):null;const idbData=await idbGet('draft');const data=(idbData&&(idbData.savedAt||0)>=(localData?.savedAt||0))?idbData:localData;if(data){chart=validateChart(data);const a=await idbGet('media');
    // pagehide等でdraftだけ新しくなった場合、古いmedia（別曲のBlob）を掴まないよう世代が合う時だけ本体を使う
    const mediaMatches=!!a&&(!data.media?.mediaRev||!a.mediaRev||data.media.mediaRev===a.mediaRev);
    mediaRev=data.media?.mediaRev||a?.mediaRev||'';
    media.audioBlob=mediaMatches?(a.audioBlob||null):null;
    media.coverData=(mediaMatches?a.coverData:null)||data.media?.coverData||null;
    media.audioName=data.media?.audioName||data.media?.audioFile||(mediaMatches?a.audioName:'')||'';
    media.coverName=data.media?.coverFile||(mediaMatches?a.coverName:'')||'';
    media.audioDuration=data.media?.audioDuration||(mediaMatches?a.audioDuration:0)||0;
    if(mediaMatches){lastSavedMediaBlob=media.audioBlob;lastSavedCoverData=media.coverData}else{lastSavedMediaBlob=undefined;lastSavedCoverData=undefined}
    if(media.coverData&&!media.coverName)media.coverName=coverFileName()||'';if(media.audioBlob)attachAudio(media.audioBlob,media.audioName,false);updateMetadataUI();renderAll();return true}}catch{}return false}
  function pushHistory(){if(historyGuard)return;undoStack.push(JSON.stringify(chart));if(undoStack.length>120)undoStack.shift();redoStack.length=0;updateUndoButtons()}
  function restoreHistory(raw){historyGuard=true;chart=validateChart(JSON.parse(raw));historyGuard=false;selectedId=null;renderAll();setDirty()}
  function undo(){if(!undoStack.length)return;redoStack.push(JSON.stringify(chart));const prev=undoStack.pop();restoreHistory(prev);updateUndoButtons()}
  function redo(){if(!redoStack.length)return;undoStack.push(JSON.stringify(chart));const next=redoStack.pop();restoreHistory(next);updateUndoButtons()}
  function updateUndoButtons(){$('undo-btn').disabled=!undoStack.length;$('redo-btn').disabled=!redoStack.length}
  function commit(mutator){pushHistory();mutator();chart.notes.sort((a,b)=>a.beat-b.beat);renderAll();setDirty()}
  function noteLaneRange(n){const lane=n.lane||0;return [lane,lane+spanOf(n)-1]}
  function laneName(l){return `${l+1}レーン`}
  function typeName(t){return ({tap:'タップ',long:'ロング',wide:'ワイド',offbeat:'オフビート',waltz:'ワルツ',skill:'スキル','wide-waltz':'ワイドワルツ','wide-long':'ワイドロング'})[t]||t}
  function getNote(id){return chart.notes.find(n=>n.id===id)}
  function snapBeat(b){return Math.max(0,Math.round(b/snap)*snap)}
  function meterBeats(m){return m.n*4/m.d}

  function updateMetadataUI(){
    $('meta-title').value=chart.metadata.title||'';$('meta-artist').value=chart.metadata.artist||'';if($('meta-difficulty'))$('meta-difficulty').value=chart.metadata.difficulty||'NORMAL';if($('meta-level'))$('meta-level').value=String(chart.metadata.level||1);if($('meta-chart-author'))$('meta-chart-author').value=chart.metadata.chartAuthor||'';$('top-title').textContent=chart.metadata.title||'無題の譜面';
    $('initial-bpm').value=chart.initial.bpm;$('initial-meter').value=`${chart.initial.numerator}/${chart.initial.denominator}`;
    $('audio-name').textContent=media.audioName||'音声を読み込む';$('audio-info').textContent=media.audioDuration?`${formatTime(media.audioDuration)} · ${media.audioName}`:'WAV / MP3 / OGG / M4A';
    const cover=$('cover-preview'),coverOk=!!media.coverData&&media.coverData!==failedCoverSrc;
    cover.onerror=()=>{failedCoverSrc=media.coverData;cover.removeAttribute('src');$('cover-pick').classList.remove('has-image');const b=$('game-backdrop');if(b)b.style.backgroundImage='radial-gradient(ellipse at 50% 25%,#443349,#111016 70%)';const cc=$('countin-cover');if(cc)cc.style.visibility='hidden'};
    if(coverOk){if(cover.getAttribute?.('src')!==media.coverData)cover.src=media.coverData;$('cover-pick').classList.add('has-image')}else{$('cover-pick').classList.remove('has-image');cover.removeAttribute('src')}const coverLabel=$('cover-pick').querySelector('.cover-placeholder small');if(coverLabel)coverLabel.textContent=media.coverName?`ジャケット設定済み: ${media.coverName}`:'ジャケットを追加';$('cover-pick').title=media.coverName||''
    const backdrop=$('game-backdrop');if(coverOk)backdrop.style.backgroundImage=`url("${media.coverData}")`;else backdrop.style.backgroundImage='radial-gradient(ellipse at 50% 25%,#443349,#111016 70%)';
    $('global-speed-value').textContent=`${Number($('global-speed').value)>0?'+':''}${$('global-speed').value} · ${globalSpeedFactor().toFixed(2)}×`;
    $('offset-value').textContent=$('audio-offset').value;
    updateEventsUI();updateValidation();renderInspector();
  }
  function updateEventsUI(){
    const list=$('event-list');list.replaceChildren();
    const all=[...chart.tempos.map((e,i)=>({kind:'tempo',i,beat:e.beat,label:e.toBpm!=null?`BPM ${e.bpm}→${e.toBpm}`:`BPM ${e.bpm}`})),...chart.meters.map((e,i)=>({kind:'meter',i,beat:e.beat,label:`拍子 ${e.numerator}/${e.denominator}`})),...chart.speeds.map((e,i)=>({kind:'speed',i,beat:e.beat,label:`速度 ${e.multiplier.toFixed(2)}×`}))].sort((a,b)=>a.beat-b.beat);
    for(const e of all){const row=document.createElement('div');row.className='event-item';row.innerHTML=`<span>${e.beat.toFixed(2)}拍</span><strong>${e.label}</strong><button type="button" class="event-edit">編集</button><button type="button" aria-label="イベント削除">×</button>`;const btns=row.querySelectorAll('button');btns[0]?.addEventListener('click',()=>openEventModal(e.kind,e.i));btns[1]?.addEventListener('click',()=>commit(()=>chart[e.kind==='tempo'?'tempos':e.kind==='meter'?'meters':'speeds'].splice(e.i,1)));list.append(row)}
    if(!all.length){const empty=document.createElement('div');empty.className='audio-info';empty.textContent='変更マーカーはまだありません';list.append(empty)}
  }
  function updateValidation(){
    const skills=chart.notes.filter(n=>n.type==='skill').length;$('skill-count').textContent=`${skills} / 6`;$('skill-warning').textContent=skills===6?'スキル順に1人目から6人目へ対応します。':`現在 ${skills} 個です。${skills>6?'6個を超えています。':`あと${6-skills}個で本編形式になります。`}`;$('skill-warning').classList.toggle('warning',skills!==6);
    const errors=[];const skillCount=chart.notes.filter(n=>n.type==='skill').length;if(skillCount!==6)errors.push(`スキルノーツ ${skillCount} / 6 個`);
    const longs=chart.notes.filter(n=>(n.type==='long'||n.type==='wide-long')&&n.duration<.25);if(longs.length)errors.push('ロングノーツの長さが短すぎます');
    const box=$('validation-list');box.replaceChildren();const items=errors.length?errors:['配置ルールと譜面データは正常です'];for(const t of items){const row=document.createElement('div');row.className=`validation-item${errors.length?' warn':''}`;row.innerHTML=`<span class="state">${errors.length?'△':'✓'}</span><span>${t}</span>`;box.append(row)}
  }
  function maxBeat(){let m=Math.max(32,chart.durationBeats||0);for(const n of chart.notes)m=Math.max(m,n.beat+(n.type==='long'?n.duration:0)+8);for(const e of chart.tempos) m=Math.max(m,e.beat+(e.rampBeats||0)+4);if(media.audioDuration)m=Math.max(m,secondsToBeat(media.audioDuration));return Math.ceil(m/4)*4}
  function drawTimeline(){
    const canvas=$('timeline'),wrap=$('timeline-wrap');if(!canvas||!wrap)return;const width=Math.max(wrap.clientWidth,GEOM.ruler+maxBeat()*pxPerBeat),height=GEOM.wave+GEOM.rulerH+GEOM.laneH*GEOM.lanes,dpr=Math.min(devicePixelRatio||1,2);
    canvas.style.width=`${width}px`;canvas.style.height=`${height}px`;if(canvas.width!==Math.round(width*dpr)||canvas.height!==Math.round(height*dpr)){canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr)}
    const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);
    const staticKey=[width,height,pxPerBeat,snap,selectedId,selectedIds.size,chart.notes.length,tempoKey(),JSON.stringify(chart.meters),JSON.stringify(chart.speeds),waveform?waveform.length:0,$('audio-offset').value].join('|');
    if(editPlaying&&timelineStatic&&timelineStaticKey===staticKey&&!rangePointer&&!drawPointer&&!playPointer){ctx.clearRect(0,0,width,height);ctx.drawImage(timelineStatic,0,0,width,height);const cx=GEOM.ruler+cursorBeat*pxPerBeat;ctx.strokeStyle='#f3c978';ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(cx,0);ctx.lineTo(cx,height);ctx.stroke();ctx.fillStyle='#f3c978';ctx.beginPath();ctx.moveTo(cx-5,GEOM.wave);ctx.lineTo(cx+5,GEOM.wave);ctx.lineTo(cx,GEOM.wave+7);ctx.fill();return}
    ctx.clearRect(0,0,width,height);ctx.fillStyle='#201e24';ctx.fillRect(0,0,width,height);
    ctx.fillStyle='#28242d';ctx.fillRect(0,0,width,GEOM.wave);ctx.fillStyle='#25222a';ctx.fillRect(0,GEOM.wave,width,GEOM.rulerH);ctx.fillStyle='#4c4551';ctx.fillRect(GEOM.ruler-1,0,1,height);
    ctx.font='9px "DM Mono",monospace';ctx.fillStyle='#807885';ctx.fillText('WAVEFORM',9,16);ctx.fillStyle='#6f6874';ctx.fillText('BARS',12,GEOM.wave+19);
    if(waveform&&waveform.length){ctx.save();ctx.strokeStyle='#a794b84c';ctx.lineWidth=1;const mid=GEOM.wave/2,wOff=Number($('audio-offset').value),wKey=tempoKey();ctx.beginPath();for(const p of waveform){if(p._beat==null||p._off!==wOff||p._tempoKey!==wKey){p._off=wOff;p._tempoKey=wKey;p._beat=secondsToBeat(Math.max(0,p.time+p._off/1000))}const x=GEOM.ruler+p._beat*pxPerBeat;if(x<GEOM.ruler||x>width)continue;const amp=p.amp*GEOM.wave*.37;ctx.moveTo(x,mid-amp);ctx.lineTo(x,mid+amp)}ctx.stroke();ctx.restore()}
    for(const e of chart.tempos){const x=GEOM.ruler+e.beat*pxPerBeat;if(x>width)continue;ctx.strokeStyle='#d7b98555';ctx.beginPath();ctx.moveTo(x,2);ctx.lineTo(x,GEOM.wave-2);ctx.stroke();ctx.fillStyle='#d7b985';ctx.fillText(e.toBpm!=null?`${e.bpm}→${e.toBpm}`:`${e.bpm} BPM`,x+4,13)}
    const max=maxBeat();let barNo=1,beat=0,guard=0;
    while(beat<max&&guard++<4000){const m=meterAt(beat),barLen=meterBeats(m);const x=GEOM.ruler+beat*pxPerBeat;ctx.strokeStyle='#625b67';ctx.beginPath();ctx.moveTo(x,GEOM.wave);ctx.lineTo(x,height);ctx.stroke();ctx.fillStyle='#bab1bd';ctx.fillText(String(barNo).padStart(2,'0'),x+4,GEOM.wave+19);
      const nextMeter=chart.meters.find(e=>e.beat>beat+1e-4&&e.beat<beat+barLen-1e-4);const next=nextMeter?nextMeter.beat:beat+barLen;
      for(let b=beat+1;b<next-1e-5;b++){const bx=GEOM.ruler+b*pxPerBeat;ctx.strokeStyle='#45404a';ctx.beginPath();ctx.moveTo(bx,GEOM.wave+GEOM.rulerH);ctx.lineTo(bx,height);ctx.stroke()}
      beat=next;barNo++;
    }
    for(let lane=0;lane<6;lane++){const y=GEOM.wave+GEOM.rulerH+lane*GEOM.laneH;ctx.fillStyle=lane%2?'#242129':'#211f26';ctx.fillRect(GEOM.ruler,y,width-GEOM.ruler,GEOM.laneH);ctx.strokeStyle='#3d3742';ctx.beginPath();ctx.moveTo(0,y+GEOM.laneH);ctx.lineTo(width,y+GEOM.laneH);ctx.stroke();ctx.fillStyle='#918995';ctx.font='10px "DM Mono",monospace';ctx.fillText(String(lane+1).padStart(2,'0'),18,y+GEOM.laneH/2+3)}
    ctx.save();ctx.lineWidth=1;const gridStep=Math.max(snap,.125);for(let gb=0;gb<=maxBeat()+1e-6;gb+=gridStep){const gx=GEOM.ruler+gb*pxPerBeat;const isBeat=Math.abs(gb-Math.round(gb))<1e-6;ctx.strokeStyle=isBeat?'#ffffff30':'#ffffff1c';ctx.beginPath();ctx.moveTo(gx,GEOM.wave+GEOM.rulerH);ctx.lineTo(gx,height);ctx.stroke()}ctx.restore();for(const e of chart.speeds){const x=GEOM.ruler+e.beat*pxPerBeat;ctx.strokeStyle='#70b9e155';ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(x,GEOM.wave);ctx.lineTo(x,height);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#86c8eb';ctx.fillText(`×${e.multiplier}`,x+4,GEOM.wave-8)}
    chart.notes.forEach(n=>drawEditorNote(ctx,n));
    if(!rangePointer&&!drawPointer&&!playPointer){if(!timelineStatic)timelineStatic=document.createElement('canvas');timelineStatic.width=canvas.width;timelineStatic.height=canvas.height;timelineStatic.getContext('2d').drawImage(canvas,0,0);timelineStaticKey=staticKey}
    if(rangePointer){const x1=GEOM.ruler+Math.min(rangePointer.startBeat,rangePointer.currentBeat)*pxPerBeat,x2=GEOM.ruler+Math.max(rangePointer.startBeat,rangePointer.currentBeat)*pxPerBeat,y1=GEOM.wave+GEOM.rulerH+Math.min(rangePointer.startLane,rangePointer.currentLane)*GEOM.laneH,y2=GEOM.wave+GEOM.rulerH+(Math.max(rangePointer.startLane,rangePointer.currentLane)+1)*GEOM.laneH;ctx.fillStyle='#f3c97822';ctx.strokeStyle='#f3c978';ctx.fillRect(x1,y1,x2-x1,y2-y1);ctx.strokeRect(x1,y1,x2-x1,y2-y1)}const cx=GEOM.ruler+cursorBeat*pxPerBeat;ctx.strokeStyle='#f3c978';ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(cx,0);ctx.lineTo(cx,height);ctx.stroke();ctx.fillStyle='#f3c978';ctx.beginPath();ctx.moveTo(cx-5,GEOM.wave);ctx.lineTo(cx+5,GEOM.wave);ctx.lineTo(cx,GEOM.wave+7);ctx.fill();
    if(drawPointer?.mode==='draw'){const b=drawPointer.currentBeat;const y=GEOM.wave+GEOM.rulerH+((drawPointer.type==='wide'||drawPointer.type==='wide-long')?Math.min(drawPointer.startLane,drawPointer.currentLane):drawPointer.lane)*GEOM.laneH;ctx.globalAlpha=.4;ctx.fillStyle=COLORS[drawPointer.type];const w=isLongType(drawPointer.type)?Math.max(12,Math.abs(b-drawPointer.startBeat)*pxPerBeat):14;ctx.fillRect(GEOM.ruler+Math.min(b,drawPointer.startBeat)*pxPerBeat,y+10,w,((drawPointer.type==='wide'||drawPointer.type==='wide-long')?(Math.abs(drawPointer.currentLane-drawPointer.startLane)+1)*GEOM.laneH:drawPointer.type==='wide-waltz'?2*GEOM.laneH:GEOM.laneH)-20);ctx.globalAlpha=1}
  }
  function drawEditorNote(ctx,n){
    const x=GEOM.ruler+n.beat*pxPerBeat,baseY=GEOM.wave+GEOM.rulerH+(n.lane||0)*GEOM.laneH+GEOM.laneH/2,color=COLORS[n.type],selected=n.id===selectedId||selectedIds.has(n.id);
    const ghostOffsets=n.type==='waltz'?[1/3,2/3]:n.type==='wide-waltz'?[2/3,4/3]:n.type==='offbeat'?[.5]:[];
    if(ghostOffsets.length){ctx.save();ctx.globalAlpha=.3;ctx.fillStyle=color;ctx.strokeStyle=color;ctx.setLineDash([3,3]);const span=n.type==='wide-waltz'?2:1,gy=GEOM.wave+GEOM.rulerH+(n.lane||0)*GEOM.laneH+5,gh=GEOM.laneH*span-10;for(const off of ghostOffsets){const gx=GEOM.ruler+(n.beat+off)*pxPerBeat;ctx.fillRect(gx-7,gy,14,gh);ctx.strokeRect(gx-7,gy,14,gh)}ctx.restore()}
    ctx.save();ctx.shadowColor=color;ctx.shadowBlur=selected?12:5;ctx.fillStyle=color+'cc';ctx.strokeStyle=selected?'#fff3d5':color;ctx.lineWidth=selected?2:1;
    if(n.type==='wide'||n.type==='wide-waltz'){const span=n.type==='wide-waltz'?2:(n.span||6),y=GEOM.wave+GEOM.rulerH+(n.lane||0)*GEOM.laneH+5,h=GEOM.laneH*span-10;ctx.fillRect(x-7,y,14,h);ctx.strokeRect(x-7,y,14,h);ctx.shadowBlur=0;ctx.fillStyle='#1c2517';ctx.font='8px sans-serif';ctx.save();ctx.translate(x+2,y+h/2);ctx.rotate(-Math.PI/2);ctx.textAlign='center';ctx.fillText(n.type==='wide-waltz'?'W-WALTZ':'WIDE',0,0);ctx.restore();if(n.type==='wide-waltz'){ctx.strokeStyle='#071321bd';ctx.beginPath();ctx.moveTo(x-7+14/3,y+2);ctx.lineTo(x-7+14/3,y+h-2);ctx.moveTo(x-7+28/3,y+2);ctx.lineTo(x-7+28/3,y+h-2);ctx.stroke()}}
    else if(isLongType(n.type)){const w=Math.max(14,n.duration*pxPerBeat),span=n.type==='wide-long'?(n.span||2):1,y=GEOM.wave+GEOM.rulerH+n.lane*GEOM.laneH+6,h=span*GEOM.laneH-12;ctx.fillRect(x,y,w,h);ctx.strokeRect(x,y,w,h);ctx.fillRect(x-7,y,14,h);ctx.strokeRect(x-7,y,14,h);ctx.fillRect(x+w-7,y,14,h);ctx.strokeRect(x+w-7,y,14,h);ctx.shadowBlur=0;ctx.strokeStyle='#fff9';ctx.beginPath();ctx.moveTo(x+w,y-3);ctx.lineTo(x+w,y+h+3);ctx.stroke();ctx.fillStyle='#261e22';ctx.font='8px sans-serif';ctx.fillText(`${n.duration.toFixed(2)}拍`,x+4,baseY+3)}
    else {const w=n.type==='waltz'?16:15,y=baseY-9;ctx.fillRect(x-w/2,y,w,18);ctx.strokeRect(x-w/2,y,w,18);if(n.type==='waltz'){ctx.shadowBlur=0;ctx.strokeStyle='#071321bd';ctx.beginPath();ctx.moveTo(x-w/6,y+2);ctx.lineTo(x-w/6,y+16);ctx.moveTo(x+w/6,y+2);ctx.lineTo(x+w/6,y+16);ctx.stroke()}else if(n.type==='skill'){ctx.shadowBlur=0;ctx.fillStyle='#3e3514';ctx.font='bold 11px sans-serif';ctx.textAlign='center';ctx.fillText('✦',x,baseY+4)}else if(n.type==='offbeat'){ctx.shadowBlur=0;ctx.fillStyle='#20182d';ctx.font='bold 10px sans-serif';ctx.textAlign='center';ctx.fillText('◉',x,baseY+4)}}
    ctx.restore();
  }
  function renderInspector(){
    const box=$('inspector-content'),n=getNote(selectedId);if(!n){box.innerHTML='<div class="empty-selection"><span>✧</span><p>ノーツを選ぶと<br>詳細を編集できます</p></div>';return}
    box.innerHTML=`<div class="selected-type"><i style="background:${COLORS[n.type]}"></i><strong>${typeName(n.type)}</strong><button id="inspector-delete" class="small-button danger-quiet">削除</button></div><label class="field">位置（拍）<input id="note-beat" type="number" min="0" step="0.001" value="${n.beat.toFixed(3)}"></label><label class="field">レーン<select id="note-lane" >${[0,1,2,3,4,5].map(i=>`<option value="${i}" ${n.lane===i?'selected':''}>${i+1} レーン · ${KEYS[i].toUpperCase()}</option>`).join('')}</select></label>${(n.type==='wide'||n.type==='wide-long')?`<label class="field">幅（レーン数）<input id="note-span" type="number" min="1" max="${6-n.lane}" step="1" value="${n.span||2}"></label>`:''}${isLongType(n.type)?`<label class="field">長さ（拍）<input id="note-duration" type="number" min="0.25" step="0.25" value="${n.duration}"></label><div class="inspector-note">終端 ${ (n.beat+n.duration).toFixed(3)} 拍</div>`:''}${n.type==='offbeat'?'<div class="inspector-note">入力判定は通過から固定で半拍後です。</div>':''}${n.type==='waltz'?'<div class="inspector-note">3回入力 · 1拍の中でタタタッと三拍子のリズム</div>':''}${n.type==='wide-waltz'?'<div class="inspector-note">横2レーン · タッタッタッと、ワルツの半分の速さで3回入力</div>':''}${n.type==='skill'?`<div class="inspector-note">スキル ${chart.notes.filter(x=>x.type==='skill').sort((a,b)=>a.beat-b.beat).findIndex(x=>x.id===n.id)+1} 人目</div>`:''}<div class="inspector-note">${beatLabel(n.beat)} · ${beatToSeconds(n.beat).toFixed(3)} 秒</div>`;
    $('note-beat').addEventListener('change',e=>{const v=Number(e.target.value);if(e.target.value.trim()===''||!Number.isFinite(v)){renderInspector();return}updateNote(n.id,{beat:clamp(v,0,100000)})});$('note-lane').addEventListener('change',e=>updateNote(n.id,{lane:Number(e.target.value)}));if($('note-duration'))$('note-duration').addEventListener('change',e=>{const v=Number(e.target.value);if(e.target.value.trim()===''||!Number.isFinite(v)){renderInspector();return}updateNote(n.id,{duration:clamp(v,.25,100000)})});if($('note-span'))$('note-span').addEventListener('change',e=>{const v=Number(e.target.value);if(e.target.value.trim()===''||!Number.isFinite(v)){renderInspector();return}updateNote(n.id,{span:clamp(Math.round(v),1,6)})});$('inspector-delete').addEventListener('click',()=>deleteSelected());
  }
  function updateNote(id,patch){const old=getNote(id);if(!old)return;commit(()=>{const n=getNote(id);Object.assign(n,patch);if(Number.isFinite(n.beat))n.beat=clamp(n.beat,0,100000);if(isLongType(n.type))n.duration=clamp(finiteOr(n.duration,1)||1,.25,100000);normalizeWideLane(n)})}
  function renderAll(){updateMetadataUI();if($('duration-beats')&&document.activeElement!==$('duration-beats'))$('duration-beats').value=chart.durationBeats;drawTimeline();renderInspector();updateUndoButtons();updateTransportReadout()}
  function canvasPoint(e){const r=$('timeline').getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top}}
  function pointBeat(p){return Math.max(0,(p.x-GEOM.ruler)/pxPerBeat)}
  function pointLane(p){return clamp(Math.floor((p.y-GEOM.wave-GEOM.rulerH)/GEOM.laneH),0,5)}
  function hitEditorNote(p){const b=pointBeat(p),lane=pointLane(p);let best=null,dist=Infinity;for(const n of chart.notes){const end=n.beat+(isLongType(n.type)?n.duration:0);const db=b<n.beat?n.beat-b:b>end?b-end:0;const [ra,rb]=noteLaneRange(n);const laneOk=lane>=ra&&lane<=rb;if(laneOk&&db<dist&&db<Math.max(.16,10/pxPerBeat)){best=n;dist=db}}return best}
  function timelinePointerDown(e){if(e.button!==0)return;const p=canvasPoint(e),beat=pointBeat(p);if(e.shiftKey&&p.y>=GEOM.wave+GEOM.rulerH){rangePointer={startBeat:snapBeat(beat),startLane:pointLane(p),currentBeat:snapBeat(beat),currentLane:pointLane(p)};$('timeline').setPointerCapture(e.pointerId);return}if(p.y<GEOM.wave+GEOM.rulerH){cursorBeat=snapBeat(beat);drawTimeline();updateTransportReadout();return}
    const found=hitEditorNote(p);if(found){if(!selectedIds.has(found.id))selectedIds.clear();selectedId=found.id;const end=found.beat+(isLongType(found.type)?found.duration:0);const nearEnd=isLongType(found.type)&&Math.abs(beat-end)<Math.max(.18,12/pxPerBeat);playPointer={mode:'move',id:found.id,originBeat:found.beat,originLane:found.lane,atBeat:snapBeat(beat),resize:nearEnd,originDuration:found.duration||0,startX:e.clientX,startY:e.clientY,moved:false,snapshot:JSON.stringify(chart),group:(selectedIds.size?[...selectedIds]:[found.id]).map(id=>{const gn=getNote(id);return{id,beat:gn.beat,lane:gn.lane}})};renderInspector();drawTimeline();$('timeline').setPointerCapture(e.pointerId);return}
    if(tool==='select'){rangePointer={startBeat:snapBeat(beat),startLane:pointLane(p),currentBeat:snapBeat(beat),currentLane:pointLane(p)};$('timeline').setPointerCapture(e.pointerId);return}selectedId=null;selectedIds.clear();const lane=pointLane(p);drawPointer={mode:'draw',type:tool,lane,startLane:lane,currentLane:lane,startBeat:snapBeat(beat),currentBeat:snapBeat(beat)};drawTimeline();$('timeline').setPointerCapture(e.pointerId);
  }
  function timelinePointerMove(e){const p=canvasPoint(e),beat=pointBeat(p);if(rangePointer){rangePointer.currentBeat=snapBeat(beat);rangePointer.currentLane=pointLane(p);drawTimeline();return}if(playPointer){const px=Math.abs(e.clientX-playPointer.startX),py=Math.abs(e.clientY-playPointer.startY);if(px+py>3)playPointer.moved=true;if(playPointer.moved){const b=snapBeat(beat);if(playPointer.resize){const n=getNote(playPointer.id);if(n){n.duration=Math.max(.25,snapBeat(b-playPointer.originBeat))}}else{const dBeat=b-playPointer.atBeat,dLane=pointLane(p)-playPointer.originLane;for(const g of playPointer.group||[]){const gn=getNote(g.id);if(gn){gn.beat=Math.max(0,g.beat+dBeat);gn.lane=clamp(g.lane+dLane,0,6-spanOf(gn))}}}}drawTimeline();return}
    if(drawPointer){drawPointer.currentBeat=snapBeat(beat);drawPointer.currentLane=pointLane(p);drawPointer.lane=pointLane(p);drawTimeline();return}hoverBeat=beat;}
  function timelinePointerUp(e){if(rangePointer){const a=Math.min(rangePointer.startBeat,rangePointer.currentBeat),b=Math.max(rangePointer.startBeat,rangePointer.currentBeat),la=Math.min(rangePointer.startLane,rangePointer.currentLane),lb=Math.max(rangePointer.startLane,rangePointer.currentLane);selectedIds=new Set(chart.notes.filter(n=>n.beat>=a&&n.beat<=b&&(()=>{const [ra,rb]=noteLaneRange(n);return ra<=lb&&la<=rb})()).map(n=>n.id));selectedId=[...selectedIds][0]||null;rangePointer=null;renderInspector();drawTimeline();showToast(`${selectedIds.size}個のノーツを選択しました。`);return}if(playPointer){const p=canvasPoint(e),state=playPointer;playPointer=null;if(state.moved){undoStack.push(state.snapshot);if(undoStack.length>120)undoStack.shift();redoStack.length=0;chart.notes.sort((a,b)=>a.beat-b.beat);setDirty();renderAll()}else{selectedId=state.id;renderInspector()}return}
    if(drawPointer){const d=drawPointer;drawPointer=null;const endBeat=snapBeat(pointBeat(canvasPoint(e)));let n={id:uid(),beat:d.startBeat,lane:d.lane,type:d.type};if(isLongType(d.type))n.duration=Math.max(.25,snapBeat(Math.max(.25,endBeat-d.startBeat)));if(d.type==='wide'||d.type==='wide-long'){n.lane=Math.min(d.startLane,d.currentLane);n.span=Math.abs(d.currentLane-d.startLane)+1}if(d.type==='wide-waltz'){n.lane=clamp(d.startLane,0,4);n.span=2}if(chart.notes.some(x=>x.type===n.type&&x.lane===n.lane&&Math.abs(x.beat-n.beat)<1e-5)){showToast('同じレーン・同じ拍に同じノーツがあります。');drawTimeline();return}if(n.type==='skill'&&chart.notes.filter(x=>x.type==='skill').length>=6){showToast('スキルノーツは6個までです。');drawTimeline();return}commit(()=>chart.notes.push(n));selectedId=n.id;renderInspector();return}}
  function timelineContextMenu(e){e.preventDefault();const found=hitEditorNote(canvasPoint(e));if(found){selectedId=found.id;deleteSelected()}}
  function deleteSelected(){const ids=selectedIds.size?selectedIds:new Set(selectedId?[selectedId]:[]);if(!ids.size)return;commit(()=>chart.notes=chart.notes.filter(n=>!ids.has(n.id)));selectedId=null;selectedIds.clear();renderInspector()}
  function showToast(message){let toast=$('toast');if(!toast){toast=document.createElement('div');toast.id='toast';toast.className='toast';document.body.append(toast)}toast.textContent=message;toast.classList.add('visible');clearTimeout(toast._timer);toast._timer=setTimeout(()=>toast.classList.remove('visible'),2300)}

  async function attachAudio(blob,name,save=true){
    if(editPlaying)editorPause();
    stopMusicSource();
    if(media.audioUrl)URL.revokeObjectURL(media.audioUrl);
    media.audioBlob=blob;media.audioUrl=blob?URL.createObjectURL(blob):null;media.audioName=name||'music.wav';media.audioDuration=0;if(save)bumpMediaRev();
    waveform=null;musicBuffer=null;musicBufferPromise=null;musicDecodeFailed=false;
    const audio=$('music-audio');audio.pause();audio.removeAttribute('src');
    if(media.audioUrl){
      audio.onloadedmetadata=()=>{if(!musicBuffer)media.audioDuration=audio.duration||0;chart.durationBeats=Math.max(chart.durationBeats,secondsToBeat(media.audioDuration));updateMetadataUI();drawTimeline();if(save)setDirty()};
      audio.src=media.audioUrl;audio.load();
      // 効果音と同じAudioContextでデコードして保持する。波形もこのバッファから作る
      const token=++audioLoadToken,ctx=ensureSfxContext();
      if(ctx){
        musicBufferPromise=(async()=>{
          try{
            const buffer=await ctx.decodeAudioData(await blob.arrayBuffer());
            if(token!==audioLoadToken)return null;
            musicBuffer=buffer;media.audioDuration=buffer.duration;
            chart.durationBeats=Math.max(chart.durationBeats,secondsToBeat(buffer.duration));
            const ch=buffer.getChannelData(0),buckets=1000,step=Math.max(1,Math.floor(ch.length/buckets)),arr=[];
            for(let i=0;i<ch.length;i+=step){let peak=0;for(let j=i;j<Math.min(ch.length,i+step);j++)peak=Math.max(peak,Math.abs(ch[j]));arr.push({time:i/buffer.sampleRate,amp:peak})}
            waveform=arr;drawTimeline();updateMetadataUI();
            if(game?.phase==='playing'&&!tutorial){game.musicStarted=false;scheduleGameMusic()}
            else if(editPlaying)scheduleEditorMusic();
            return buffer;
          }catch{
            if(token!==audioLoadToken)return null;
            musicDecodeFailed=true;waveform=null;drawTimeline();
            return null;
          }
        })();
        await musicBufferPromise;
      }else{musicDecodeFailed=true}
    }
    updateMetadataUI();if(save)saveProject();
  }
  function readFileData(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file)})}
  function parseMeter(value){const m=String(value).trim().match(/^(\d{1,2})\s*\/\s*(\d{1,2})$/);if(!m)return null;return {numerator:clamp(Number(m[1]),1,32),denominator:clamp(Number(m[2]),1,32)}}
  function openEventModal(kind,editIndex=null){
    const body=$('event-modal-body');body.replaceChildren();
    const list=chart[kind==='tempo'?'tempos':kind==='meter'?'meters':'speeds'];
    const existing=editIndex!=null?list[editIndex]:null;
    const beat=existing?existing.beat:snapBeat(cursorBeat);
    let title='';
    const addField=(label,id,value,type='number')=>{const l=document.createElement('label');l.className='field';l.textContent=label;const input=document.createElement('input');input.id=id;input.type=type;input.value=value;if(type==='number')input.step='any';l.append(input);body.append(l);return input};
    const addHint=text=>{const hint=document.createElement('div');hint.className='inspector-note';hint.textContent=text;body.append(hint)};
    addField('何拍目から変えるか（拍）','ev-beat',beat.toFixed(3));
    if(kind==='tempo'){
      title=existing?'BPMを編集':'BPMを追加';
      addField('この拍からのBPM','ev-bpm',(existing?.bpm??tempoAt(beat)).toFixed(1));
      addField('変動先BPM（空欄なら固定）','ev-to',existing?.toBpm??'');
      addField('変動先まで何拍かけるか','ev-ramp',(existing?.rampBeats??0).toFixed(2));
      addHint('例：120→180、4拍なら、4拍かけて少しずつ速くなります。固定したい時は変動先を空欄にしてください。');
    }else if(kind==='meter'){
      title=existing?'拍子を編集':'拍子を追加';
      const m=existing||meterAt(beat);
      addField('拍子（例：3/4、6/8）','ev-meter',`${m.numerator??m.n}/${m.denominator??m.d}`,'text');
      addHint('この拍から、指定した拍子になります。');
    }else{
      title=existing?'速度を編集':'速度を追加';
      addField('ノーツ速度の倍率','ev-speed',(existing?.multiplier??speedAt(beat)).toFixed(2));
      addHint('1.00が通常、2.00で2倍速、0.50で半分の速さです。');
    }
    $('event-title').textContent=title;$('event-save').textContent=existing?'保存':'追加';
    $('event-eyebrow').textContent=kind==='tempo'?'TEMPO':kind==='meter'?'TIME SIGNATURE':'SCROLL SPEED';
    $('event-modal').dataset.kind=kind;
    $('event-modal').classList.remove('hidden');
    $('event-save').onclick=()=>{
      const beatRaw=Number($('ev-beat').value);
      if($('ev-beat').value.trim()===''||!Number.isFinite(beatRaw)||beatRaw<0){showToast('何拍目から変えるかを数字で入力してください。');return}
      const newBeat=Math.min(beatRaw,100000);
      let value=null;
      if(kind==='tempo'){
        const bpm=Number($('ev-bpm').value),toRaw=$('ev-to').value.trim(),toBpm=toRaw?Number(toRaw):null,rampRaw=$('ev-ramp').value.trim(),ramp=rampRaw?Number(rampRaw):0;
        if(!Number.isFinite(bpm)||bpm<20||bpm>400||!Number.isFinite(ramp)||ramp<0||ramp>100000||(toRaw&&(!Number.isFinite(toBpm)||toBpm<20||toBpm>400||ramp<=0))){showToast('BPMを確認してください。変動させる場合は変動先BPM（20〜400）と拍数も入れてください。');return}
        value={beat:newBeat,bpm,rampBeats:toRaw?ramp:0,toBpm};
      }else if(kind==='meter'){
        const m=parseMeter($('ev-meter').value);
        if(!m){showToast('拍子を「3/4」の形で入力してください。');return}
        value={beat:newBeat,...m};
      }else{
        const multiplier=Number($('ev-speed').value);
        if(!Number.isFinite(multiplier)||multiplier<=0||multiplier>8){showToast('速度倍率は0より大きく8以下にしてください。');return}
        value={beat:newBeat,multiplier};
      }
      commit(()=>{if(existing)list[editIndex]=value;else list.push(value);list.sort((a,b)=>a.beat-b.beat)});
      $('event-modal').classList.add('hidden');
    };
  }
  async function exportJson(){
    delete chart._hdtSource;delete chart.hdtSource;
    const data={...clone(chart),media:{audioName:media.audioName,audioDuration:media.audioDuration,audioFile:media.audioName||null,coverFile:coverFileName()}};const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;const difficulty=['EASY','NORMAL','HARD','EXPERT','MASTER','NIGHTMARE'].includes(chart.metadata.difficulty)?chart.metadata.difficulty:'NORMAL';a.download=`${`${chart.metadata.title||'hakoniwa-chart'} ${difficulty}`.replace(/[\\/:*?"<>|]/g,'_')}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);showToast('譜面JSONを書き出しました。音声と画像は同じフォルダーに置いてください。');
  }
  async function importJsonFile(file){
    try{
      const text=await file.text();
      const data=JSON.parse(text),next=validateChart(data);
      if(editPlaying||game){showToast('再生を停止してから読み込んでください。');return}
      chart=next;waveform=null;stopMusicSource();musicBuffer=null;musicBufferPromise=null;musicDecodeFailed=false;bumpMediaRev();failedCoverSrc=null;
      selectedId=null;selectedIds.clear();undoStack=[];redoStack=[];cursorBeat=0;
      media={audioBlob:null,audioUrl:null,audioName:data.media?.audioName||data.media?.audioFile||'',coverData:data.media?.coverData||null,coverName:data.media?.coverFile||'',audioDuration:Number(data.media?.audioDuration)||0};
      renderAll();
      if(data.media?.audioData){
        try{
          const resp=await fetch(data.media.audioData);
          if(!resp.ok)throw new Error('embedded audio fetch failed: '+resp.status);
          const blob=await resp.blob();
          await attachAudio(blob,data.media.audioName||'music.mp3',false);
        }catch{showToast('譜面は読み込みましたが、埋め込み音声だけ読み込めませんでした。')}
      }
      renderAll();saveProject();
      showToast(`譜面を読み込みました（${chart.metadata.difficulty} / BPM ${chart.initial.bpm} / スキル ${chart.notes.filter(n=>n.type==='skill').length}個）`);
    }catch(err){showToast(err.message||'JSONを読み込めませんでした。')}
  }
  function globalSpeedFactor(){return Math.pow(2,Number($('global-speed').value)/20)}
  /* ---- 曲のWeb Audio再生（ゲーム／エディタ共通） ----
     音ズレ設定の意味は従来通り：譜面位置scoreSecondsの時点で聞こえる曲位置は
     scoreSeconds - offsetMs/1000（正の値で曲が遅れて聞こえる）。チェッカーの推奨値もそのまま使える。 */
  function musicPositionAt(scoreSeconds,offsetMs){return scoreSeconds-offsetMs/1000}
  // ctxTime時点で譜面位置がscoreSecondsになるよう曲を鳴らす計画。開始時刻が過去なら、その分だけ曲位置を進めて即時開始する
  function musicSchedulePlan(ctxTime,scoreSeconds,offsetMs,duration,now=ctxTime){
    let when=ctxTime,score=scoreSeconds;
    if(when<now){score+=now-when;when=now}
    const pos=musicPositionAt(score,offsetMs);
    if(pos<0)return{when:when-pos,offset:0};
    if(duration!=null&&pos>=duration)return null;
    return{when,offset:pos};
  }
  function ensureMusicGain(ctx){
    if(!musicGain){musicGain=ctx.createGain();musicGain.gain.value=clamp(Number($('music-volume')?.value??100)/100,0,1);musicGain.connect(ctx.destination)}
    return musicGain;
  }
  function stopMusicSource(){
    if(musicSource){const node=musicSource.node;musicSource=null;try{node.onended=null;node.stop()}catch{}try{node.disconnect()}catch{}}
    $('music-audio')?.pause();
  }
  function stopScheduledSfx(){
    for(const node of scheduledSfxSources){try{node.onended=null;node.stop()}catch{}try{node.disconnect()}catch{}}
    scheduledSfxSources.clear();
    for(const id of editorSfxTimers)clearTimeout(id);
    editorSfxTimers.clear();
    editorSfxScheduled.clear();
  }
  // 曲バッファがある場合だけtrue。曲が終わっている位置でもtrue（無音で正しい）
  function scheduleMusicAt(ctxTime,scoreSeconds,offsetMs,kind){
    if(!musicBuffer)return false;
    const ctx=ensureSfxContext();if(!ctx)return false;
    stopMusicSource();
    const plan=musicSchedulePlan(ctxTime,scoreSeconds,offsetMs,musicBuffer.duration,ctx.currentTime);
    if(!plan)return true;
    const node=ctx.createBufferSource();node.buffer=musicBuffer;
    node.connect(ensureMusicGain(ctx));
    musicSource={node,kind};
    node.onended=()=>{if(musicSource?.node===node)musicSource=null};
    node.start(plan.when,plan.offset);
    return true;
  }
  // デコード失敗時のフォールバック（HTMLAudio）。ズレ許容は35msまで締める
  function syncMusic(scoreSeconds,offsetMs,play){const audio=$('music-audio');if(!media.audioUrl)return;const target=musicPositionAt(scoreSeconds,offsetMs);if(target<0){audio.pause();audio.currentTime=0;return}if(Number.isFinite(audio.duration)&&target>=audio.duration){audio.pause();return}if(Math.abs(audio.currentTime-target)>.035)audio.currentTime=Math.max(0,target);if(play){audio.play().catch(()=>{const n=performance.now();if(n-(syncMusic._toastAt||0)>5000){syncMusic._toastAt=n;showToast('音声の再生ができません。音声形式をご確認ください。')}})}else audio.pause()}
  function ctxIsRunning(){return !!sfxContext&&sfxContext.state==='running'}
  function useCtxClockForMusic(){const ctx=ensureSfxContext();return !!ctx&&ctx.state==='running'&&((!musicDecodeFailed&&(!!musicBuffer||!!musicBufferPromise))||!media.audioUrl)}
  function scheduleGameMusic(){
    if(!game)return;
    game.musicStarted=true;
    if(!media.audioUrl||tutorial)return;
    const offsetMs=Number($('audio-offset').value),g=game;
    // AudioContextが止まっている間はバッファ再生も時計も進まない。HTMLAudio＋performance時計へ逃がして必ず流す
    if(g.musicFallback||!ctxIsRunning()){g.musicFallback=true;if(g.useCtxClock){g.elapsed=currentGameTime(performance.now());g.phaseAt=performance.now();g.useCtxClock=false}syncMusic(g.startSec+currentGameTime(performance.now()),offsetMs,true);return}
    if(musicBuffer){scheduleMusicAt(g.clockCtxStart??ensureSfxContext().currentTime,g.startSec+g.elapsedBase,offsetMs,'game');return}
    if(musicBufferPromise){
      g.musicStarted='pending';
      musicBufferPromise.then(()=>{if(game!==g||g.phase!=='playing'||g.musicStarted!=='pending')return;g.musicStarted=true;
        if(musicBuffer&&ctxIsRunning()&&!g.musicFallback)scheduleMusicAt(ensureSfxContext().currentTime,g.startSec+currentGameTime(performance.now()),offsetMs,'game');
        else{g.elapsed=currentGameTime(performance.now());g.phaseAt=performance.now();g.useCtxClock=false;g.musicFallback=true;syncMusic(g.startSec+g.elapsed,offsetMs,true)}});
      return;
    }
    syncMusic(g.startSec+currentGameTime(performance.now()),offsetMs,true);
  }
  function scheduleEditorMusic(){
    if(!media.audioUrl)return;
    const offsetMs=Number($('audio-offset').value);
    if(!ctxIsRunning()){if(editCtxStartedAt!=null){editStartOffset=currentEditorSeconds();editStartedAt=performance.now();editCtxStartedAt=null}syncMusic(editStartOffset,offsetMs,true);return}
    if(musicBuffer){scheduleMusicAt(editCtxStartedAt??ensureSfxContext().currentTime,editStartOffset,offsetMs,'editor');return}
    if(musicBufferPromise){
      const startedAt=editCtxStartedAt,offset0=editStartOffset;
      musicBufferPromise.then(()=>{if(!editPlaying||editCtxStartedAt!==startedAt)return;
        if(musicBuffer&&ctxIsRunning())scheduleMusicAt(ensureSfxContext().currentTime,currentEditorSeconds(),offsetMs,'editor');
        else{editStartOffset=currentEditorSeconds();editStartedAt=performance.now();editCtxStartedAt=null;stopScheduledSfx();lastEditorSfxBeat=cursorBeat-0.0001;syncMusic(editStartOffset,offsetMs,true)}});
      return;
    }
    syncMusic(editStartOffset,offsetMs,true);
  }
  function currentEditorSeconds(){
    if(editCtxStartedAt!=null&&sfxContext)return editStartOffset+(sfxContext.currentTime-editCtxStartedAt);
    return editStartOffset+(performance.now()-editStartedAt)/1000;
  }
  async function editorPlay(fromBeat=cursorBeat){if(isPlayOnly()||game){if(editPlaying)editorPause();return}preloadSfx();if(editPlaying){editorPause();return}const token=++editStartToken;await ensureAudioRunning();if(token!==editStartToken||editPlaying||game||isPlayOnly())return;lastEditorSfxBeat=fromBeat-0.0001;editStartOffset=beatToSeconds(fromBeat);cursorBeat=fromBeat;editStartedAt=performance.now();editCtxStartedAt=useCtxClockForMusic()?ensureSfxContext().currentTime+0.02:null;editPlaying=true;$('edit-play').textContent='Ⅱ';scheduleEditorMusic();editRaf=requestAnimationFrame(updateEditorPlay)}
  function editorPause(){if(!editPlaying)return;cursorBeat=secondsToBeat(Math.max(0,currentEditorSeconds()));editPlaying=false;cancelAnimationFrame(editRaf);$('edit-play').textContent='▶';stopMusicSource();stopScheduledSfx();editCtxStartedAt=null;updateTransportReadout();drawTimeline()}
  function updateEditorPlay(now){if(!editPlaying)return;
    if(editCtxStartedAt!=null&&!ctxIsRunning()){if(!updateEditorPlay._frozenSince)updateEditorPlay._frozenSince=now;if(now-(updateEditorPlay._resumeAt||0)>500){updateEditorPlay._resumeAt=now;sfxContext?.resume?.().catch(()=>{})}if(now-updateEditorPlay._frozenSince>1200){editStartOffset=currentEditorSeconds();editStartedAt=now;editCtxStartedAt=null;stopMusicSource();syncMusic(editStartOffset,Number($('audio-offset').value),true);updateEditorPlay._frozenSince=0}}else updateEditorPlay._frozenSince=0;
    let sec=currentEditorSeconds();const a=loopRange.a,b=loopRange.b;if(loopRange.enabled&&a!=null&&b!=null&&b>a&&sec>=beatToSeconds(b)){const loopA=beatToSeconds(a),loopB=beatToSeconds(b),len=loopB-loopA;const cycles=Math.floor((sec-loopA)/len);sec=loopA+(sec-loopA)%len;stopScheduledSfx();if(editCtxStartedAt!=null)editCtxStartedAt+=len*cycles;else{editStartOffset=sec;editStartedAt=now}lastEditorSfxBeat=a-0.0001;editorSfxScheduled.clear();scheduleEditorMusic()}cursorBeat=secondsToBeat(sec);if((musicDecodeFailed||editCtxStartedAt==null)&&media.audioUrl&&now-(updateEditorPlay._syncAt||0)>250){updateEditorPlay._syncAt=now;syncMusic(sec,Number($('audio-offset').value),true)}if(!updateEditorPlay._last||now-updateEditorPlay._last>100){updateEditorPlay._last=now;updateTransportReadout()}drawTimeline();editRaf=requestAnimationFrame(updateEditorPlay)}
  function updateTransportReadout(){if(!$('time-display'))return;const sec=beatToSeconds(cursorBeat);$('time-display').textContent=formatTime(sec);$('beat-display').textContent=`${beatLabel(cursorBeat)} · ${cursorBeat.toFixed(3)}拍`;const slider=$('seek-slider');if(!slider.matches(':active')){slider.max=Math.max(60,beatToSeconds(maxBeat()));slider.value=sec}const loopCaption=$('loop-caption');if(loopRange.a!=null&&loopRange.b!=null)loopCaption.textContent=`A ${loopRange.a.toFixed(2)}拍 → B ${loopRange.b.toFixed(2)}拍${loopRange.enabled?' · ループ中':''}`;else loopCaption.textContent='ループ範囲：未設定';$('loop-toggle').classList.toggle('active',loopRange.enabled);$('loop-ready').textContent=loopRange.a!=null&&loopRange.b!=null?`${loopRange.a.toFixed(1)} → ${loopRange.b.toFixed(1)}拍`:'A / B を設定'}
  function setCursorSeconds(sec){cursorBeat=secondsToBeat(Math.max(0,sec));if(editPlaying){stopScheduledSfx();editorSfxScheduled.clear();lastEditorSfxBeat=cursorBeat-0.0001;editStartOffset=beatToSeconds(cursorBeat);editStartedAt=performance.now();editCtxStartedAt=useCtxClockForMusic()?ensureSfxContext().currentTime+0.02:null;scheduleEditorMusic()}updateTransportReadout();drawTimeline()}

  function buildRuntimeNotes(startBeat,endBeat){
    const items=[];
    for(const note of chart.notes){const noteEnd=note.beat+(isLongType(note.type)?note.duration:note.type==='waltz'?2/3:note.type==='wide-waltz'?4/3:note.type==='offbeat'?.5:0);if(noteEnd<startBeat-1e-6||note.beat>=endBeat-1e-6)continue;let beats=[];if(note.type==='offbeat')beats=[note.beat+.5];else if(note.type==='waltz')beats=[note.beat,note.beat+1/3,note.beat+2/3];else if(note.type==='wide-waltz')beats=[note.beat,note.beat+2/3,note.beat+4/3];else if(isLongType(note.type))beats=[note.beat,note.beat+note.duration];else beats=[note.beat];
      const events=beats.map((beat,i)=>{const skipped=beat<startBeat-1e-6||beat>endBeat+1e-6;return{beat,time:beatToSeconds(beat)-beatToSeconds(startBeat),kind:isLongType(note.type)&&i===1?'release':'press',part:isLongType(note.type)?(i===0?'start':'end'):isWaltzType(note.type)?`w${i}`:note.type==='offbeat'?'offbeat':'hit',status:skipped?'done':'pending',skipped}});
      // 途中開始でロングの途中から始まる場合は「押している」扱いにして離す判定を可能にする（押し直しでも掴める）
      const midLong=isLongType(note.type)&&note.beat<startBeat-1e-6&&events[1]?.status==='pending';
      const offbeatAlreadyPassed=note.type==='offbeat'&&note.beat<startBeat-1e-6;
      items.push({note,events,offbeatTime:note.type==='offbeat'?beatToSeconds(note.beat)-beatToSeconds(startBeat):null,offbeatPlayed:offbeatAlreadyPassed,offbeatPassed:offbeatAlreadyPassed,offbeatAlreadyPassed,offbeatSoundScheduled:offbeatAlreadyPassed,holding:midLong,holders:new Set(),removed:false});
    }
    items.sort((a,b)=>(a.events[0]?.time||0)-(b.events[0]?.time||0));return items;
  }
  async function startGame({startBeat=0,auto=false,loop=false,endBeat=null,countInMs=3000,leadInSeconds=GAME.leadInSeconds}={}){
    preloadSfx();
    // ジェスチャ内でresume()を呼び、実際にrunningになるまで待つ（最大700ms）。
    // 待たずにctx時計へ切り替えると、iOSでsuspended/interruptedのままcurrentTimeが凍り、ノーツが一切流れないことがある
    const token=++gameStartToken;
    await ensureAudioRunning();
    if(token!==gameStartToken)return;
    if(editPlaying)editorPause();if(game){finishGame(true)}clearHeldInput(false);
    const start=Math.max(0,startBeat),end=endBeat!=null?endBeat:loop&&loopRange.a!=null&&loopRange.b!=null&&loopRange.b>loopRange.a?loopRange.b:Math.max(chart.durationBeats,...chart.notes.map(n=>n.beat+(isLongType(n.type)?n.duration:0)+2),start+4);
    const notes=buildRuntimeNotes(start,end),total=notes.reduce((s,n)=>s+n.events.filter(e=>e.status==='pending').length,0);if(!total){showToast('テストプレイするノーツを配置してください。');return}
    game={startBeat:start,endBeat:end,loop,startSec:beatToSeconds(start),endSec:beatToSeconds(end),cycleSec:beatToSeconds(end)-beatToSeconds(start),auto,phase:'countin',countInEnd:performance.now()+countInMs,phaseAt:0,elapsed:-leadInSeconds,leadInSeconds,musicStarted:false,musicFallback:false,clockCtxStart:null,elapsedBase:-leadInSeconds,useCtxClock:false,notes,total,judged:0,successes:0,perfect:0,great:0,ok:0,bad:0,miss:0,score:0,life:GAME.life.start,combo:0,maxCombo:0,techPoints:0,skillOrder:chart.notes.filter(n=>n.type==='skill').sort((a,b)=>a.beat-b.beat),lastJudgement:'',judgementAt:0,scoreStart:0,passedNotes:new Set(),touchHeld:new Map(),autoTokens:new Set()};
    $('game-song-title').textContent=chart.metadata.title||'無題の譜面';$('game-song-artist').textContent=`${chart.metadata.artist||'作者未設定'} · ${chart.metadata.difficulty||'NORMAL'} Lv.${chart.metadata.level||1}`;applyPerspectiveSetting();document.body.classList.add('game-open');$('game-overlay').classList.remove('hidden');$('countin-layer').classList.remove('hidden');$('pause-dialog').classList.add('hidden');$('result-dialog').classList.add('hidden');$('countin-title').textContent=chart.metadata.title||'無題の譜面';$('countin-artist').textContent=chart.metadata.artist||'作者未設定';if($('countin-difficulty'))$('countin-difficulty').textContent=`${chart.metadata.difficulty||'NORMAL'} Lv.${chart.metadata.level||1}`;if($('countin-chart-author'))$('countin-chart-author').textContent=chart.metadata.chartAuthor?`譜面作者 ${chart.metadata.chartAuthor}`:'';{const cc=$('countin-cover');cc.onerror=()=>{failedCoverSrc=media.coverData;cc.style.visibility='hidden';const b=$('game-backdrop');if(b)b.style.backgroundImage='radial-gradient(ellipse at 50% 25%,#443349,#111016 70%)'};const coverOk=!!media.coverData&&media.coverData!==failedCoverSrc;if(coverOk)cc.src=media.coverData;else cc.removeAttribute('src');cc.style.visibility=coverOk?'visible':'hidden'}$('countdown-number').textContent='3';$('game-screen').classList.add('counting');$('skill-callout').classList.remove('visible');renderGameFrame(game.elapsed);gameRaf=requestAnimationFrame(updateGame);
    // ユーザージェスチャ内でAudioContextを起こす。曲はカウントイン終了時に正確な時刻へスケジュールする
    ensureSfxContext()?.resume?.().catch(()=>{});
    if(media.audioUrl){const audio=$('music-audio');audio.muted=true;audio.play().then(()=>{audio.pause();audio.muted=false;audio.currentTime=Math.max(0,game.startSec-Number($('audio-offset').value)/1000)}).catch(()=>{audio.muted=false})}
  }
  function currentGameTime(now){if(game.phase!=='playing')return game.elapsed;if(game.useCtxClock&&sfxContext&&game.clockCtxStart!=null)return game.elapsedBase+(sfxContext.currentTime-game.clockCtxStart);return game.elapsed+(now-game.phaseAt)/1000}
  function updateGame(now){if(!game)return;if(game.phase==='countin'){const remaining=Math.max(0,game.countInEnd-now),value=Math.ceil(remaining/1000);$('countdown-number').textContent=value>0?value:'♪';if(remaining<=0){game.phase='playing';game.phaseAt=now;game.elapsedBase=-(game.leadInSeconds??GAME.leadInSeconds);game.elapsed=game.elapsedBase;game.useCtxClock=!tutorial&&useCtxClockForMusic();game.clockCtxStart=game.useCtxClock?ensureSfxContext().currentTime+0.02:null;$('countin-layer').classList.add('hidden');syncHoldingFromHeld();scheduleGameMusic()}renderGameFrame(game.elapsed);gameRaf=requestAnimationFrame(updateGame);return}
    if(game.phase==='paused'||game.phase==='result')return;
    // ウォッチドッグ：ctx時計が止まったらresumeを試み、1.2秒進まなければperformance時計へ切り替えて必ず流す
    if(game.useCtxClock&&sfxContext){
      if(sfxContext.currentTime!==(game._ctxLastTime??-1)){game._ctxLastTime=sfxContext.currentTime;game._ctxFrozenSince=0}
      else if(!game._ctxFrozenSince)game._ctxFrozenSince=now;
      if(!ctxIsRunning()&&now-(game._ctxResumeAt||0)>500){game._ctxResumeAt=now;sfxContext.resume?.().catch(()=>{})}
      if(game._ctxFrozenSince&&now-game._ctxFrozenSince>1200){
        game.elapsed=currentGameTime(now);game.phaseAt=now;game.useCtxClock=false;game.musicFallback=true;game._ctxFrozenSince=0;
        stopMusicSource();stopScheduledSfx();unscheduleFutureOffbeatSounds(game,game.elapsed);game.musicStarted=true;syncMusic(game.startSec+game.elapsed,Number($('audio-offset').value),true);
      }
    }
    let t=currentGameTime(now);if(!game.musicStarted)scheduleGameMusic();scheduleOffbeatSounds(game,t);
    if(game.musicStarted==='pending'&&t>1){game.musicStarted=true;game.musicFallback=true;syncMusic(game.startSec+t,Number($('audio-offset').value),true)}if(game.loop&&game.cycleSec>0&&t>=game.cycleSec){const cycles=Math.floor(t/game.cycleSec);game.elapsed=t%game.cycleSec;game.phaseAt=now-game.elapsed*1000;if(game.useCtxClock&&game.clockCtxStart!=null){game.clockCtxStart+=game.cycleSec*cycles;game.elapsedBase=0}finalizePendingEvents(game);if(!game||game.phase==='result')return;resetGameCycle(game);t=game.elapsed;game.musicStarted=false;scheduleGameMusic()}else if(t>=game.cycleSec){game.elapsed=game.cycleSec;updateJudgements(game,game.elapsed);finalizePendingEvents(game);if(!game||game.phase==='result')return;renderGameFrame(game.elapsed);finishGame(false);return}
    if((musicDecodeFailed||game.musicFallback)&&game.musicStarted===true&&t>=0&&now-(game._syncAt||0)>250){game._syncAt=now;syncMusic(game.startSec+t,Number($('audio-offset').value),true)}
    updateJudgements(game,t);if(!game)return;renderGameFrame(t);gameRaf=requestAnimationFrame(updateGame)}
  // オフビート自動音は曲と同じく音ズレ分だけ遅らせる（正の音ズレで曲が遅れるため）。
  // チュートリアルは曲が無いので音ズレを掛けない（拍音と判定基準を一致させる）。
  function offbeatSoundGameTime(item,offsetMs){return item.offbeatTime+(tutorial?0:finiteOr(offsetMs,0)/1000)}
  function scheduleOffbeatSounds(g,t){
    if(!g||g.phase!=='playing')return;
    const offsetMs=Number($('audio-offset')?.value||0);
    for(const item of g.notes){
      if(item.note.type!=='offbeat'||item.offbeatSoundScheduled||item.offbeatAlreadyPassed)continue;
      const whenGame=offbeatSoundGameTime(item,offsetMs);
      if(whenGame>t+0.4)continue;
      const ctx=sfxContext;
      if(ctx&&ctx.state==='running'&&sfxBuffers.has('offbeat')){
        // AudioContext時刻へ事前スケジュールし、フレーム遅れの影響を受けない
        playSfx('offbeat',ctx.currentTime+Math.max(0,whenGame-t));
        item.offbeatSoundScheduled=true;
      }else if(t>=whenGame){
        playSfx('offbeat');
        item.offbeatSoundScheduled=true;
      }
    }
  }
  // ポーズ等でスケジュール済み効果音を止めたら、まだ鳴っていない分は再開後に鳴らせるよう戻す
  function unscheduleFutureOffbeatSounds(g,t){
    if(!g)return;const offsetMs=Number($('audio-offset')?.value||0);
    for(const item of g.notes)if(item.note.type==='offbeat'&&item.offbeatSoundScheduled&&offbeatSoundGameTime(item,offsetMs)>t)item.offbeatSoundScheduled=false;
  }
  // 終了／ループ境界で未判定イベントを確定させる（分母だけ残ってフルコンボ不可になるのを防ぐ）
  function finalizePendingEvents(g){
    if(!g)return;
    for(const item of g.notes){
      if(item.removed)continue;
      for(const ev of item.events){
        if(ev.status!=='pending')continue;
        resolveEvent(item,ev,'BAD',false);
        if(!game||game.phase==='result')return;
      }
    }
  }
  function resetGameCycle(g){
    g.notes=buildRuntimeNotes(g.startBeat,g.endBeat);g.passedNotes?.clear();
    Object.assign(g,{judged:0,successes:0,perfect:0,great:0,ok:0,bad:0,miss:0,score:0,life:GAME.life.start,combo:0,maxCombo:0,techPoints:0,lastJudgement:'',_comboLog:[]});
  }
  function updateJudgements(g,t){
    scheduleOffbeatSounds(g,t);
    for(const item of g.notes){if(item.removed)continue;if(!item.holding&&item.events[0]&&item.events[0].time>t+2)break;if(item.releaseGraceUntil&&t>item.releaseGraceUntil&&!item.holding){const ev=item.releaseEvent;item.releaseGraceUntil=0;if(ev&&ev.status==='pending')resolveEvent(item,ev,'BAD');continue}if(item.note.type==='offbeat'&&!item.offbeatPlayed&&t>=item.offbeatTime){item.offbeatPlayed=true;item.offbeatPassed=true}
      for(const ev of item.events){if(ev.status!=='pending')continue;if(g.auto&&ev.kind==='press'&&t>=ev.time){resolveEvent(item,ev,'PERFECT',true);continue}if(g.auto&&ev.kind==='release'&&t>=ev.time){resolveEvent(item,ev,'PERFECT',true);continue}if(t>ev.time+(GAME.judgement.bad+40)/1000){resolveEvent(item,ev,'BAD',false)}}
      if(item.note.type==='offbeat'&&!item.removed&&!item.offbeatPlayed&&t>=item.offbeatTime){item.offbeatPlayed=true;item.offbeatPassed=true}
    }
  }
  function resolveEvent(item,ev,result,auto=false){if(ev.status!=='pending'||!game)return;ev.status='done';ev.result=result;game.judged++;if(result==='PERFECT'){game.perfect++;game.successes++;game.score+=GAME.score.perfect;game.techPoints+=GAME.technique.perfect;game.life=tutorial?game.life:clamp(game.life+GAME.life.good,0,100);game.combo++}
    else if(result==='GREAT'){game.great++;game.successes++;game.score+=GAME.score.great;game.techPoints+=GAME.technique.great;game.life=tutorial?game.life:clamp(game.life+GAME.life.good*.7,0,100);game.combo++}
    else if(result==='OK'){game.ok++;game.successes++;game.score+=GAME.score.ok;game.techPoints+=GAME.technique.ok;game.life=tutorial?game.life:clamp(game.life+GAME.life.good*.35,0,100);game.combo++}
    else if(result==='BAD'){game.bad++;game.score+=GAME.score.bad;game.life=tutorial?game.life:clamp(game.life+GAME.life.bad,0,100);game.combo=0}
    else{game.bad++;game.life=tutorial?game.life:clamp(game.life+GAME.life.bad,0,100);game.combo=0}
    (game._comboLog??=[]).push({t:ev.time,ok:result!=='BAD'});
    if(result==='BAD'&&game._comboLog.some(x=>x.ok&&x.t>ev.time)){const log=[...game._comboLog].sort((a,b)=>a.t-b.t);let run=0,best=0;for(const x of log){run=x.ok?run+1:0;best=Math.max(best,run)}game.combo=run;game.maxCombo=Math.max(game.maxCombo,best)}
    game.maxCombo=Math.max(game.maxCombo,game.combo);game.lastJudgement=result;game.judgementAt=performance.now();lastGameJudge=game.judgementAt;
    if(result==='BAD'&&isLongType(item.note.type)&&ev.kind==='press'){const [ha,hb]=noteLaneRange(item.note);item.holders=new Set([...[...heldKeys].filter(k=>{const l=KEYS.indexOf(k);return l>=ha&&l<=hb}).map(k=>'k'+k),...[...heldPointers.entries()].filter(([,p])=>{const l=p?.lane??p;return l>=ha&&l<=hb}).map(([id])=>'p'+id)]);const held=item.holders.size>0;item.holding=held;if(!held){const rel=item.events.find(e=>e.kind==='release'&&e.status==='pending');if(rel){rel.status='done';rel.result='BAD';game.judged++;game.bad++;game.combo=0;game.life=tutorial?game.life:clamp(game.life+GAME.life.bad,0,100)}item.removed=true}}else if(result==='BAD'&&!isWaltzType(item.note.type)){item.removed=true;item.holding=false}
    else if(isLongType(item.note.type)&&ev.kind==='press'){item.holding=true;item.holders=new Set(game._inputSource?[game._inputSource]:[]);playSfx('long-start')}
    else if(isLongType(item.note.type)&&ev.kind==='release'){item.holding=false;item.holders?.clear();item.removed=true;playSfx('long-end')}
    else if(isWaltzType(item.note.type)){if(item.events.every(e=>e.status!=='pending'))item.removed=true;playSfx('tap')}
    else{item.removed=true;playSfx('tap')}
    if(item.note.type==='skill'&&result!=='BAD')showSkill(item.note);
    if(!tutorial&&game.life<=GAME.life.failAt){finishGame(false,true);return}
    updateGameHud();
  }
  function judgmentFor(errorMs){const a=Math.abs(errorMs);if(a<=GAME.judgement.perfect)return'PERFECT';if(a<=GAME.judgement.great)return'GREAT';if(a<=GAME.judgement.ok)return'OK';if(a<=GAME.judgement.bad)return'BAD';return null}
  function activePressEvent(item){return item.events.find(e=>e.kind==='press'&&e.status==='pending')||null}
  // 入力の割り当て優先度：正確なレーン＞狭いノーツ（タップ優先でワイドに吸われない）＞中心に近い＞時刻が近い
  function inputPriority(laneDiff,span,centerDist,errMs){return laneDiff*100+(span-1)*20+centerDist*4+Math.abs(errMs)}
  // ハンドラ実行までの遅れ（複数指で先の指の処理に待たされる等）を判定時刻から差し引く
  function inputAgeMs(nowMs,eventStamp){if(!Number.isFinite(eventStamp)||eventStamp<=0)return 0;const age=nowMs-eventStamp;return age>=0&&age<=250?age:0}
  function playInput(lane,source='key',phase='down',laneFloat=lane,eventStamp=null,opts={}){
    if(!game||game.phase!=='playing'||game.auto)return;const now=performance.now(),t=currentGameTime(now)-inputAgeMs(now,eventStamp)/1000;
    const sourceId=opts.sourceId||(source+lane);game._inputSource=sourceId;
    if(phase==='up'||phase==='cancel'){
      const lanes=opts.lanes?.length?opts.lanes:[lane];
      const releases=[];
      for(const item of game.notes){
        if(item.removed||!isLongType(item.note.type)||!item.holding)continue;
        const [ra,rb]=noteLaneRange(item.note);
        // 掴んだ指／キーの離しだけが離し判定になる。範囲内の他の指（同時押し等）が
        // 残っていてもブロックしない。掴んだ指が複数いる場合だけ最後の1本まで継続する。
        if(item.holders?.size){
          if(!item.holders.has(sourceId))continue;
          if(item.holders.size>1){item.holders.delete(sourceId);continue}
        }else{
          if(!lanes.some(l=>l>=ra&&l<=rb))continue;
          const otherHeld=[...heldKeys].some(k=>{const l=KEYS.indexOf(k);return l>=ra&&l<=rb})
            ||[...heldPointers.values()].some(p=>{const l=p?.lane??p;return l>=ra&&l<=rb});
          if(otherHeld)continue;
        }
        const ev=item.events.find(e=>e.kind==='release'&&e.status==='pending');
        if(ev)releases.push({item,ev});
      }
      // 1本の指が複数のロングを保持していたら、その全部に離し判定を付ける
      releases.sort((a,b)=>a.ev.time-b.ev.time);
      for(const release of releases){
        if(phase==='cancel'){
          // OS都合のキャンセルは離し判定にせず、押し直しの猶予を長めに取る（ゲーム時間基準）
          release.item.holding=false;release.item.holders?.clear();release.item.releaseGraceUntil=t+Math.max(GAME.support.longReleaseGraceMs,300)/1000;release.item.releaseEvent=release.ev;continue;
        }
        const err=(t-release.ev.time)*1000,j=judgmentFor(err);
        if(j)resolveEvent(release.item,release.ev,j);
        else if(err< -GAME.judgement.bad){release.item.holding=false;release.item.holders?.clear();release.item.releaseGraceUntil=t+GAME.support.longReleaseGraceMs/1000;release.item.releaseEvent=release.ev}
        if(!game||game.phase!=='playing')return;
      }
      return;
    }
    // ロングの掴み直し。ここでreturnすると、同じ押下で重なったタップ等を飲んでしまうので判定へ続ける
    let regrabbed=false;
    for(const item of game.notes){if(isLongType(item.note.type)&&item.releaseGraceUntil&&t<=item.releaseGraceUntil&&lane>=noteLaneRange(item.note)[0]-(source==='touch'?GAME.support.longLaneDrift:0)&&lane<=noteLaneRange(item.note)[1]+(source==='touch'?GAME.support.longLaneDrift:0)){item.holding=true;item.releaseGraceUntil=0;(item.holders??=new Set()).add(sourceId);regrabbed=true}}
    // 既に始まっているロング（ポーズ・フォーカス外れ・途中開始で holding が切れたもの）は、レーンを押し直せば掴み直せる
    for(const item of game.notes){if(item.removed||item.holding||!isLongType(item.note.type))continue;const rel=item.events.find(e=>e.kind==='release'&&e.status==='pending');const press=item.events.find(e=>e.kind==='press');if(rel&&press&&press.status!=='pending'&&press.result!=='BAD'&&t<=rel.time+GAME.judgement.bad/1000&&lane>=noteLaneRange(item.note)[0]&&lane<=noteLaneRange(item.note)[1]){item.holding=true;item.releaseGraceUntil=0;(item.holders??=new Set()).add(sourceId);regrabbed=true}}
    // 既に保持中のロング範囲への2本目の指／キーも保持者にする（1本目を離しても継続できる）
    for(const item of game.notes){if(item.removed||!item.holding||!isLongType(item.note.type))continue;const [ha,hb]=noteLaneRange(item.note);if(lane>=ha&&lane<=hb)(item.holders??=new Set()).add(sourceId)}
    // オフビート通過瞬間（±PERFECT窓）の押下は、フレーム処理の前後によらず時刻でBADにする。
    // 通常候補より優先する（高BPMで裏拍判定のOK/GREATに化けない）。間に挟まった別タイミングのノーツは影響を受けない。
    for(const item of game.notes){if(item.removed||item.note.type!=='offbeat'||item.offbeatAlreadyPassed)continue;const expectedLane=item.note.lane;const boundarySupport=source==='touch'&&Math.abs(expectedLane-lane)===1&&Math.abs(laneFloat-(lane+expectedLane)/2)<=GAME.support.adjacentBoundaryRatio;if(expectedLane!==lane&&!boundarySupport)continue;if(Math.abs((t-item.offbeatTime)*1000)<=GAME.judgement.perfect){const ev=activePressEvent(item);if(ev){resolveEvent(item,ev,'BAD');return}}}
    const possibles=[];for(const item of game.notes){if(item.removed)continue;const candidateEvents=isWaltzType(item.note.type)?item.events.filter(e=>e.kind==='press'&&e.status==='pending'):[activePressEvent(item)].filter(Boolean);for(const ev of candidateEvents){const [rangeA,rangeB]=noteLaneRange(item.note);const laneDiff=lane<rangeA?rangeA-lane:lane>rangeB?lane-rangeB:0;const boundarySupport=source==='touch'&&laneDiff===1&&Math.abs(laneFloat-(lane+(lane<rangeA?rangeA:rangeB))/2)<=GAME.support.adjacentBoundaryRatio;if(laneDiff>0&&!boundarySupport)continue;const err=(t-ev.time)*1000,j=judgmentFor(err);if(!j)continue;if(regrabbed&&err< -GAME.judgement.perfect)continue;const priority=inputPriority(laneDiff,spanOf(item.note),Math.abs(laneFloat-(rangeA+rangeB)/2),err);possibles.push({item,ev,j,priority,laneDiff,err})}}
    possibles.sort((a,b)=>a.priority-b.priority);if(possibles.length){const best=possibles[0];resolveEvent(best.item,best.ev,best.j);return}
  }
  function showSkill(note){playSfx('skill');const ordered=game.skillOrder;const idx=ordered.findIndex(n=>n.id===note.id)+1;const num=Math.max(1,idx);$('skill-line').textContent=`${num}人目 · SKILL`; $('skill-name').textContent='仮スキル Lv1';$('skill-description').innerHTML='仮スキルなので<br>音ゲーに何も変化はない。';$('skill-quote').textContent=`${num}人目のスキルだよ！\nこれはなんも発動しないよ。`;const callout=$('skill-callout');callout.classList.remove('visible');requestAnimationFrame(()=>callout.classList.add('visible'));clearTimeout(showSkill.timer);showSkill.timer=setTimeout(()=>$('skill-callout').classList.remove('visible'),GAME.skillDuration)}
  function noteSprite(type,ww,rem=0){
    if(!game._sprites)game._sprites=new Map();
    const key=type+'|'+Math.round(ww)+'|'+rem;let c=game._sprites.get(key);if(c)return c;
    c=document.createElement('canvas');c.width=Math.max(2,Math.round(ww)+24);c.height=76;const x=c.getContext('2d'),color=COLORS[type];
    x.shadowColor=color;x.shadowBlur=12;x.globalAlpha=.88;x.fillStyle=color;x.fillRect(12,12,ww,52);
    x.shadowBlur=0;x.globalAlpha=1;x.strokeStyle=color;x.lineWidth=2;x.strokeRect(12,12,ww,52);
    const grad=x.createLinearGradient(0,12,0,64);grad.addColorStop(0,'rgba(255,255,255,.28)');grad.addColorStop(.5,'rgba(255,255,255,0)');grad.addColorStop(1,'rgba(0,0,0,.18)');x.fillStyle=grad;x.fillRect(12,12,ww,52);
    if(rem>1){x.strokeStyle='rgba(7,19,32,.8)';x.lineWidth=2;x.beginPath();for(let i=1;i<rem;i++){const sx=12+ww*i/rem;x.moveTo(sx,12);x.lineTo(sx,64)}x.stroke()}
    if(game._sprites.size>64)game._sprites.clear();game._sprites.set(key,c);return c;
  }
  function renderGameFrame(t){if(!game)return;const field=$('playfield'),layer=$('note-layer');
    if(!game._canvas){game._canvas=document.createElement('canvas');game._canvas.className='note-canvas';layer.replaceChildren(game._canvas)}
    const cw=field.clientWidth,ch=field.clientHeight;
    if(game._geomAt!==cw+'x'+ch){game._geom={h:ch,w:cw,judgementY:ch-GEOM.lineBottom-(window.matchMedia('(max-width:900px), (max-height:500px) and (pointer:coarse)').matches?104:0)};game._geomAt=cw+'x'+ch;
      const dpr=Math.min(devicePixelRatio||1,1.5);game._canvas.width=Math.round(cw*dpr);game._canvas.height=Math.round(ch*dpr);game._canvas.style.width=cw+'px';game._canvas.style.height=ch+'px';game._dpr=dpr}
    const {h,w,judgementY}=game._geom,ctx=game._canvas.getContext('2d');
    ctx.setTransform(game._dpr,0,0,game._dpr,0,0);ctx.clearRect(0,0,w,h);
    const nowBeat=game.startSec+t>=0?secondsToBeat(game.startSec+t):game.startBeat+t/(60/tempoAt(game.startBeat));
    const global=globalSpeedFactor()*($('perspective-toggle')?.checked!==false?1.5:1);
    const nowScroll=scrollCoordinate(nowBeat),px=GAME.baseScrollPixelsPerSecond*global;
    if(!game._barBeats){game._barBeats=[];let b=0,g=0;while(b<=game.endBeat+16&&g++<2000){game._barBeats.push(b);const m=meterAt(b),len=meterBeats(m);const nm=chart.meters.find(e=>e.beat>b+1e-4&&e.beat<b+len-1e-4);b=nm?nm.beat:b+len}}
    ctx.strokeStyle='rgba(239,217,255,.18)';ctx.lineWidth=1;ctx.beginPath();
    if(!game._barScrolls)game._barScrolls=game._barBeats.map(b=>scrollCoordinate(b));for(const bs of game._barScrolls){const y=judgementY-(bs-nowScroll)*px;if(y>=-40&&y<=h+20){ctx.moveTo(0,y);ctx.lineTo(w,y)}}
    ctx.stroke();
    const laneW=w/6;
    for(const item of game.notes){if(item.removed)continue;const n=item.note;if(n.type==='offbeat'&&item.offbeatPassed)continue;
      if(item._scroll==null){item._scroll=scrollCoordinate(n.beat);item._scrollEnd=isLongType(n.type)?scrollCoordinate(n.beat+n.duration):item._scroll}
      const x=n.lane*laneW+4,ww=(isSpanType(n.type)?(n.span||2):1)*laneW-8,color=COLORS[n.type];
      const passed=isWaltzType(n.type)&&nowBeat>=n.beat;
      const y=passed?judgementY:judgementY-(item._scroll-nowScroll)*px;
      if(isLongType(n.type)){const yEnd=judgementY-(item._scrollEnd-nowScroll)*px;
        if(Math.max(y,yEnd)<-40||Math.min(y,yEnd)>h+30)continue;
        ctx.globalAlpha=.55;ctx.fillStyle=color;ctx.fillRect(x,Math.min(y,yEnd),ww,Math.abs(y-yEnd));ctx.globalAlpha=1;
        const sp=noteSprite(n.type,ww);ctx.drawImage(sp,x-12,y-38);ctx.drawImage(sp,x-12,yEnd-38);continue}
      if(y<-40||y>h+22)continue;
      const rem=isWaltzType(n.type)?Math.max(1,item.events.filter(e=>e.kind==='press'&&e.status==='pending').length):0;
      ctx.drawImage(noteSprite(n.type,ww,rem),x-12,y-38);
    }
    ctx.globalAlpha=1;
    const nowMs=performance.now();if(!game._hudAt||nowMs-game._hudAt>100){game._hudAt=nowMs;updateGameHud()}
  }
  function updateGameHud(){if(!game)return;$('life-fill').style.width=`${game.life}%`;$('life-number').textContent=Math.round(game.life);$('game-score').textContent=String(game.score).padStart(7,'0');const tech=game.judged?Math.min(100,game.techPoints/game.judged*100):100;$('game-tech').textContent=`${tech.toFixed(2)}%`;$('game-combo').textContent=game.combo;$('judgement').textContent=performance.now()-game.judgementAt<650?game.lastJudgement:'';const rank=game.judged===game.total&&game.perfect===game.total?'P':(GAME.ranks.find(x=>tech/100>=x.min&&x.rank!=='P')?.rank||'F');$('game-rank').textContent=rank;$('combo-rank').textContent=game.judged?(game.bad===0?(game.perfect===game.judged?'P':'S'):game.maxCombo?`${Math.round(game.maxCombo/game.total*100)}%`:'—'):'—';const progress=game.cycleSec?clamp(currentGameTime(performance.now())/game.cycleSec,0,1):0;$('game-progress').style.width=`${progress*100}%`;$('game-song-time').textContent=`${secondsToText(progress*game.cycleSec)} / ${secondsToText(game.cycleSec)}`}
  function pauseGame(){if(!game||game.phase==='paused'||game.phase==='result')return;game.pauseAt=performance.now();game.phaseBeforePause=game.phase==='resuming'?'playing':game.phase;if(game.phase==='playing')game.elapsed=currentGameTime(game.pauseAt);if(game.phase==='countin')game.countInRemaining=Math.max(0,game.countInEnd-game.pauseAt);game.phase='paused';clearHeldInput(false);stopMusicSource();stopScheduledSfx();unscheduleFutureOffbeatSounds(game,game.elapsed);if(tutorial){tutorial.nextTickBeat=null;tutorial.lastTickBeat=null}$('resume-countdown')?.classList.add('hidden');$('pause-dialog').classList.remove('hidden')}
  // タブを隠したら自動で一時休演する（時計・猶予が環境依存に進んで大量BADになるのを防ぐ）
  function handleVisibilityChange(hidden){
    if(hidden){if(game&&game.phase!=='paused'&&game.phase!=='result')pauseGame();else if(!document.body.classList.contains('play-only'))saveProject()}
  }
  function resumeGame(){if(!game||game.phase!=='paused')return;ensureSfxContext()?.resume?.().catch(()=>{});$('pause-dialog').classList.add('hidden');if(game.phaseBeforePause==='countin'){game.countInEnd=performance.now()+(game.countInRemaining||3000);game.phase='countin';gameRaf=requestAnimationFrame(updateGame);return}game.phase='resuming';const cd=$('resume-countdown');let n=3;cd.textContent=n;cd.classList.remove('hidden');const tick=async()=>{if(!game||game.phase!=='resuming'){cd.classList.add('hidden');return}n--;if(n>0){cd.textContent=n;setTimeout(tick,1000);return}await ensureAudioRunning();if(!game||game.phase!=='resuming'){cd.classList.add('hidden');return}cd.classList.add('hidden');game.phase='playing';syncHoldingFromHeld();game.phaseAt=performance.now();game.elapsedBase=game.elapsed;game.useCtxClock=!tutorial&&useCtxClockForMusic();if(game.useCtxClock)game.musicFallback=false;game.clockCtxStart=game.useCtxClock?ensureSfxContext().currentTime+0.03:null;game.musicStarted=false;scheduleGameMusic();gameRaf=requestAnimationFrame(updateGame)};setTimeout(tick,1000);renderGameFrame(game.elapsed)}
  function finishGame(aborted,lifeFailed=false){if(aborted)gameStartToken++;if(!game)return;cancelAnimationFrame(gameRaf);const g=game;stopMusicSource();stopScheduledSfx();if(tutorial&&!aborted){tutorialSectionDone();return}if(aborted){stopTutorialTimer();clearHeldInput(false);game=null;document.body.classList.remove('game-open');$('game-overlay').classList.add('hidden');$('pause-dialog').classList.add('hidden');$('countin-layer').classList.add('hidden');return}
    const accuracy=g.total?g.techPoints/g.total:0,fullCombo=g.bad===0&&g.successes===g.total,fullPerfect=fullCombo&&g.perfect===g.total,rank=fullPerfect?'P':(GAME.ranks.find(x=>accuracy>=x.min&&x.rank!=='P')?.rank||'F'),cleared=!lifeFailed&&g.life>0&&accuracy>=GAME.life.clearAccuracy&&g.successes>=Math.ceil(g.total*GAME.life.clearMinimumShare);
    g.phase='result';$('result-title').textContent=cleared?'公演成功':'公演失敗';$('result-eyebrow').textContent=cleared?'PERFORMANCE CLEAR':'PERFORMANCE FAILED';$('result-rank').textContent=fullPerfect?'P':rank;$('result-score').textContent=String(g.score).padStart(7,'0');$('result-tech').textContent=`${(accuracy*100).toFixed(2)}%`;$('result-combo').textContent=String(g.maxCombo);$('result-perfect').textContent=`${g.perfect} / ${g.great} / ${g.ok} / ${g.bad}`;const comboRatio=g.total?g.maxCombo/g.total:0;const comboRank=fullPerfect?'P':fullCombo?'S':(GAME.ranks.find(x=>comboRatio>=x.min&&x.rank!=='P')?.rank||'F');const scoreRatio=g.total?g.score/(g.total*GAME.score.perfect):0;const scoreRank=fullPerfect?'P':(GAME.ranks.find(x=>scoreRatio>=x.min&&x.rank!=='P')?.rank||'F');$('result-score-rank').textContent=scoreRank;$('result-tech-rank').textContent=rank;$('result-combo-rank').textContent=comboRank;$('combo-rank').textContent=fullPerfect?'P':fullCombo?'S':'—';$('countin-layer').classList.add('hidden');$('pause-dialog').classList.add('hidden');$('result-dialog').classList.remove('hidden');try{if(cleared&&!g.auto&&!tutorial&&document.body.classList.contains('play-only')){const recs=JSON.parse(localStorage.getItem('hdt-records')||'{}');const key=recordKeyFor(chart.metadata,playChartIsUser||chart.hdtSource==='user'||chart._hdtSource==='user');const oldKey=key.replace('Doll Theater','Doll Theat'+'re');const prevBest=Math.max(recs[key]?.score||0,recs[oldKey]?.score||0);if(g.score>prevBest){recs[key]={score:g.score,rank:fullPerfect?'P':rank,tech:+(accuracy*100).toFixed(2),combo:g.maxCombo};localStorage.setItem('hdt-records',JSON.stringify(recs))}}}catch{}
  }
  function requestPause(){if(game?.phase==='paused')resumeGame();else pauseGame()}





  /* ---- 仮音声ファイル（同じファイル名へ差し替え可能） ---- */
  const SFX_FILES = {
    tap: 'assets/sfx/tap.wav',
    'long-start': 'assets/sfx/long-start.wav',
    'long-end': 'assets/sfx/long-end.wav',
    offbeat: 'assets/sfx/offbeat.wav',
    skill: 'assets/sfx/skill.wav',
    'calibration-zun': 'assets/sfx/calibration-zun.wav',
    'calibration-tan': 'assets/sfx/calibration-tan.wav',
    metronome: 'assets/sfx/metronome.wav',
    ui: 'assets/sfx/ui.wav'
  };
  const sfxBuffers = new Map();
  let sfxContext = null, sfxGain = null, sfxPreloadStarted = false, sfxPreloadPromise = null; const sfxLastAt = new Map(), sfxLastScheduledAt = new Map();
  function ensureSfxContext() {
    if (!sfxContext) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      sfxContext = new AC();
      sfxGain = sfxContext.createGain();
      sfxGain.connect(sfxContext.destination);
      // iOSの'interrupted'（着信・経路変更等）から戻ったら起こし直す
      sfxContext.onstatechange = () => {
        if (sfxContext.state !== 'running' && sfxContext.state !== 'closed' && (game || editPlaying)) {
          sfxContext.resume().catch(() => {});
        }
      };
    }
    if (sfxContext.state !== 'running' && sfxContext.state !== 'closed') sfxContext.resume().catch(() => {});
    return sfxContext;
  }
  // resume()を呼ぶだけでなく、実際にrunningになるまで待つ（タイムアウト付き）。
  // iOSではresumeが拒否／保留されることがあり、そのままctx時計を使うとcurrentTimeが凍ってゲームが止まる
  async function ensureAudioRunning(timeoutMs = 700) {
    const ctx = ensureSfxContext();
    if (!ctx) return false;
    if (ctx.state === 'running') return true;
    try {
      await Promise.race([
        ctx.resume(),
        new Promise(resolve => setTimeout(resolve, timeoutMs))
      ]);
    } catch {}
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return ctx.state === 'running';
  }
  function preloadSfx() {
    const ctx = ensureSfxContext();
    if (!ctx) return Promise.resolve();
    if (sfxPreloadStarted) return sfxPreloadPromise || Promise.resolve();
    sfxPreloadStarted = true;
    sfxPreloadPromise = Promise.allSettled(Object.entries(SFX_FILES).map(([name, src]) =>
      fetch(src).then(r => { if (!r.ok) throw new Error(src + ' ' + r.status); return r.arrayBuffer(); })
        .then(buf => ctx.decodeAudioData(buf))
        .then(decoded => sfxBuffers.set(name, decoded))));
    return sfxPreloadPromise;
  }
  function playSfx(name,whenCtx=null) {
    const ctx = ensureSfxContext();
    const buffer = sfxBuffers.get(name);
    if (!ctx || !buffer) { preloadSfx(); return null; }
    if (whenCtx==null) {
      const nowMs = performance.now(); if (nowMs - (sfxLastAt.get(name) || -999) < 35) return null; sfxLastAt.set(name, nowMs);
    } else {
      // 同じ音が同時発音で重なって大きくなりすぎないよう、スケジュール時刻でも35ms以内の重複を省く
      if (Math.abs(whenCtx - (sfxLastScheduledAt.get(name) ?? -999)) < 0.035) return null;
      sfxLastScheduledAt.set(name, whenCtx);
    }
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = name.startsWith('calibration') ? 0.9 : clamp(Number($('sfx-volume')?.value ?? 55) / 100, 0, 1);
      source.connect(gain); gain.connect(sfxGain);
      if (whenCtx!=null) {
        scheduledSfxSources.add(source);
        source.onended = () => scheduledSfxSources.delete(source);
        source.start(Math.max(whenCtx, ctx.currentTime));
      } else source.start();
      return source;
    } catch { return null; }
  }
  /* ---- 設定の保存 ---- */
  function loadSettings() {
    try {
      const raw = localStorage.getItem('hakoniwa-chart-settings');
      if (!raw) return;
      const s = JSON.parse(raw);
      if (Number.isFinite(s.noteSpeed)) $('global-speed').value = clamp(Math.round(s.noteSpeed), -40, 40); else if (s.speedDefaultVersion>=3&&Number.isFinite(s.globalSpeed)) $('global-speed').value = clamp(Math.round(s.globalSpeed), -40, 40); else $('global-speed').value=0;
      if (Number.isFinite(s.audioOffset)) $('audio-offset').value = clamp(Math.round(s.audioOffset), -500, 500);
      if (typeof s.autoplay === 'boolean') $('autoplay-pref').checked = s.autoplay;
      if (typeof s.perspective === 'boolean' && $('perspective-toggle')) $('perspective-toggle').checked = s.perspective;
      if(Number.isFinite(s.musicVolume)&&$('music-volume'))$('music-volume').value=clamp(s.musicVolume,0,100);if(Number.isFinite(s.sfxVolume)&&$('sfx-volume'))$('sfx-volume').value=clamp(s.sfxVolume,0,100);applyVolumeSetting();applyPerspectiveSetting();
    } catch {}
  }
  function applyPerspectiveSetting(){
    const on=$('perspective-toggle')?.checked!==false;
    document.querySelector('.playfield-shell')?.classList.toggle('perspective-on',on);
    if($('mobile-perspective'))$('mobile-perspective').textContent=on?'奥行き ON':'奥行き OFF';
    if(game)renderGameFrame(currentGameTime(performance.now()));
  }
  function applyVolumeSetting(){const mv=clamp(Number($('music-volume')?.value??100)/100,0,1),sv=clamp(Number($('sfx-volume')?.value??55),0,100);if($('music-audio'))$('music-audio').volume=mv;if(musicGain&&sfxContext)musicGain.gain.setTargetAtTime(mv,sfxContext.currentTime,0.01);if($('music-volume-value'))$('music-volume-value').textContent=Math.round(mv*100)+'%';if($('sfx-volume-value'))$('sfx-volume-value').textContent=sv+'%'}
  function saveSettings() {
    try {
      const prev=(()=>{try{return JSON.parse(localStorage.getItem('hakoniwa-chart-settings')||'{}')}catch{return{}}})();
      localStorage.setItem('hakoniwa-chart-settings', JSON.stringify({...prev,
        noteSpeed: Number($('global-speed').value), globalSpeed: Number($('global-speed').value), speedDefaultVersion:3,
        audioOffset: Number($('audio-offset').value),
        autoplay: $('autoplay-pref').checked, perspective: $('perspective-toggle')?.checked!==false, musicVolume:Number($('music-volume')?.value??100), sfxVolume:Number($('sfx-volume')?.value??55)
      }));
    } catch {}
  }

  /* ---- コピー／貼り付け／変形 ---- */
  function copySelection() {
    let source = [];
    if (selectedIds.size) source = chart.notes.filter(n => selectedIds.has(n.id));
    else if (getNote(selectedId)) source = [getNote(selectedId)];
    else if (loopRange.a != null && loopRange.b != null && loopRange.b > loopRange.a) {
      source = chart.notes.filter(n => n.beat >= loopRange.a && n.beat < loopRange.b);
    }
    if (!source.length) { showToast('コピーするノーツを選ぶか、A/B範囲を設定してください。'); return; }
    const origin = Math.min(...source.map(n => n.beat));
    clipboard = source.map(n => ({ ...clone(n), beat: n.beat - origin }));
    showToast(`${clipboard.length}個のノーツをコピーしました。`);
  }
  function pasteClipboard() {
    if (!clipboard.length) { showToast('コピーされたノーツがありません。'); return; }
    const pasted = clipboard.map(n => ({ ...clone(n), id: uid(), beat: snapBeat(cursorBeat) + n.beat }));
    if(chart.notes.filter(n=>n.type==='skill').length+pasted.filter(n=>n.type==='skill').length>6){showToast('スキルノーツは6個までです。');return}commit(() => chart.notes.push(...pasted));
    selectedId = pasted[0]?.id || null;
    renderInspector();
    showToast(`${pasted.length}個のノーツを貼り付けました。`);
  }
  function duplicateSelected() {
    const n = getNote(selectedId);
    if (!n) { showToast('複製するノーツを選んでください。'); return; }
    const copy = { ...clone(n), id: uid(), beat: snapBeat(n.beat + snap) };
    if(copy.type==='skill'&&chart.notes.filter(n=>n.type==='skill').length>=6){showToast('スキルノーツは6個までです。');return}
    commit(() => chart.notes.push(copy));
    selectedId = copy.id;
    renderInspector();
  }
  function mirrorSelection() {
    const targets = selectedIds.size ? chart.notes.filter(n => selectedIds.has(n.id)) : selectedId ? [getNote(selectedId)].filter(Boolean) : (loopRange.a != null && loopRange.b != null ? chart.notes.filter(n => n.beat >= loopRange.a && n.beat < loopRange.b) : []);
    if (!targets.length) { showToast('反転するノーツを選ぶか、A/B範囲を設定してください。'); return; }
    commit(() => targets.forEach(n => { const sp=spanOf(n);n.lane=clamp(6-(n.lane||0)-sp,0,6-sp);normalizeWideLane(n); }));
    showToast('左右反転しました。');
  }
  function quantizeSelection() {
    const targets = selectedIds.size ? chart.notes.filter(n => selectedIds.has(n.id)) : selectedId ? [getNote(selectedId)].filter(Boolean) : chart.notes;
    commit(() => targets.forEach(n => {
      n.beat = snapBeat(n.beat);
      if (isLongType(n.type)) n.duration = Math.max(0.25, snapBeat(finiteOr(n.duration,1)));
    }));
    showToast('スナップ位置へ揃えました。');
  }
  function nudgeSelected(deltaBeat, deltaLane) {
    const n = getNote(selectedId);
    if (!n) return;
    const candidate = { ...n, beat: Math.max(0, n.beat + deltaBeat), lane: clamp((n.lane||0) + deltaLane, 0, 6-spanOf(n)) };
    commit(() => Object.assign(getNote(n.id), { beat: candidate.beat, lane: candidate.lane }));
  }

  /* ---- 音ズレチェッカー ---- */
  function openCalibration() {
    preloadSfx();
    $('calibration-modal').classList.remove('hidden');
    $('calibration-apply').classList.add('hidden');
    $('calibration-progress-bar').style.width = '0%';
    $('calibration-readout').innerHTML = '<strong>準備ができたら開始</strong><span>8回の「タン」を計測し、極端なズレを除いて中央値を出します。</span>';
  }
  let calibrationSeq = 0;
  function stopCalibration() {
    calibrationSeq++;
    if (!calibration) return;
    calibration.timers.forEach(clearTimeout);
    for (const node of calibration.sources || []) { try { node.onended = null; node.stop(); } catch {} try { node.disconnect(); } catch {} }
    calibration = null;
    cancelAnimationFrame(calibrationRaf);
  }
  async function startCalibration() {
    stopCalibration();
    const seq = calibrationSeq;
    // 効果音を読み込み、AudioContextを起こしてから始める（初回に音が鳴らないまま計測しない）
    await Promise.race([preloadSfx(), new Promise(r => setTimeout(r, 2000))]);
    await ensureAudioRunning();
    if (seq !== calibrationSeq || $('calibration-modal').classList.contains('hidden')) return;
    const interval = 500;
    const ctx = ensureSfxContext();
    const useCtx = !!ctx && ctx.state === 'running' && sfxBuffers.has('calibration-tan');
    // 音はAudioContext時刻へ正確にスケジュールし、入力判定用の目標時刻も同じ基準から作る
    const startCtx = useCtx ? ctx.currentTime + 0.7 : null;
    const startAt = performance.now() + 700;
    const targets = [];
    const timers = [];
    const sources = [];
    calibration = { targets, inputs: [], timers, sources, recommended: null };
    for (let cycle = 0; cycle < GAME.calibration.targetCount; cycle++) {
      for (let pulse = 0; pulse < 4; pulse++) {
        const at = startAt + (cycle * 4 + pulse) * interval;
        if (pulse === 3) targets.push(at);
        if (useCtx) {
          const node = playSfx(pulse === 3 ? 'calibration-tan' : 'calibration-zun', startCtx + (cycle * 4 + pulse) * interval / 1000);
          if (node) sources.push(node);
        }
        timers.push(setTimeout(() => {
          if (!useCtx) playSfx(pulse === 3 ? 'calibration-tan' : 'calibration-zun');
          const done = cycle + (pulse + 1) / 4;
          $('calibration-progress-bar').style.width = `${done / GAME.calibration.targetCount * 100}%`;
          $('calibration-readout').innerHTML = `<strong>${pulse === 3 ? 'タン！' : 'ズン'}</strong><span>${cycle + 1} / ${GAME.calibration.targetCount} 回目</span>`;
        }, Math.max(0, at - performance.now())));
      }
    }
    $('calibration-apply').classList.add('hidden');
    timers.push(setTimeout(finishCalibration, startAt + GAME.calibration.targetCount * 4 * interval - performance.now() + 350));
  }
  function calibrationInput() {
    if (!calibration) return;
    const now = performance.now();
    let best = null, bestAbs = Infinity;
    calibration.used=calibration.used||new Set();let bestIdx=-1;calibration.targets.forEach((target,idx)=>{if(calibration.used.has(idx))return;
      const err = now - target;
      if (Math.abs(err) < bestAbs) { bestAbs = Math.abs(err); best = err; bestIdx=idx; }});
    if (best != null && bestAbs <= GAME.calibration.trimMs) {calibration.used.add(bestIdx);calibration.inputs.push(best);}
  }
  function finishCalibration() {
    if (!calibration) return;
    const inputs = [...calibration.inputs].sort((a, b) => a - b);
    if (inputs.length < 3) {
      $('calibration-readout').innerHTML = '<strong>計測できませんでした</strong><span>「タン！」に合わせて、もう一度試してください。</span>';
      calibration = null;
      return;
    }
    const median = inputs.length % 2
      ? inputs[(inputs.length - 1) / 2]
      : (inputs[inputs.length / 2 - 1] + inputs[inputs.length / 2]) / 2;
    const current = Number($('audio-offset').value);
    const recommended = clamp(Math.round(finiteOr(current,0) - median), -500, 500);
    calibration.recommended = recommended;
    $('calibration-progress-bar').style.width = '100%';
    $('calibration-readout').innerHTML = `<strong>あなたに最適な音ズレ設定は ${recommended} ms</strong><span>${inputs.length}回分から算出しました。現在の設定は ${current} ms です。</span>`;
    $('calibration-apply').classList.remove('hidden');
  }

  /* ---- ゲーム入力 ---- */
  const heldKeys = new Set();
  const heldPointers = new Map();
  // ポーズ／フォーカス外れ／終了時に、押下状態とロングの holding を残さない。
  // プレイ中のフォーカス外れは早離し扱い（猶予内に押し直せば継続）、ポーズ中は再開後の押し直しで掴み直せる。
  function clearHeldInput(releaseLongs) {
    heldKeys.clear();
    heldPointers.clear();
    if (!game) return;
    for (const item of game.notes) {
      item.holders?.clear();
      if (!item.holding) continue;
      item.holding = false;
      if (releaseLongs && game.phase === 'playing') {
        const ev = item.events.find(e => e.kind === 'release' && e.status === 'pending');
        if (ev) { item.releaseEvent = ev; item.releaseGraceUntil = currentGameTime(performance.now()) + GAME.support.longReleaseGraceMs / 1000; }
      }
    }
  }
  function syncHoldingFromHeld() {
    if (!game) return;
    const lanes = new Set([...heldKeys].map(k => KEYS.indexOf(k)).filter(l => l >= 0));
    for (const p of heldPointers.values()) lanes.add(p?.lane??p);
    const heldIds=[...[...heldKeys].map(k=>['k'+k,KEYS.indexOf(k)]),...[...heldPointers.entries()].map(([id,p])=>['p'+id,p?.lane??p])];
    if (!lanes.size) return;
    const t = currentGameTime(performance.now());
    for (const item of game.notes) {
      if (item.removed || item.holding || !isLongType(item.note.type)) continue;
      const rel = item.events.find(e => e.kind === 'release' && e.status === 'pending');
      const press = item.events.find(e => e.kind === 'press');
      const [a, b] = noteLaneRange(item.note);
      if (rel && press && press.status !== 'pending' && press.result !== 'BAD' && t <= rel.time + GAME.judgement.bad / 1000 && [...lanes].some(l => l >= a && l <= b)) { item.holding = true; item.holders=new Set(heldIds.filter(([,l])=>l>=a&&l<=b).map(([id])=>id)); }
    }
  }
  // レーン位置の矩形はキャッシュする（pointermoveのたびにレイアウトを強制すると複数指の処理が遅れる）
  let laneRect=null, laneRectAt=0, laneRectKey='', laneBounds=null;
  // 奥行き表示では判定ライン位置の見た目のレーン幅が playfield 全体の bounding rect より狭い。
  // rect を6等分すると境界がずれるため、判定ライン上の両端を投影して入力境界にする。
  function projectedLaneBounds(g){
    const dy=g.judgementY-g.fieldHeight; // transform-origin(50% 100%)からの縦距離（負）
    const th=g.rotateXDeg*Math.PI/180;
    const z=dy*Math.sin(th);
    const scale=g.perspective/(g.perspective-z);
    const originX=g.fieldOffsetLeft+g.fieldWidth/2;
    const projectX=localX=>{
      const shellX=g.fieldOffsetLeft+localX;
      return g.shellLeft+g.perspectiveOriginX+(shellX-g.perspectiveOriginX)*scale;
    };
    const left=projectX(0), right=projectX(g.fieldWidth);
    return {left,width:right-left,scale};
  }
  function laneFloatAt(clientX,bounds){
    const ratio=clamp((clientX-bounds.left)/bounds.width,0,0.999999);
    return {lane:Math.floor(ratio*6),laneFloat:ratio*6-0.5};
  }
  function laneFromClientX(clientX) {
    const now=performance.now();
    const vv=window.visualViewport;
    const key=vv?`${vv.width}x${vv.height}@${vv.offsetLeft},${vv.offsetTop}`:`${window.innerWidth}x${window.innerHeight}@${window.scrollX},${window.scrollY}`;
    const perspectiveOn=$('perspective-toggle')?.checked!==false;
    if(!laneRect||!laneRect.width||now-laneRectAt>1000||key!==laneRectKey||laneBounds?.perspectiveOn!==perspectiveOn){
      const field=$('playfield');
      laneRect=field.getBoundingClientRect();laneRectAt=now;laneRectKey=key;
      laneBounds={left:laneRect.left,width:laneRect.width,perspectiveOn};
      if(perspectiveOn){
        try{
          const shell=field.parentElement;
          const shellRect=shell.getBoundingClientRect();
          const shellStyle=getComputedStyle(shell);
          const fieldStyle=getComputedStyle(field);
          const perspective=parseFloat(shellStyle.perspective);
          const originParts=String(shellStyle.perspectiveOrigin||'').split(/\s+/).map(parseFloat);
          let rotateXDeg=64;
          const m=fieldStyle.transform;
          if(m&&m!=='none'&&typeof DOMMatrixReadOnly!=='undefined'){
            const dm=new DOMMatrixReadOnly(m);
            rotateXDeg=Math.atan2(dm.m32,dm.m22)*180/Math.PI;
          }
          const mobile=window.matchMedia?.('(max-width:900px), (max-height:500px) and (pointer:coarse)').matches;
          if(Number.isFinite(perspective)&&perspective>0&&field.offsetWidth>0&&field.offsetHeight>0){
            laneBounds={...projectedLaneBounds({
              shellLeft:shellRect.left,
              perspective,
              perspectiveOriginX:Number.isFinite(originParts[0])?originParts[0]:shellRect.width/2,
              perspectiveOriginY:Number.isFinite(originParts[1])?originParts[1]:shellRect.height*0.86,
              fieldOffsetLeft:field.offsetLeft,fieldOffsetTop:field.offsetTop,
              fieldWidth:field.offsetWidth,fieldHeight:field.offsetHeight,
              judgementY:field.offsetHeight-GEOM.lineBottom-(mobile?104:0),
              rotateXDeg
            }),perspectiveOn};
          }
        }catch{/* 投影計算に失敗したら rect 6等分へ戻す */}
      }
    }
    // 余白はクランプで端レーンになる
    return laneFloatAt(clientX,laneBounds);
  }
  // カウントイン／再開カウントダウン中もタッチを保持として記録し、開始時にロングを掴めるようにする（キーボードと同等）
  function gamePointerDown(e,field){
    if (!game || game.auto) return false;
    if (!['playing','countin','resuming','paused'].includes(game.phase)) return false;
    if (e.target?.closest?.('button,input,select,a')) return false;
    e.preventDefault?.();
    try { field?.setPointerCapture?.(e.pointerId); } catch {}
    const { lane, laneFloat } = laneFromClientX(e.clientX);
    heldPointers.set(e.pointerId, { lane, downLane: lane, lanes: new Set([lane]) });
    if (game.phase === 'playing') playInput(lane, 'touch', 'down', laneFloat, e.timeStamp, { sourceId: 'p'+e.pointerId });
    return true;
  }
  function bindGameInput() {
    // レーン左右の余白も、判定ラインより下も入力範囲にする（laneFromClientXのクランプで端レーン扱い、Y座標は見ない）。
    // フッター／HUD等の装飾が下部を覆っても取りこぼさないよう、オーバーレイではなく
    // window のキャプチャ段階で受ける。ゲーム中でなければ gamePointerDown が何もしない。
    const field = $('game-overlay') || q('.game-stage') || $('playfield');
    const invalidate=()=>{laneRect=null;laneBounds=null};
    window.addEventListener('resize',invalidate);
    window.addEventListener('orientationchange',invalidate);
    window.addEventListener('scroll',invalidate,{passive:true});
    window.visualViewport?.addEventListener?.('resize',invalidate);
    window.visualViewport?.addEventListener?.('scroll',invalidate);
    window.addEventListener('pointerdown', e => gamePointerDown(e,field), true);
    window.addEventListener('pointermove', e => {
      const held = heldPointers.get(e.pointerId);
      if (!held) return;
      const { lane } = laneFromClientX(e.clientX);
      if (lane !== held.lane) { held.lane = lane; held.lanes.add(lane); }
    }, true);
    const release = phase => e => {
      const held = heldPointers.get(e.pointerId);
      if (!held) return;
      heldPointers.delete(e.pointerId);
      playInput(held.lane, 'touch', phase, held.lane, e.timeStamp, { lanes: [...new Set([held.downLane, held.lane])], sourceId: 'p'+e.pointerId });
    };
    window.addEventListener('pointerup', release('up'), true);
    window.addEventListener('pointercancel', release('cancel'), true);
    // iOSで2本指ジェスチャ（ピンチ等）に取られてpointercancel／入力消失にならないよう、
    // プレイ中は画面全体でタッチの既定動作を止める（ボタン類は除く）。
    // 結果・一時休演ダイアログのスクロールを殺さないよう、対象フェーズを絞る。
    const blockTouch = e => {
      if (!game || !['playing','countin','resuming'].includes(game.phase)) return;
      if (e.target.closest?.('button,input,select,a')) return;
      e.preventDefault();
    };
    window.addEventListener('touchstart', blockTouch, { passive: false, capture: true });
    window.addEventListener('touchmove', blockTouch, { passive: false, capture: true });
    window.addEventListener('gesturestart', e => { if (game && ['playing','countin','resuming'].includes(game.phase)) e.preventDefault(); });
  }

  /* ---- エディタ補助UI ---- */
  let followPlayhead = true;
  let metronomeOn = false;
  let lastMetronomeBeat = -1;
  let lastEditorSfxBeat = null;const editorSfxScheduled=new Set();
  function addEditorExtras() {
    const strip = q('.toolstrip');
    const extras = document.createElement('div');
    extras.className = 'tool-group extra-tools';
    extras.innerHTML = `
      <button class="small-button" id="duplicate-btn" title="選択ノーツを複製">複製</button>
      <button class="small-button" id="mirror-btn" title="選択またはA/B範囲を左右反転">反転</button>
      <button class="small-button" id="quantize-btn" title="スナップ位置へ揃える">整列</button>
      <label class="check-row mini-check"><input id="follow-toggle" type="checkbox" checked> 追従</label>
      <label class="check-row mini-check"><input id="metronome-toggle" type="checkbox"> メトロノーム</label>`;
    strip.append(extras);
    $('duplicate-btn').addEventListener('click', duplicateSelected);
    $('mirror-btn').addEventListener('click', mirrorSelection);
    $('quantize-btn').addEventListener('click', quantizeSelection);
    $('follow-toggle').addEventListener('change', e => { followPlayhead = e.target.checked; });
    $('metronome-toggle').addEventListener('change', e => { metronomeOn = e.target.checked; lastMetronomeBeat = -1; });

    const left = q('.left-panel');
    const section = document.createElement('section');
    section.className = 'panel-section compact-section';
    section.innerHTML = `
      <div class="section-head"><h2>プロジェクト</h2><span class="mini-tag">FILE</span></div>
      <label class="field">譜面の長さ（拍）<input id="duration-beats" type="number" min="16" step="4" value="64"></label>
      <button class="button quiet full-button" id="new-chart">新規譜面</button>`;
    left.append(section);
    $('duration-beats').addEventListener('change', e => {
      const v = Number(e.target.value);
      if (e.target.value.trim() === '' || !Number.isFinite(v)) { e.target.value = chart.durationBeats; return; }
      commit(() => { chart.durationBeats = clamp(v, 16, 100000); });
    });
    $('new-chart').addEventListener('click', () => {
      if (!confirm('現在の譜面を閉じて、新規譜面を作りますか？')) return;
      // エディタ再生・テストプレイ・開始待ちを全部止めてから差し替える
      if (editPlaying) editorPause();
      editStartToken++;
      if (game) finishGame(true); else gameStartToken++;
      clearHeldInput(false);
      chart = { format:'hakoniwa-chart', version:1, metadata:{title:'無題の譜面',artist:'',difficulty:'NORMAL',level:1,chartAuthor:''},
        initial:{bpm:120,numerator:4,denominator:4}, tempos:[], meters:[], speeds:[], durationBeats:64, notes:[] };
      if (media.audioUrl) URL.revokeObjectURL(media.audioUrl);
      media = { audioBlob:null, audioUrl:null, audioName:'', coverData:null, coverName:'', audioDuration:0 };
      bumpMediaRev(); failedCoverSrc = null; playChartIsUser = false;
      waveform=null; selectedId = null; selectedIds.clear(); cursorBeat = 0; undoStack = []; redoStack = [];
      loopRange = { a:null, b:null, enabled:false };
      stopMusicSource(); stopScheduledSfx(); musicBuffer=null; musicBufferPromise=null; musicDecodeFailed=false;
      $('music-audio').pause(); $('music-audio').removeAttribute('src');
      renderAll(); saveProject();
    });
  }
  function syncDurationField() {
    const el = $('duration-beats');
    if (el && document.activeElement !== el) el.value = chart.durationBeats;
  }


  /* ---- ショートカット設定 ---- */
  const SHORTCUT_ACTIONS = [
    ['play','再生 / 停止',' '],['undo','元に戻す','ctrl+z'],['redo','やり直す','ctrl+y'],
    ['copy','コピー','ctrl+c'],['paste','貼り付け','ctrl+v'],['delete','削除','delete'],
    ['save','保存','ctrl+s'],['export','JSONを書き出す','ctrl+e'],
    ['testPlay','テストプレイ','f5'],['testAuto','オートプレイ','f6'],
    ['loopIn','ループ開始を設定','i'],['loopOut','ループ終了を設定','o'],['loopToggle','ループ切替','l'],
    ['snapCycle','スナップ切替','q'],['zoomIn','表示を拡大','+'],['zoomOut','表示を縮小','-'],
    ['toolTap','タップツール','1'],['toolLong','ロングツール','2'],['toolWide','ワイドツール','3'],
    ['toolOffbeat','オフビートツール','4'],['toolWaltz','ワルツツール','5'],['toolSkill','スキルツール','6'],['toolWideWaltz','ワイドワルツツール','7'],['toolWideLong','ワイドロングツール','8'],['toolSelect','選択ツール','v']
  ];
  let keyBindings = Object.fromEntries(SHORTCUT_ACTIONS.map(([id,,key])=>[id,key]));
  let listeningShortcut = null;
  function loadKeyBindings(){
    try{const raw=localStorage.getItem('hakoniwa-chart-keybindings');if(raw)keyBindings={...keyBindings,...JSON.parse(raw)}}catch{}
  }
  function saveKeyBindings(){
    try{localStorage.setItem('hakoniwa-chart-keybindings',JSON.stringify(keyBindings))}catch{}
  }
  function comboFromEvent(e){
    const parts=[];
    if(e.ctrlKey||e.metaKey)parts.push('ctrl');
    if(e.altKey)parts.push('alt');
    if(e.shiftKey&&e.key.length>1)parts.push('shift');
    parts.push(e.key.toLowerCase());
    return parts.join('+');
  }
  function keyLabel(combo){
    if(combo==='+')return '+';return combo.split('+').map(x=>x===' '?'Space':x==='plus'?'+':x==='ctrl'?'Ctrl':x==='alt'?'Alt':x==='shift'?'Shift':x.length===1?x.toUpperCase():x[0].toUpperCase()+x.slice(1)).join(' + ');
  }
  function renderShortcutSettings(){
    const list=$('shortcut-list');list.replaceChildren();
    for(const [id,label] of SHORTCUT_ACTIONS){
      const row=document.createElement('div');row.className='shortcut-row';
      const name=document.createElement('span');name.textContent=label;
      const btn=document.createElement('button');btn.type='button';btn.className='shortcut-key'+(listeningShortcut===id?' listening':'');
      btn.textContent=listeningShortcut===id?'キーを入力…':keyLabel(keyBindings[id]);
      btn.addEventListener('click',()=>{listeningShortcut=id;renderShortcutSettings()});
      row.append(name,btn);list.append(row);
    }
  }
  function runShortcutAction(action){
    if(isPlayOnly()||game)return false;
    const tools={toolTap:'tap',toolLong:'long',toolWide:'wide',toolOffbeat:'offbeat',toolWaltz:'waltz',toolSkill:'skill',toolWideWaltz:'wide-waltz',toolWideLong:'wide-long',toolSelect:'select'};
    if(tools[action]){tool=tools[action];qa('.tool-button').forEach(b=>b.classList.toggle('active',b.dataset.tool===tool));return true}
    switch(action){
      case 'play':editorPlay(cursorBeat);return true;
      case 'undo':undo();return true;
      case 'redo':redo();return true;
      case 'copy':copySelection();return true;
      case 'paste':pasteClipboard();return true;
      case 'delete':deleteSelected();return true;
      case 'save':saveProject();showToast('自動保存しました。');return true;
      case 'export':exportJson();return true;
      case 'testPlay':startGame({startBeat:cursorBeat,auto:false});return true;
      case 'testAuto':startGame({startBeat:cursorBeat,auto:true});return true;
      case 'loopIn':loopRange.a=snapBeat(cursorBeat);updateTransportReadout();return true;
      case 'loopOut':loopRange.b=snapBeat(cursorBeat);updateTransportReadout();return true;
      case 'loopToggle':$('loop-toggle').click();return true;
      case 'snapCycle':{const sel=$('snap-select');sel.selectedIndex=(sel.selectedIndex+1)%sel.options.length;snap=Number(sel.value);showToast(`スナップ ${sel.options[sel.selectedIndex].textContent}`);return true}
      case 'zoomIn':pxPerBeat=clamp(pxPerBeat*1.2,14,160);drawTimeline();return true;
      case 'zoomOut':pxPerBeat=clamp(pxPerBeat/1.2,14,160);drawTimeline();return true;
    }
    return false;
  }

  /* ---- 全体のイベント接続 ---- */
  function bindEvents() {
    qa('.tool-button').forEach(btn => btn.addEventListener('click', () => {
      tool = btn.dataset.tool;
      qa('.tool-button').forEach(b => b.classList.toggle('active', b === btn));
    }));
    $('snap-select').addEventListener('change', e => { snap = Number(e.target.value); drawTimeline(); });
    $('zoom-select').addEventListener('change', e => { pxPerBeat = Number(e.target.value); drawTimeline(); });
    $('timeline').addEventListener('pointerdown', timelinePointerDown);
    $('timeline').addEventListener('pointermove', timelinePointerMove);
    $('timeline').addEventListener('pointerup', timelinePointerUp);
    $('timeline').addEventListener('contextmenu', timelineContextMenu);
    $('timeline-wrap').addEventListener('wheel', e => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        pxPerBeat = clamp(pxPerBeat * (e.deltaY < 0 ? 1.12 : 0.89), 14, 160);
        drawTimeline();
      } else {
        $('timeline-wrap').scrollLeft += (Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY);
      }
    }, { passive:false });

    $('undo-btn').addEventListener('click', undo);
    $('redo-btn').addEventListener('click', redo);
    $('copy-btn').addEventListener('click', copySelection);
    $('paste-btn').addEventListener('click', pasteClipboard);
    $('delete-btn').addEventListener('click', deleteSelected);
    $('import-json').addEventListener('click', () => $('json-file').click());
    $('json-file').addEventListener('change', e => { if (e.target.files[0]) importJsonFile(e.target.files[0]); e.target.value=''; });
    $('export-json').addEventListener('click', exportJson);
    $('brand-home')?.addEventListener('click',()=>$('back-dialog').classList.remove('hidden'));
    $('back-yes')?.addEventListener('click',()=>{location.href='index.html'});
    $('back-stay')?.addEventListener('click',()=>$('back-dialog').classList.add('hidden'));
    $('back-export')?.addEventListener('click',async()=>{await exportJson();$('back-dialog').classList.add('hidden')});

    $('meta-title').addEventListener('input', e => { chart.metadata.title = e.target.value; $('top-title').textContent = e.target.value || '無題の譜面'; setDirty(); });
    $('meta-artist').addEventListener('input', e => { chart.metadata.artist = e.target.value; setDirty(); });
    $('meta-chart-author')?.addEventListener('input', e => { chart.metadata.chartAuthor = e.target.value; setDirty(); });
    $('meta-difficulty').addEventListener('change', e => { chart.metadata.difficulty = e.target.value; setDirty(); });
    $('meta-level')?.addEventListener('change', e => { chart.metadata.level = clamp(Math.round(Number(e.target.value)||1),1,30); setDirty(); });
    $('cover-pick').addEventListener('click', () => $('cover-file').click());
    $('cover-file').addEventListener('change', async e => {
      const file = e.target.files[0]; if (!file) return;
      media.coverName=file.name;bumpMediaRev();failedCoverSrc=null;try{const bmp=await createImageBitmap(file);const scale=Math.min(1,512/Math.max(bmp.width,bmp.height));const c=document.createElement('canvas');c.width=Math.round(bmp.width*scale);c.height=Math.round(bmp.height*scale);c.getContext('2d').drawImage(bmp,0,0,c.width,c.height);media.coverData=c.toDataURL('image/jpeg',0.82)}catch{media.coverData=await readFileData(file)}
      updateMetadataUI(); saveProject(); e.target.value='';
    });
    $('audio-pick').addEventListener('click', e => { e.preventDefault(); $('audio-file').click(); });
    $('audio-file').addEventListener('change', e => {
      const file = e.target.files[0]; if (!file) return;
      attachAudio(file, file.name, true); e.target.value='';
    });
    $('initial-bpm').addEventListener('change', e => {
      const raw = Number(e.target.value);
      if (!Number.isFinite(raw) || raw < 20 || raw > 400) { showToast('BPMは20〜400で入力してください。'); updateMetadataUI(); return; }
      commit(() => { chart.initial.bpm = raw; });
    });
    $('initial-meter').addEventListener('change', e => {
      const m = parseMeter(e.target.value);
      if (!m) { showToast('拍子を「4/4」の形で入力してください。'); updateMetadataUI(); return; }
      commit(() => { chart.initial.numerator = m.numerator; chart.initial.denominator = m.denominator; });
    });
    $('add-tempo').addEventListener('click', () => openEventModal('tempo'));
    $('add-meter').addEventListener('click', () => openEventModal('meter'));
    $('add-speed').addEventListener('click', () => openEventModal('speed'));
    qa('[data-close]').forEach(btn => btn.addEventListener('click', () => {
      $(btn.dataset.close).classList.add('hidden');
      if (btn.dataset.close === 'calibration-modal') stopCalibration();
    }));

    $('edit-play').addEventListener('click', () => editorPlay(cursorBeat));
    $('to-start').addEventListener('click', () => { cursorBeat = 0; setCursorSeconds(0); $('timeline-wrap').scrollLeft = 0; });
    $('seek-slider').addEventListener('input', e => setCursorSeconds(Number(e.target.value)));
    $('set-loop-in').addEventListener('click', () => { loopRange.a = snapBeat(cursorBeat); updateTransportReadout(); showToast(`ループ開始 ${loopRange.a}拍`); });
    $('set-loop-out').addEventListener('click', () => { loopRange.b = snapBeat(cursorBeat); updateTransportReadout(); showToast(`ループ終了 ${loopRange.b}拍`); });
    $('loop-toggle').addEventListener('click', () => {
      if (loopRange.a == null || loopRange.b == null || loopRange.b <= loopRange.a) { showToast('AとBの範囲を設定してください。'); return; }
      loopRange.enabled = !loopRange.enabled; updateTransportReadout();
    });

    $('global-speed').addEventListener('input', () => { updateMetadataUI(); saveSettings(); });
    $('audio-offset').addEventListener('input', () => { updateMetadataUI(); saveSettings(); });
    $('autoplay-pref').addEventListener('change', saveSettings);
    $('perspective-toggle')?.addEventListener('change', () => { applyPerspectiveSetting(); saveSettings(); });
    $('mobile-perspective')?.addEventListener('click', () => { const t=$('perspective-toggle'); if(t){t.checked=!t.checked;applyPerspectiveSetting();saveSettings()} });
    $('calibration-open').addEventListener('click', openCalibration);
    $('shortcuts-open').addEventListener('click',()=>{listeningShortcut=null;renderShortcutSettings();$('shortcuts-modal').classList.remove('hidden')});
    $('shortcuts-reset').addEventListener('click',()=>{keyBindings=Object.fromEntries(SHORTCUT_ACTIONS.map(([id,,key])=>[id,key]));saveKeyBindings();renderShortcutSettings()});
    $('calibration-start').addEventListener('click', startCalibration);
    $('calibration-apply').addEventListener('click', () => {
      if (calibration?.recommended == null) return;
      $('audio-offset').value = calibration.recommended;
      updateMetadataUI(); saveSettings();
      $('calibration-modal').classList.add('hidden');
      stopCalibration();
      showToast(`音声オフセットを ${$('audio-offset').value} ms に設定しました。`);
    });
    $('calibration-modal').addEventListener('pointerdown', e => {
      if (calibration && !e.target.closest('button')) calibrationInput();
    });

    const autoPref = () => $('autoplay-pref').checked;
    $('play-from-start').addEventListener('click', () => startGame({ startBeat:0, auto:autoPref() }));
    $('play-from-cursor').addEventListener('click', () => startGame({ startBeat:cursorBeat, auto:autoPref() }));
    $('test-play').addEventListener('click', () => startGame({ startBeat:cursorBeat, auto:false }));
    $('mobile-play')?.addEventListener('click', () => startGame({ startBeat:0, auto:false }));
    $('mobile-auto')?.addEventListener('click', () => startGame({ startBeat:0, auto:true }));
    $('mobile-import')?.addEventListener('click', () => $('json-file').click());
    $('mobile-export')?.addEventListener('click', exportJson);
    $('mobile-calibration')?.addEventListener('click', openCalibration);
    $('mobile-shortcuts')?.addEventListener('click', () => $('shortcuts-open').click());
    $('test-auto').addEventListener('click', () => startGame({ startBeat:cursorBeat, auto:true }));
    $('test-loop').addEventListener('click', () => {
      if (loopRange.a == null || loopRange.b == null || loopRange.b <= loopRange.a) { showToast('AとBの範囲を設定してください。'); return; }
      startGame({ startBeat:loopRange.a, auto:autoPref(), loop:true });
    });
    $('pause-game').addEventListener('click', requestPause);
    $('resume-game').addEventListener('click', resumeGame);$('pause-settings')?.addEventListener('click',()=>$('pause-volume')?.classList.toggle('hidden'));['music-volume','sfx-volume'].forEach(id=>$(id)?.addEventListener('input',()=>{applyVolumeSetting();saveSettings()}));
    $('restart-game').addEventListener('click', () => { if(tutorial){startTutorialSection(tutorial.index,tutorial.phase);return} const g = game; if (g) startGame({ startBeat:g.startBeat, auto:g.auto, loop:g.loop }); });
    $('leave-game').addEventListener('click', () => { stopTutorialTimer(); if(document.body.classList.contains('play-only')){location.href='index.html?screen=select';return} finishGame(true); });
    $('result-back').addEventListener('click', () => { stopTutorialTimer(); if(document.body.classList.contains('play-only')){location.href='index.html?screen=select';return} finishGame(true); });
    $('result-retry').addEventListener('click', () => { if(tutorial){tutorial.index=0;showTutorialTransition('チュートリアル（お手本）',()=>startTutorialSection(0,'demo'),TUTORIAL_SECTIONS[0].caption,COLORS[TUTORIAL_SECTIONS[0].type]);return} const g = game; if (g) startGame({ startBeat:g.startBeat, auto:g.auto, loop:g.loop }); });

    window.addEventListener('pagehide',()=>{if(document.body.classList.contains('play-only')||globalThis.location?.pathname.endsWith('play.html'))return;clearTimeout(dirtyTimer);saveProject()});window.addEventListener('blur',()=>clearHeldInput(true));document.addEventListener?.('visibilitychange',()=>handleVisibilityChange(document.hidden));window.addEventListener('resize', () => { drawTimeline(); if (game) renderGameFrame(currentGameTime(performance.now())); });
    $('game-overlay').addEventListener('contextmenu', e => e.preventDefault());
    $('game-overlay').addEventListener('selectstart', e => e.preventDefault());
    $('playfield').addEventListener('touchstart', e => e.preventDefault(), {passive:false});
    $('playfield').addEventListener('touchmove', e => e.preventDefault(), {passive:false});
    // どのジェスチャでも、止まっているAudioContextを起こす（iOS interrupted/suspended対策）
    const wakeAudio=()=>{if(sfxContext&&sfxContext.state!=='running'&&sfxContext.state!=='closed')sfxContext.resume().catch(()=>{})};
    window.addEventListener('pointerdown',wakeAudio,true);
    window.addEventListener('touchend',wakeAudio,true);
    window.addEventListener('keydown',wakeAudio,true);
    document.addEventListener?.('visibilitychange',()=>{if(!document.hidden)wakeAudio()});
    window.addEventListener('keydown', e=>{if(listeningShortcut&&!isPlayOnly()){e.preventDefault();e.stopPropagation();if(e.key!=='Escape'){keyBindings[listeningShortcut]=comboFromEvent(e);saveKeyBindings()}listeningShortcut=null;renderShortcutSettings();return}onKeyDown(e)});
    window.addEventListener('keyup', onKeyUp);
    bindGameInput();
  }

  function onKeyDown(e) {
    const key = e.key.toLowerCase();
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
    if (calibration && !isPlayOnly() && (key === 'g' || key === 'h')) { e.preventDefault(); if (!e.repeat) calibrationInput(); return; }
    if (game && game.phase !== 'result') {
      if (key === ' ') e.preventDefault();
      if (key === 'escape') { e.preventDefault(); requestPause(); return; }
      const lane = KEYS.indexOf(key);
      if (lane >= 0 && !e.repeat && !heldKeys.has(key)) {
        e.preventDefault(); heldKeys.add(key); playInput(lane, 'key', 'down', lane, e.timeStamp, { sourceId: 'k'+key });
      }
      return;
    }
    // プレイ専用（開始前・説明カード・リザルト含む）とゲーム表示中はエディタのショートカットを無効化。
    // Space等が隠れたエディタの再生（音だけ鳴る）を起こさないよう、既定動作も止める。
    if (isPlayOnly() || game) { if (key === ' ' && !typing) e.preventDefault(); return; }
    if (typing) return;
    const combo=comboFromEvent(e);
    const action=Object.keys(keyBindings).find(id=>keyBindings[id]===combo);
    if(action){e.preventDefault();runShortcutAction(action);return}
    if(key==='backspace'){e.preventDefault();deleteSelected();return}
    if (key === 'arrowleft') { e.preventDefault(); selectedId ? nudgeSelected(-snap, 0) : (cursorBeat = Math.max(0, cursorBeat - snap), updateTransportReadout(), drawTimeline()); }
    if (key === 'arrowright') { e.preventDefault(); selectedId ? nudgeSelected(snap, 0) : (cursorBeat += snap, updateTransportReadout(), drawTimeline()); }
    if (key === 'arrowup') { e.preventDefault(); nudgeSelected(0, -1); }
    if (key === 'arrowdown') { e.preventDefault(); nudgeSelected(0, 1); }
  }
  function onKeyUp(e) {
    const key = e.key.toLowerCase();
    const lane = KEYS.indexOf(key);
    if (lane < 0) return;
    heldKeys.delete(key);
    if (game) playInput(lane, 'key', 'up', lane, e.timeStamp, { sourceId: 'k'+key });
  }

  /* エディタ再生中の追従とメトロノーム */
  const originalUpdateEditorPlay = updateEditorPlay;
  updateEditorPlay = function(now) {
    const beforeBeat=cursorBeat;
    originalUpdateEditorPlay(now);
    if (!editPlaying) return;
    if(lastEditorSfxBeat==null)lastEditorSfxBeat=beforeBeat-0.0001;if(cursorBeat<lastEditorSfxBeat)lastEditorSfxBeat=(loopRange.a??cursorBeat)-0.0001;
    for(const n of chart.notes){
      const events=isLongType(n.type)?[[n.beat,'long-start'],[n.beat+n.duration,'long-end']]
        :n.type==='offbeat'?[[n.beat,'offbeat'],[n.beat+.5,'tap']]
        :n.type==='waltz'?[[n.beat,'tap'],[n.beat+1/3,'tap'],[n.beat+2/3,'tap']]:n.type==='wide-waltz'?[[n.beat,'tap'],[n.beat+2/3,'tap'],[n.beat+4/3,'tap']]
        :n.type==='skill'?[[n.beat,'skill']]:[[n.beat,'tap']];
      for(const [beat,sfx] of events){const key=n.id+':'+beat+':'+sfx;if(beat>lastEditorSfxBeat&&beat<=cursorBeat+0.25&&!editorSfxScheduled.has(key)){editorSfxScheduled.add(key);
        if(editCtxStartedAt!=null&&sfxContext){playSfx(sfx,editCtxStartedAt+(beatToSeconds(beat)-editStartOffset))}
        else{const delay=Math.max(0,(beatToSeconds(beat)-beatToSeconds(cursorBeat))*1000);const id=setTimeout(()=>{editorSfxTimers.delete(id);editorSfxScheduled.delete(key);if(editPlaying)playSfx(sfx)},delay);editorSfxTimers.add(id)}}}
    }
    lastEditorSfxBeat=cursorBeat;
    if (followPlayhead) {
      const wrap = $('timeline-wrap');
      const x = GEOM.ruler + cursorBeat * pxPerBeat;
      if (x < wrap.scrollLeft + GEOM.ruler + 40 || x > wrap.scrollLeft + wrap.clientWidth - 120) {
        wrap.scrollLeft = Math.max(0, x - wrap.clientWidth * 0.35);
      }
    }
    if (metronomeOn) {
      const beat = Math.floor(cursorBeat);
      if (beat !== lastMetronomeBeat) { lastMetronomeBeat = beat; playSfx('metronome'); }
    }
    syncDurationField();
  };

  /* テスト用に内部計算を公開する */
  window.__hakoniwaTest = {
    beatToSeconds, secondsToBeat, buildRuntimeNotes, validateChart, musicPositionAt, musicSchedulePlan, recordKeyFor, inputPriority, inputAgeMs, playInput, updateJudgements, heldPointers, heldKeys, projectedLaneBounds, laneFloatAt, laneFromClientX, offbeatSoundGameTime, scheduleOffbeatSounds, finalizePendingEvents, resetGameCycle, handleVisibilityChange, gamePointerDown, syncHoldingFromHeld, tutorialBeatGameTime, setGameForTest:g=>{game=g}, getGameForTest:()=>game,
    getChart: () => clone(chart),
    setChart: data => { chart = validateChart(data); renderAll(); },
    GAME
  };


  /* ---- チュートリアル：1種類ごとに お手本（オート）→ 実践 ---- */
  // 各種類5個連続。実践で3個以上成功したら次へ、成功が3個未満（失敗3個以上）ならもう一回
  const TUTORIAL_LANES=[1,4,2,3,1];
  // ノーツは整数拍に置き、種類ごとに間隔を空ける（裏拍に寄せない）
  function tutorialNotes(spacing,extra={}){return [0,1,2,3,4].map(i=>({beat:2+i*spacing,lane:TUTORIAL_LANES[i],...(typeof extra==='function'?extra(i):extra)}))}
  const TUTORIAL_SECTIONS=[
    {type:'tap',caption:'青いノーツは、判定ラインに来たらタップ',notes:tutorialNotes(2),end:12},
    {type:'wide',caption:'水色は幅が広い。どこを押してもOK',notes:tutorialNotes(2,i=>({lane:i%2?0:1,span:i%2?3:4})),end:12},
    {type:'long',caption:'押したら離さず、終わりのノーツで離す',notes:tutorialNotes(4,{duration:2}),end:21},
    {type:'wide-long',caption:'広いロング。どこか押して、終わりで離す',notes:tutorialNotes(4,i=>({lane:i%2?2:1,span:i%2?3:4,duration:2})),end:21},
    {type:'offbeat',caption:'音が鳴ったら、その裏拍でタップ。通過した瞬間は押さない',notes:tutorialNotes(2),end:12},
    {type:'waltz',caption:'3つに分かれたノーツ。タタタッと3回押す',notes:tutorialNotes(3),end:16},
    {type:'wide-waltz',caption:'広いワルツ。タッタッタッと3回押す',notes:tutorialNotes(4,{lane:2,span:2}),end:21},
    {type:'skill',caption:'黄色はスキル。押すとスキルが発動する',notes:tutorialNotes(2),end:12}
  ];
  // セクションごとに長さが違うので、開始拍を積み上げる
  TUTORIAL_SECTIONS.forEach((sec,i)=>{sec.start=i===0?0:TUTORIAL_SECTIONS[i-1].start+TUTORIAL_SECTIONS[i-1].end+1});
  const TUTORIAL_NEED=3;
  // ノーツ単位の成功数：そのノーツの判定が全部PERFECT/GREAT/OKなら成功
  // （ロングは押す・離す両方、ワルツ系は3回全部OK以上で成功）
  function tutorialNoteSuccesses(g){
    if(!g)return 0;let n=0;
    for(const item of g.notes){
      const evs=item.events.filter(e=>!e.skipped);
      if(!evs.length||!evs.every(e=>e.status!=='pending'))continue;
      const ok=evs.filter(e=>e.result==='PERFECT'||e.result==='GREAT'||e.result==='OK').length;
      if(ok===evs.length)n++;
    }
    return n;
  }
  function makeTutorialChart(){
    const notes=[];
    TUTORIAL_SECTIONS.forEach(sec=>{for(const n of sec.notes)notes.push({id:uid(),type:sec.type,...n,beat:sec.start+n.beat})});
    return {format:'hakoniwa-chart',version:1,metadata:{title:'チュートリアル',artist:'Hakoniwa Doll Theater',difficulty:'EASY',level:1,chartAuthor:''},initial:{bpm:100,numerator:4,denominator:4},tempos:[],meters:[],speeds:[],durationBeats:TUTORIAL_SECTIONS[TUTORIAL_SECTIONS.length-1].start+TUTORIAL_SECTIONS[TUTORIAL_SECTIONS.length-1].end+1,notes};
  }
  function tutorialCaptionEl(){
    let el=$('tutorial-caption');
    if(!el){el=document.createElement('div');el.id='tutorial-caption';
      el.style.display='none';
      el.innerHTML='<div id="tutorial-caption-phase"></div><div id="tutorial-caption-text"></div><div id="tutorial-caption-progress"></div>';
      $('game-overlay').appendChild(el);}
    return el;
  }
  function setTutorialCaption(){
    const el=tutorialCaptionEl();
    if(!tutorial||!game||game.phase==='result'){el.style.display='none';return}
    const sec=TUTORIAL_SECTIONS[tutorial.index];
    el.style.display='block';el.style.borderColor=COLORS[sec.type]||'#d7b985';
    $('tutorial-caption-phase').textContent=tutorial.phase==='demo'?'お手本 · 見てて':'やってみよう';
    $('tutorial-caption-text').textContent=sec.caption;
    const prog=$('tutorial-caption-progress');if(prog)prog.textContent=tutorial.phase==='practice'?('成功 '+tutorialNoteSuccesses(game)+'/'+TUTORIAL_NEED):'';
  }
  // 説明はタッチするまで進まない
  function showTutorialTransition(heading,next,caption='',color='#d7b985'){
    let el=$('tutorial-transition');
    if(!el){el=document.createElement('div');el.id='tutorial-transition';
      el.style.cssText='position:fixed;inset:0;z-index:98;display:grid;place-items:center;background:rgba(13,11,18,.88);color:#f2e5cf;font-family:serif;text-align:center;cursor:pointer;padding:20px;box-sizing:border-box';
      document.body.appendChild(el);}
    el.innerHTML='<div style="max-width:min(640px,92vw);padding:30px 36px;border:2px solid '+color+';border-radius:18px;background:rgba(20,16,28,.92);box-shadow:0 18px 60px rgba(0,0,0,.55)">'
      +'<div style="font-size:clamp(24px,5vw,38px);margin-bottom:12px">'+heading+'</div>'
      +(caption?'<div style="font-size:clamp(17px,3.6vw,24px);line-height:1.6;color:#efe3c8;margin-bottom:18px">'+caption+'</div>':'')
      +'<div style="font-size:14px;color:#cbb98f;letter-spacing:.25em">タッチ／キーで進む</div></div>';
    el.style.display='grid';
    let went=false;const go=async()=>{if(went)return;went=true;el.removeEventListener('pointerup',go);window.removeEventListener('keydown',key,true);preloadSfx();await ensureAudioRunning();el.style.display='none';next()};
    const key=e=>{if(e.repeat)return;if(e.key==='Enter'||e.key===' '||'dfghjk'.includes(e.key.toLowerCase())){e.preventDefault();e.stopPropagation();go()}};
    el.addEventListener('pointerup',go);window.addEventListener('keydown',key,true);
  }
  function stopTutorialTimer(){if(tutorial?.timer){clearInterval(tutorial.timer);tutorial.timer=null}if(tutorial){tutorial.lastTickBeat=null;tutorial.nextTickBeat=null}}
  // チュートリアルの拍音も AudioContext 時刻へ事前スケジュールする（50msタイマーの遅れをなくす）
  function tutorialBeatGameTime(beat,startSec){return beatToSeconds(beat)-startSec}
  function startTutorialTimer(){
    stopTutorialTimer();
    tutorial.timer=setInterval(()=>{
      setTutorialCaption();
      if(!tutorial||(tutorial.phase!=='demo'&&tutorial.phase!=='practice')||!game||game.phase!=='playing'){if(tutorial){tutorial.lastTickBeat=null;tutorial.nextTickBeat=null}return}
      const t=currentGameTime(performance.now());
      if(t<0)return;
      const beatFloat=secondsToBeat(game.startSec+t);
      const ctx=sfxContext;
      if(ctx&&ctx.state==='running'&&sfxBuffers.has('metronome')){
        if(tutorial.nextTickBeat==null)tutorial.nextTickBeat=Math.ceil(beatFloat-1e-6);
        // 0.35秒先までの拍を正確な時刻に予約する
        while(tutorialBeatGameTime(tutorial.nextTickBeat,game.startSec)<=t+0.35){
          const whenGame=tutorialBeatGameTime(tutorial.nextTickBeat,game.startSec);
          if(whenGame>=t-0.05)playSfx('metronome',ctx.currentTime+Math.max(0,whenGame-t));
          tutorial.nextTickBeat++;
        }
        tutorial.lastTickBeat=Math.floor(beatFloat);
      }else{
        const beat=Math.floor(beatFloat);
        if(tutorial.lastTickBeat===null){tutorial.lastTickBeat=beat;return}
        if(beat>tutorial.lastTickBeat){tutorial.lastTickBeat=beat;playSfx('metronome')}
      }
    },25);
  }
  let tutorialSectionSeq=0;
  async function startTutorialSection(index,phase){
    const seq=++tutorialSectionSeq;
    tutorial.index=index;tutorial.phase=phase;tutorial.lastTickBeat=null;
    $('result-dialog').classList.add('hidden');$('pause-dialog').classList.add('hidden');
    const sec=TUTORIAL_SECTIONS[index];
    // startGameは非同期で、途中で旧ゲームをfinishGame(true)してタイマーを止める。
    // タイマーと字幕は開始完了後に張り直さないと、ポーズ→やり直しで拍音と成功表示が死ぬ。
    await startGame({startBeat:sec.start,endBeat:sec.start+sec.end,auto:phase==='demo',countInMs:700,leadInSeconds:0.9});
    if(seq!==tutorialSectionSeq||!tutorial||!game)return;
    startTutorialTimer();
    setTutorialCaption();
  }
  function tutorialSectionDone(){
    const sec=TUTORIAL_SECTIONS[tutorial.index];
    // 成功はノーツ単位で数える（5個中3個以上で次へ）
    const sectionSuccesses=tutorialNoteSuccesses(game);
    stopTutorialTimer();
    game=null;setTutorialCaption();
    if(tutorial.phase==='demo'){
      showTutorialTransition('今度はやってみよう',()=>startTutorialSection(tutorial.index,'practice'),sec.caption,COLORS[sec.type]);
    }else if(sectionSuccesses<TUTORIAL_NEED){
      // ライフでの失敗はないが、成功が3個未満（失敗3個以上）なら同じ種類の実践をもう一回
      showTutorialTransition('もう一回やってみよう',()=>startTutorialSection(tutorial.index,'practice'),'5個中3個成功で次へ進めるよ。'+sec.caption,COLORS[sec.type]);
    }else if(tutorial.index<TUTORIAL_SECTIONS.length-1){
      const next=TUTORIAL_SECTIONS[tutorial.index+1];
      showTutorialTransition('つぎのノーツ（お手本）',()=>startTutorialSection(tutorial.index+1,'demo'),next.caption,COLORS[next.type]);
    }else{
      // 最後の実践が終わったら通常のリザルト（記録は保存しない）
      tutorial.phase='done';
      showTutorialTransition('おつかれさま',()=>{
        document.body.classList.add('game-open');$('game-overlay').classList.remove('hidden');
        $('countin-layer').classList.add('hidden');$('pause-dialog').classList.add('hidden');
        $('result-title').textContent='チュートリアル完了';$('result-eyebrow').textContent='TUTORIAL';
        $('result-rank').textContent='◇';$('result-score').textContent='-------';$('result-tech').textContent='--.--%';
        $('result-combo').textContent='-';$('result-perfect').textContent='- / - / - / -';
        $('result-score-rank').textContent='-';$('result-tech-rank').textContent='-';$('result-combo-rank').textContent='-';
        $('result-dialog').classList.remove('hidden');
      });
    }
  }
  function startTutorial(){
    chart=validateChart(makeTutorialChart());
    stopMusicSource();musicBuffer=null;musicBufferPromise=null;musicDecodeFailed=false;
    media={audioBlob:null,audioUrl:null,audioName:'',coverData:null,coverName:'',audioDuration:0};
    tutorial={index:0,phase:'demo',lastTickBeat:null};
    document.body.classList.add('play-only');
    const lifeWrap=document.querySelector('.life-wrap');if(lifeWrap)lifeWrap.style.visibility='hidden';
    setTimeout(()=>{try{window.scrollTo(0,90)}catch{}},60);
    $('leave-game').textContent='曲選択へ戻る';$('result-back').textContent='曲選択へ戻る';
    updateMetadataUI();renderAll();
    // 最初も説明をタッチで進める（iOSの音声許可も兼ねる）
    showTutorialTransition('チュートリアル（お手本）',()=>startTutorialSection(0,'demo'),'1種類ずつ、お手本を見てからやってみよう。'+TUTORIAL_SECTIONS[0].caption,COLORS[TUTORIAL_SECTIONS[0].type]);
    // 拍の音タイマーはセクション中だけ startTutorialSection で開始し、終了時に止める
  }

  function showPlayLoadError(message) {
    document.body.classList.add('play-only');
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;inset:0;z-index:99;display:grid;place-items:center;background:#0d0b11f2;color:#f2e5cf;font-family:serif;text-align:center;cursor:pointer;padding:20px;box-sizing:border-box';
    const box = document.createElement('div');
    const title = document.createElement('div');
    title.style.cssText = 'font-size:22px;margin-bottom:12px';
    title.textContent = message;
    const sub = document.createElement('div');
    sub.style.cssText = 'font-size:14px;color:#cbb98f';
    sub.textContent = 'タッチ／キーで曲選択へ戻る';
    box.append(title, sub);
    el.appendChild(box);
    document.body.appendChild(el);
    const back = () => { location.href = 'index.html?screen=select'; };
    el.addEventListener('pointerup', back, { once: true });
    window.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') { e.preventDefault(); back(); } }, { once: true });
  }

  async function init() {
    loadSettings();
    loadKeyBindings();
    addEditorExtras();
    bindEvents();
    const params={get:k=>typeof location!=='undefined'?new URLSearchParams(location.search).get(k):null};
    if(params.get('tutorial')==='1'){startTutorial();return}
    const isPlayPage=(globalThis.location?.pathname||'').endsWith('play.html');
    if(isPlayPage||params.get('play')==='1'){
      // play.html直接アクセス・受け渡し譜面なし／壊れている場合は空白にせず曲選択へ戻す
      let parsed=null;
      try{
        if(params.get('play')!=='1')throw new Error('missing play param');
        const raw=sessionStorage.getItem('hdt-play-chart');
        if(!raw)throw new Error('missing hdt-play-chart');
        parsed=JSON.parse(raw);
        chart=validateChart(parsed);
      }catch(e){
        console.error(e);
        location.replace('index.html?screen=select');
        return;
      }
      const md=parsed.media||{};
      // beta側フラグ: 譜面コピーの hdtSource:'user'|'official' と sessionStorage 'hdt-play-source'
      let sessionSource=null;
      try{sessionSource=sessionStorage.getItem('hdt-play-source')}catch{}
      playChartIsUser=parsed.hdtSource==='user'||sessionSource==='user'||parsed._hdtSource==='user'||parsed.source==='user'||parsed.metadata?.hdtSource==='user'||parsed.metadata?._hdtSource==='user'||parsed.metadata?.source==='user'||parsed.metadata?.userSong===true||parsed.userSong===true;
      if(playChartIsUser)chart.hdtSource='user';else delete chart.hdtSource;
      media={audioBlob:null,audioUrl:null,audioName:md.audioName||'',coverData:null,coverName:md.coverFile?String(md.coverFile).split('/').pop():'',audioDuration:Number(md.audioDuration)||0};
      failedCoverSrc=null;
      const audioSrc=md.audioData||md.audioFile;
      if(audioSrc){
        try{
          const resp=await fetch(audioSrc);
          if(!resp.ok||(resp.headers.get('content-type')||'').includes('text/html'))throw new Error('audio fetch failed: '+resp.status);
          const blob=await resp.blob();
          if(!blob.size)throw new Error('audio fetch empty');
          await attachAudio(blob,md.audioName||'music',false);
        }catch(e){
          console.error(e);
          showPlayLoadError('音声ファイルが見つかりませんでした');
          return;
        }
      }
      const coverSrc=md.coverData||md.coverFile;
      if(coverSrc){
        if(String(coverSrc).startsWith('data:'))media.coverData=coverSrc;
        else{
          try{
            const resp=await fetch(coverSrc);
            if(!resp.ok||(resp.headers.get('content-type')||'').includes('text/html'))throw new Error('cover fetch failed: '+resp.status);
            const blob=await resp.blob();
            if(!blob.size)throw new Error('cover fetch empty');
            media.coverData=URL.createObjectURL(blob);
          }catch(e){
            // ジャケットが無くてもプレイは続けられる（グラデーション背景にフォールバック）
            console.warn(e);
            media.coverData=null;
          }
        }
      }
      updateMetadataUI();renderAll();document.body.classList.add('play-only');
      setTimeout(()=>{try{window.scrollTo(0,90)}catch{}},60);
      $('leave-game').textContent='曲選択へ戻る';$('result-back').textContent='曲選択へ戻る';
      const tap=document.createElement('div');
      tap.className='start-tap-overlay';
      const tapBox=document.createElement('div');
      const tapTitle=document.createElement('div');
      tapTitle.className='start-tap-title';
      tapTitle.textContent=chart.metadata.title||'';
      const tapSub=document.createElement('div');
      tapSub.className='start-tap-sub';
      tapSub.textContent='タッチ／キーで公演開始';
      // スマホ向け：上にスワイプしてブラウザの表示を消す案内（表示はCSSでタッチ端末だけ）
      const swipeHint=document.createElement('div');
      swipeHint.className='start-swipe-hint';
      const swipeArrow=document.createElement('span');
      swipeArrow.className='start-swipe-arrow';
      swipeArrow.setAttribute('aria-hidden','true');
      swipeArrow.append(document.createElement('i'),document.createElement('i'));
      const swipeText=document.createElement('span');
      swipeText.textContent='スマホの方は、上にスワイプして画面上の表示を消してください';
      swipeHint.append(swipeArrow,swipeText);
      tapBox.append(tapTitle,tapSub,swipeHint);
      tap.appendChild(tapBox);
      document.body.appendChild(tap);
      document.documentElement.classList.add('start-overlay-open');
      let tapStarted=false;
      const startFromTap=async()=>{if(tapStarted)return;tapStarted=true;window.removeEventListener('keydown',tapKey,true);preloadSfx();await ensureAudioRunning();document.documentElement.classList.remove('start-overlay-open');tap.remove();if(media.audioUrl){const au=$('music-audio');au.muted=true;au.play().then(()=>{au.pause();au.currentTime=0;au.muted=false}).catch(()=>{au.muted=false})}startGame({})};
      const tapKey=e=>{if(e.repeat)return;if(e.key==='Enter'||e.key===' '||'dfghjk'.includes(e.key.toLowerCase())){e.preventDefault();e.stopPropagation();startFromTap()}};
      // 上スワイプ（ブラウザ表示を消す操作）では開始しない。移動の小さいタッチだけ開始する。
      // スクロールが始まると pointercancel が来るので、その場合も開始しない。
      let tapDown=null;
      tap.addEventListener('pointerdown',e=>{tapDown={id:e.pointerId,x:e.clientX,y:e.clientY}});
      tap.addEventListener('pointercancel',()=>{tapDown=null});
      tap.addEventListener('pointerup',e=>{
        const down=tapDown;tapDown=null;
        if(!down||down.id!==e.pointerId)return;
        const dx=e.clientX-down.x,dy=e.clientY-down.y;
        if(dy<-24||Math.hypot(dx,dy)>24)return; // スワイプ／ドラッグは開始にしない
        startFromTap();
      });
      window.addEventListener('keydown',tapKey,true);
      return;
    }
    const restored = await restoreProject();
    if(params.get('calibration')==='1')openCalibration();
    if (!restored) renderAll();
    syncDurationField();
    updateMetadataUI();
    drawTimeline();
  }
  init();
})();
