/**
 * Fail-closed startup check for usable audio.
 *
 * Browsers do not expose a universal speaker-output meter. We therefore use
 * decoded audio-byte growth when available, or an explicitly exposed enabled
 * audio track plus advancing media time. If the browser exposes no audio
 * evidence, the source is not approved for playback.
 */
export async function waitForDecodedAudio(
  video: HTMLVideoElement,
  hasShakaAudioTrack: () => boolean = () => false,
  timeoutMs = 6000,
): Promise<boolean> {
  const extended = video as HTMLVideoElement & {
    webkitAudioDecodedByteCount?: number;
    mozHasAudio?: boolean;
    audioTracks?: { length: number; [index: number]: { enabled: boolean } };
  };
  const hasDecodedByteCounter = typeof extended.webkitAudioDecodedByteCount === 'number';
  const initialDecodedBytes = Number(extended.webkitAudioDecodedByteCount || 0);
  const initialTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;

  return new Promise(resolve => {
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      window.clearInterval(poll);
      window.clearTimeout(timeout);
      video.removeEventListener('timeupdate', inspect);
      video.removeEventListener('playing', inspect);
      video.removeEventListener('progress', inspect);
      resolve(result);
    };
    const inspect = () => {
      if (video.error || video.muted || video.volume <= 0) {
        finish(false);
        return;
      }

      const decodedBytes = Number(extended.webkitAudioDecodedByteCount || 0);
      const timeAdvanced = video.currentTime > initialTime + 0.35;
      if (hasDecodedByteCounter &&
          (decodedBytes > initialDecodedBytes || (decodedBytes > 0 && timeAdvanced))) {
        finish(true);
        return;
      }

      let nativeTrackEnabled = false;
      try {
        const tracks = extended.audioTracks;
        nativeTrackEnabled = Boolean(tracks?.length && Array.from(
          { length: tracks.length },
          (_, index) => tracks[index]?.enabled === true
        ).some(Boolean));
      } catch { /* Some browsers expose AudioTrackList incompletely. */ }

      const shakaTrackEnabled = hasShakaAudioTrack();
      const browserReportsAudio = extended.mozHasAudio === true;
      if (!hasDecodedByteCounter && timeAdvanced &&
          (nativeTrackEnabled || shakaTrackEnabled || browserReportsAudio)) {
        finish(true);
      }
    };

    const poll = window.setInterval(inspect, 200);
    const timeout = window.setTimeout(() => finish(false), timeoutMs);
    video.addEventListener('timeupdate', inspect);
    video.addEventListener('playing', inspect);
    video.addEventListener('progress', inspect);
    inspect();
  });
}
