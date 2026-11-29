import type { StreamSource, SubtitleTrack } from '../types';
const str=(v:unknown,d='')=>typeof v==='string'||typeof v==='number'?String(v):d;
function absolute(value:string,base:string){try{return new URL(value,base).toString()}catch{return value}}
export function normalizePayload(payload:{streams:any[];subtitles:any[]},base:string):{streams:StreamSource[];subtitles:SubtitleTrack[]}{
 const streams=payload.streams.map((s:any,i:number)=>({id:str(s?.id??s?.resolveId,'source-'+i),url:absolute(str(s?.url??s?.link??s?.file??s?.src),base),title:str(s?.label??s?.name??s?.provider,'Source '+(i+1)),language:str(s?.langName??s?.language??s?.lang,'Unknown'),quality:str(s?.quality??s?.resolution,'Auto'),mimeType:str(s?.type??s?.mimeType),headers:s?.headers})).filter(s=>/^https?:\\/\\//i.test(s.url));
 const subtitles=payload.subtitles.map((s:any,i:number)=>({id:str(s?.id,'subtitle-'+i),url:absolute(str(s?.url??s?.link??s?.file),base),label:str(s?.label??s?.name??s?.language,'Subtitle '+(i+1)),language:str(s?.language??s?.langName??s?.lang,'Unknown'),format:str(s?.format??s?.type)})).filter(s=>/^https?:\\/\\//i.test(s.url));
 return {streams,subtitles};
}
