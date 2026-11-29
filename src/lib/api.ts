export interface RaceRequest { tmdbId:string; mediaType:'movie'|'tv'; season:number; episode:number; title?:string; year?:string; allowHevc:boolean; startServerIdx:number; }
export interface RaceResults { streams:any[]; subtitles:any[]; }
export async function loadMedia(endpoint:string,body:RaceRequest,signal:AbortSignal):Promise<RaceResults>{
 const response=await fetch(endpoint,{method:'POST',signal,headers:{'Content-Type':'application/json',Accept:'application/x-ndjson'},body:JSON.stringify(body)});
 if(!response.ok)throw new Error('Source service returned HTTP '+response.status);
 const text=await response.text();
 const events=text.split(/\\r?\\n/).map(line=>line.trim()).filter(Boolean).map(line=>{try{return JSON.parse(line)}catch{return null}}).filter(Boolean);
 const streams:any[]=[];const subtitles:any[]=[];
 for(const event of events){const kind=String(event.event??event.type??event.kind??'').toLowerCase();const payload=event.data??event.result??event;
  if(kind==='done'||kind==='complete'||kind==='completed')continue;
  if(kind.includes('subtitle')){const rows=Array.isArray(payload)?payload:(payload.subtitles??payload.captions??payload.results??[]);subtitles.push(...rows);continue;}
  if(kind==='result'||kind===''||kind==='stream'){const rows=Array.isArray(payload.links)?payload.links:(payload.link?[{...payload,url:payload.link}]:[]);for(const row of rows)streams.push({...row,provider:payload.label??payload.provider??row.label??'Source',resolveId:payload.id??row.id});
   if(Array.isArray(payload.subtitles))subtitles.push(...payload.subtitles);
  }
 }
 return {streams,subtitles};
}
