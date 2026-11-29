export type MediaType = 'movie' | 'tv';
export interface StreamSource { id:string; url:string; title:string; language:string; quality:string; mimeType?:string; headers?:Record<string,string>; }
export interface SubtitleTrack { id:string; url:string; label:string; language:string; format?:string; }
