import { normalizeLanguageCode } from './language';

export interface AudioCapabilities {
  ec3: boolean;
  ac3: boolean;
  ac4: boolean;
  aac51: boolean;
  opus51: boolean;
  aac: boolean;
  opus: boolean;
  maxChannels: number;
}

export interface HlsAudioTrackInfo {
  index: number;
  name: string;
  lang: string;
  channels: number;
  channelLabel: string;
  codec: string;
  bitrate: number;
  isSurround: boolean;
  supported: boolean;
  active: boolean;
}

const DEFAULT_CAPABILITIES: AudioCapabilities = {
  ec3: false,
  ac3: false,
  ac4: false,
  aac51: false,
  opus51: false,
  aac: true,
  opus: true,
  maxChannels: 2,
};

async function queryDecoding(contentType: string, channels: string): Promise<boolean> {
  const mediaSourceSupports = typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(contentType);
  if (typeof navigator === 'undefined' || !navigator.mediaCapabilities?.decodingInfo) {
    return mediaSourceSupports;
  }
  try {
    const result = await navigator.mediaCapabilities.decodingInfo({
      type: 'media-source',
      audio: {
        contentType,
        channels,
        bitrate: Number(channels) > 2 ? 384000 : 192000,
        samplerate: 48000,
      },
    });
    return Boolean(result.supported || mediaSourceSupports);
  } catch {
    return false;
  }
}

let cachedCapabilities: Promise<AudioCapabilities> | null = null;

export function detectAudioCapabilities(): Promise<AudioCapabilities> {
  if (cachedCapabilities) return cachedCapabilities;

  cachedCapabilities = (async () => {
    if (typeof navigator === 'undefined') return DEFAULT_CAPABILITIES;
    const [ec3_6, ec3_2, ac3_6, ac3_2, ac4_6, aac_6, opus_6, aac_2, opus_2] = await Promise.all([
      queryDecoding('audio/mp4; codecs="ec-3"', '6'),
      queryDecoding('audio/mp4; codecs="ec-3"', '2'),
      queryDecoding('audio/mp4; codecs="ac-3"', '6'),
      queryDecoding('audio/mp4; codecs="ac-3"', '2'),
      queryDecoding('audio/mp4; codecs="ac-4"', '6'),
      queryDecoding('audio/mp4; codecs="mp4a.40.2"', '6'),
      queryDecoding('audio/webm; codecs="opus"', '6'),
      queryDecoding('audio/mp4; codecs="mp4a.40.2"', '2'),
      queryDecoding('audio/webm; codecs="opus"', '2'),
    ]);

    const ec3 = ec3_6 || ec3_2;
    const ac3 = ac3_6 || ac3_2;
    const ac4 = ac4_6;
    const maxChannels = ec3_6 || ac3_6 || ac4_6 || aac_6 || opus_6 ? 6 : 2;

    return {
      ec3,
      ac3,
      ac4,
      aac51: aac_6,
      opus51: opus_6,
      aac: aac_2 || aac_6,
      opus: opus_2 || opus_6,
      maxChannels,
    };
  })();

  return cachedCapabilities;
}

function parseChannelsFromTrack(track: any): number {
  const rawChannels = String(track?.channels || track?.channelsCount || track?.attrs?.CHANNELS || '').trim();
  const numeric = Number.parseInt(rawChannels, 10);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;

  const text = `${track?.name || ''} ${track?.label || ''} ${track?.attrs?.CHANNELS || ''} ${track?.groupId || ''}`;
  if (/7\.1|8ch/i.test(text)) return 8;
  if (/5\.1|6ch|surround|dolby|atmos|dd\+|ddp|ec-?3|ac-?4/i.test(text)) return 6;
  return 2;
}

function parseCodecFromTrack(track: any): string {
  const raw = String(track?.audioCodec || track?.codecs || track?.attrs?.CODECS || '').toLowerCase();
  const label = String(track?.name || track?.label || '').toLowerCase();
  if (/ec-?3|dd\+|eac3/i.test(raw) || /dolby digital plus|dd\+|eac-?3|ec-?3|atmos/i.test(label)) return 'ec-3';
  if (/ac-?3|ac3|dolby digital/i.test(raw) || /ac-?3|ac3|dolby digital/i.test(label)) return 'ac-3';
  if (/ac-?4/i.test(raw) || /ac-?4/i.test(String(track?.name || ''))) return 'ac-4';
  if (/opus/i.test(raw)) return 'opus';
  if (/mp4a|aac/i.test(raw)) return 'mp4a.40.2';
  return raw || 'aac';
}

function isCodecSupported(codec: string, channels: number, caps: AudioCapabilities): boolean {
  if (codec === 'ec-3') return caps.ec3;
  if (codec === 'ac-3') return caps.ac3;
  if (codec === 'ac-4') return caps.ac4;
  if (channels > 2 && codec === 'opus') return caps.opus51 || caps.opus;
  if (channels > 2 && codec === 'mp4a.40.2') return caps.aac51 || caps.aac;
  return true;
}

export function formatAudioCodecLabel(codec: string): string {
  if (codec === 'ec-3') return 'Dolby Digital Plus (E-AC-3)';
  if (codec === 'ac-3') return 'Dolby Digital (AC-3)';
  if (codec === 'ac-4') return 'Dolby AC-4';
  if (codec === 'mp4a.40.2') return 'AAC';
  return codec.toUpperCase();
}

export function formatChannelLabel(channels: number): string {
  if (channels >= 8) return '7.1';
  if (channels >= 6) return '5.1';
  return '2.0';
}

export function normalizeHlsAudioTracks(
  tracks: any[],
  activeTrackIndex: number,
  caps: AudioCapabilities
): HlsAudioTrackInfo[] {
  return (tracks || []).map((track, index) => {
    const channels = parseChannelsFromTrack(track);
    const codec = parseCodecFromTrack(track);
    const supported = isCodecSupported(codec, channels, caps);
    const bitrate = Number(track?.bitrate || track?.attrs?.BANDWIDTH || 0);
    return {
      index,
      name: String(track?.name || track?.label || track?.lang || track?.language || `Track ${index + 1}`),
      lang: String(track?.lang || track?.language || '').toLowerCase(),
      channels,
      channelLabel: formatChannelLabel(channels),
      codec,
      bitrate: Number.isFinite(bitrate) ? bitrate : 0,
      isSurround: channels > 2,
      supported,
      active: index === activeTrackIndex,
    };
  });
}

export function selectOptimalHlsAudioTrack(
  tracks: any[],
  caps: AudioCapabilities,
  preferredLang?: string
): number {
  if (!tracks?.length) return -1;
  const parsed = normalizeHlsAudioTracks(tracks, -1, caps);
  const langTarget = (preferredLang || '').trim().toLowerCase().split('-')[0];

  // English is mandatory for Lumina playback. Never silently choose a
  // non-English or unlabelled track when an English track is unavailable.
  const languageCandidates = langTarget
    ? parsed.filter(track => normalizeLanguageCode(track.lang) === langTarget)
    : parsed;
  if (langTarget && !languageCandidates.length) return -1;
  const candidates = languageCandidates.filter(track => track.supported);
  const pool = candidates.length ? candidates : languageCandidates;

  const sorted = [...pool].sort((a, b) => {
    const aLangMatch = langTarget && a.lang.split('-')[0] === langTarget ? 1 : 0;
    const bLangMatch = langTarget && b.lang.split('-')[0] === langTarget ? 1 : 0;
    if (bLangMatch !== aLangMatch) return bLangMatch - aLangMatch;

    // Prioritize supported multichannel surround, then channel count, then highest bitrate
    if (Number(b.isSurround) !== Number(a.isSurround)) {
      return Number(b.isSurround) - Number(a.isSurround);
    }
    if (b.channels !== a.channels) return b.channels - a.channels;
    return b.bitrate - a.bitrate;
  });

  return sorted[0]?.index ?? -1;
}
