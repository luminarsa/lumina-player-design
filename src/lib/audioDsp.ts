export type AudioProfileId = 'spatial20' | 'studio' | 'headphone' | 'cinema' | 'dialogue';

export interface AudioProfileDefinition {
  id: AudioProfileId;
  label: string;
  shortLabel: string;
  description: string;
}

export const AUDIO_PROFILES: AudioProfileDefinition[] = [
  {
    id: 'spatial20',
    label: '2.0 Spatial (Default)',
    shortLabel: '2.0 Spatial',
    description: 'Wider stereo soundstage with centered dialogue.',
  },
  {
    id: 'studio',
    label: 'Studio Pass-Through',
    shortLabel: 'Studio',
    description: 'No EQ or added effects; uses the cleanest available browser/device audio route.',
  },
  {
    id: 'headphone',
    label: 'Headphone Spatial',
    shortLabel: 'Headphones',
    description: 'Binaural 3D soundstage with clear center dialogue.',
  },
  {
    id: 'cinema',
    label: 'Cinema / TV Enhance',
    shortLabel: 'Cinema',
    description: 'Deep 65Hz warmth, separated mids, crisp 10kHz highs.',
  },
  {
    id: 'dialogue',
    label: 'Clear Dialogue / Night',
    shortLabel: 'Dialogue',
    description: 'Dynamic leveling with 2.5kHz vocal presence boost.',
  },
];

// v3 starts in native browser audio mode; prior saved DSP profiles are not auto-restored.
const STORAGE_KEY = 'lumina_audio_profile_v3';

export function loadSavedAudioProfile(): AudioProfileId {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'spatial20' || saved === 'studio' || saved === 'headphone' || saved === 'cinema' || saved === 'dialogue') {
      return saved;
    }
  } catch {
    // Ignore storage restriction errors
  }
  return 'studio';
}

export function saveAudioProfile(profile: AudioProfileId): void {
  try {
    localStorage.setItem(STORAGE_KEY, profile);
  } catch {
    // Ignore storage restriction errors
  }
}

function createSpatialImpulseResponse(ctx: AudioContext): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * 0.048); // Tight 48ms early-reflection room
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  // Deterministic pseudo-random diffuse taps so spatial room stays smooth and phase-safe
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Early discrete reflections
  const taps = [
    { ms: 6, l: 0.34, r: 0.14 },
    { ms: 11, l: 0.12, r: 0.30 },
    { ms: 17, l: 0.22, r: 0.18 },
    { ms: 24, l: 0.15, r: 0.20 },
  ];
  for (const tap of taps) {
    const idx = Math.min(length - 1, Math.floor((tap.ms / 1000) * sampleRate));
    left[idx] += tap.l;
    right[idx] += tap.r;
  }

  for (let i = Math.floor(sampleRate * 0.008); i < length; i++) {
    const env = Math.exp((-5.5 * i) / length);
    left[i] += (nextRand() * 2 - 1) * env * 0.12;
    right[i] += (nextRand() * 2 - 1) * env * 0.12;
  }

  return buffer;
}

export class AdaptiveAudioDsp {
  private ctx: AudioContext | null = null;
  private video: HTMLVideoElement | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private inputGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private profileGains: Record<AudioProfileId, GainNode> | null = null;
  private currentProfile: AudioProfileId = 'spatial20';
  private nativeFallback = false;
  private directRouteActive = false;
  private dspGraphReady = false;
  private contextStateHandler: (() => void) | null = null;
  private destroyed = false;

  public attach(video: HTMLVideoElement, profile: AudioProfileId): boolean {
    if (this.destroyed) return false;
    this.currentProfile = profile;
    if (this.video === video && this.ctx && this.source) {
      if (this.nativeFallback) {
        this.applyProfileInstant(profile);
        void this.resume();
        return false;
      }
      this.setProfile(profile);
      return true;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;
    let ctx: AudioContext | null = null;
    let source: MediaElementAudioSourceNode | null = null;
    try {
      ctx = new AudioCtx({ latencyHint: 'playback' });
      source = ctx.createMediaElementSource(video);
      // A MediaElementAudioSourceNode permanently captures its video element.
      // Connect a native safety route before building optional DSP effects.
      source.connect(ctx.destination);
      this.ctx = ctx;
      this.video = video;
      this.source = source;
      this.nativeFallback = true;
      void ctx.resume().catch(() => {});
      const inputGain = ctx.createGain();
      inputGain.gain.value = 1.0;
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.08;
      const studioGain = ctx.createGain();
      inputGain.connect(studioGain);
      // Studio keeps a unity-gain route with no EQ, limiter or spatial processing.
      studioGain.connect(ctx.destination);
      const spatial20Gain = ctx.createGain();
      this.buildStereoSpatialGraph(ctx, inputGain, spatial20Gain);
      spatial20Gain.connect(limiter);
      const headphoneGain = ctx.createGain();
      this.buildSpatialGraph(ctx, inputGain, headphoneGain);
      headphoneGain.connect(limiter);
      const cinemaGain = ctx.createGain();
      this.buildCinemaGraph(ctx, inputGain, cinemaGain);
      cinemaGain.connect(limiter);
      const dialogueGain = ctx.createGain();
      this.buildDialogueGraph(ctx, inputGain, dialogueGain);
      dialogueGain.connect(limiter);
      limiter.connect(ctx.destination);
      source.connect(inputGain);
      this.directRouteActive = true;
      this.dspGraphReady = true;
      this.contextStateHandler = () => {
        if (ctx?.state === 'running') this.activateDspRoute();
        else this.activateNativeRoute();
      };
      ctx.addEventListener('statechange', this.contextStateHandler);
      this.inputGain = inputGain;
      this.limiter = limiter;
      this.profileGains = {
        spatial20: spatial20Gain,
        studio: studioGain,
        headphone: headphoneGain,
        cinema: cinemaGain,
        dialogue: dialogueGain,
      };
      // Keep the native media-element route alive until the AudioContext is
      // actually running. Autoplay policies can suspend it during startup;
      // disconnecting native audio before resume succeeds causes silent video.
      this.nativeFallback = true;
      this.applyProfileInstant(profile);
      this.syncDestinationChannels();
      if (ctx.state === 'running') this.activateDspRoute();
      return !this.nativeFallback;
    } catch {
      // Never leave a captured media element with a disconnected audio route.
      if (ctx && source) {
        try {
          source.disconnect();
          source.connect(ctx.destination);
        } catch {
          // Keep the browser's best available route.
        }
        this.ctx = ctx;
        this.video = video;
        this.source = source;
        if (this.contextStateHandler) ctx.removeEventListener('statechange', this.contextStateHandler);
        this.contextStateHandler = null;
        this.nativeFallback = true;
        this.directRouteActive = true;
        this.dspGraphReady = false;
        void ctx.resume().catch(() => {});
      } else if (ctx && ctx.state !== 'closed') {
        void ctx.close();
      }
      return false;
    }
  }

  private buildStereoSpatialGraph(ctx: AudioContext, input: AudioNode, output: GainNode): void {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    input.connect(splitter);

    // Keep the shared center content stable while gently widening stereo ambience.
    const center = ctx.createGain();
    center.gain.value = 0.5;
    splitter.connect(center, 0);
    splitter.connect(center, 1);

    const centerAnchor = ctx.createGain();
    centerAnchor.gain.value = 0.92;
    center.connect(centerAnchor);
    centerAnchor.connect(merger, 0, 0);
    centerAnchor.connect(merger, 0, 1);

    const sideLeft = ctx.createGain();
    sideLeft.gain.value = 0.56;
    const sideRight = ctx.createGain();
    sideRight.gain.value = -0.56;
    splitter.connect(sideLeft, 0);
    splitter.connect(sideRight, 1);

    const sideBus = ctx.createGain();
    sideBus.gain.value = 1;
    sideLeft.connect(sideBus);
    sideRight.connect(sideBus);

    const sideHighPass = ctx.createBiquadFilter();
    sideHighPass.type = 'highpass';
    sideHighPass.frequency.value = 120;
    sideBus.connect(sideHighPass);

    const left = ctx.createGain();
    const right = ctx.createGain();
    left.gain.value = 1;
    right.gain.value = -1;
    sideHighPass.connect(left);
    sideHighPass.connect(right);
    left.connect(merger, 0, 0);
    right.connect(merger, 0, 1);
    merger.connect(output);
  }

  private buildSpatialGraph(ctx: AudioContext, input: AudioNode, output: GainNode): void {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    input.connect(splitter);

    // Mid = 0.5*(L+R) kept dry and center-anchored for crisp dialogue
    const midSum = ctx.createGain();
    midSum.gain.value = 0.5;
    splitter.connect(midSum, 0);
    splitter.connect(midSum, 1);

    const midAnchor = ctx.createGain();
    midAnchor.gain.value = 0.92;
    midSum.connect(midAnchor);
    midAnchor.connect(merger, 0, 0);
    midAnchor.connect(merger, 0, 1);

    // Side = 0.5*(L-R) gently widened
    const sideL = ctx.createGain();
    sideL.gain.value = 0.5;
    const sideRInv = ctx.createGain();
    sideRInv.gain.value = -0.5;
    splitter.connect(sideL, 0);
    splitter.connect(sideRInv, 1);

    const sideBus = ctx.createGain();
    sideBus.gain.value = 1.32;
    sideL.connect(sideBus);
    sideRInv.connect(sideBus);

    // Subtle high-pass on wide side content so low bass stays tight & mono-centered
    const sideHighPass = ctx.createBiquadFilter();
    sideHighPass.type = 'highpass';
    sideHighPass.frequency.value = 140;
    sideBus.connect(sideHighPass);

    // Recombine widened side (+S -> L, -S -> R)
    const sideToLeft = ctx.createGain();
    sideToLeft.gain.value = 1.0;
    const sideToRight = ctx.createGain();
    sideToRight.gain.value = -1.0;
    sideHighPass.connect(sideToLeft);
    sideHighPass.connect(sideToRight);
    sideToLeft.connect(merger, 0, 0);
    sideToRight.connect(merger, 0, 1);

    // Binaural HRTF spatializers for L/R outer ambience cues
    if (typeof ctx.createPanner === 'function') {
      const panLeft = ctx.createPanner();
      panLeft.panningModel = 'HRTF';
      panLeft.distanceModel = 'inverse';
      panLeft.positionX.value = -1.2;
      panLeft.positionY.value = 0.05;
      panLeft.positionZ.value = -0.7;

      const panRight = ctx.createPanner();
      panRight.panningModel = 'HRTF';
      panRight.distanceModel = 'inverse';
      panRight.positionX.value = 1.2;
      panRight.positionY.value = 0.05;
      panRight.positionZ.value = -0.7;

      const hrtfSendL = ctx.createGain();
      hrtfSendL.gain.value = 0.24;
      const hrtfSendR = ctx.createGain();
      hrtfSendR.gain.value = 0.24;

      splitter.connect(hrtfSendL, 0);
      splitter.connect(hrtfSendR, 1);
      hrtfSendL.connect(panLeft);
      hrtfSendR.connect(panRight);
      panLeft.connect(output);
      panRight.connect(output);
    }

    // Subtle binaural crossfeed (delayed low-passed opposite ear bleed)
    const crossDelayL = ctx.createDelay(0.01);
    crossDelayL.delayTime.value = 0.00028;
    const crossDelayR = ctx.createDelay(0.01);
    crossDelayR.delayTime.value = 0.00028;

    const crossFilterL = ctx.createBiquadFilter();
    crossFilterL.type = 'lowpass';
    crossFilterL.frequency.value = 1800;
    const crossFilterR = ctx.createBiquadFilter();
    crossFilterR.type = 'lowpass';
    crossFilterR.frequency.value = 1800;

    const crossGainL = ctx.createGain();
    crossGainL.gain.value = 0.16;
    const crossGainR = ctx.createGain();
    crossGainR.gain.value = 0.16;

    splitter.connect(crossDelayL, 0);
    crossDelayL.connect(crossFilterL);
    crossFilterL.connect(crossGainL);
    crossGainL.connect(merger, 0, 1);

    splitter.connect(crossDelayR, 1);
    crossDelayR.connect(crossFilterR);
    crossFilterR.connect(crossGainR);
    crossGainR.connect(merger, 0, 0);

    // Subtle spatial room reflections via ConvolverNode on side/ambient energy
    const convolver = ctx.createConvolver();
    convolver.buffer = createSpatialImpulseResponse(ctx);
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.14;
    sideHighPass.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(output);

    merger.connect(output);
  }

  private buildCinemaGraph(ctx: AudioContext, input: AudioNode, output: GainNode): void {
    const subBass = ctx.createBiquadFilter();
    subBass.type = 'lowshelf';
    subBass.frequency.value = 65;
    subBass.gain.value = 4.0;

    const mudCut = ctx.createBiquadFilter();
    mudCut.type = 'peaking';
    mudCut.frequency.value = 280;
    mudCut.Q.value = 1.0;
    mudCut.gain.value = -1.8;

    const midPresence = ctx.createBiquadFilter();
    midPresence.type = 'peaking';
    midPresence.frequency.value = 1800;
    midPresence.Q.value = 0.9;
    midPresence.gain.value = 1.5;

    const airHigh = ctx.createBiquadFilter();
    airHigh.type = 'highshelf';
    airHigh.frequency.value = 10500;
    airHigh.gain.value = 3.5;

    input.connect(subBass);
    subBass.connect(mudCut);
    mudCut.connect(midPresence);
    midPresence.connect(airHigh);
    airHigh.connect(output);
  }

  private buildDialogueGraph(ctx: AudioContext, input: AudioNode, output: GainNode): void {
    const rumbleCut = ctx.createBiquadFilter();
    rumbleCut.type = 'highpass';
    rumbleCut.frequency.value = 85;
    rumbleCut.Q.value = 0.7;

    const nightComp = ctx.createDynamicsCompressor();
    nightComp.threshold.value = -24;
    nightComp.knee.value = 18;
    nightComp.ratio.value = 6;
    nightComp.attack.value = 0.005;
    nightComp.release.value = 0.22;

    const vocalBoost = ctx.createBiquadFilter();
    vocalBoost.type = 'peaking';
    vocalBoost.frequency.value = 2500;
    vocalBoost.Q.value = 1.1;
    vocalBoost.gain.value = 4.5;

    const makeupGain = ctx.createGain();
    makeupGain.gain.value = 1.45;

    input.connect(rumbleCut);
    rumbleCut.connect(nightComp);
    nightComp.connect(vocalBoost);
    vocalBoost.connect(makeupGain);
    makeupGain.connect(output);
  }

  private applyProfileInstant(profile: AudioProfileId): void {
    if (!this.profileGains || !this.ctx) return;
    const now = this.ctx.currentTime;
    (Object.keys(this.profileGains) as AudioProfileId[]).forEach(id => {
      this.profileGains![id].gain.setValueAtTime(id === profile ? 1 : 0, now);
    });
  }

  private syncDestinationChannels(): void {
    if (!this.ctx) return;
    try {
      const maxCh = this.ctx.destination.maxChannelCount || 2;
      if (this.currentProfile === 'studio' && maxCh > 2) {
        this.ctx.destination.channelCount = Math.min(8, maxCh);
      } else {
        this.ctx.destination.channelCount = 2;
      }
    } catch {
      // Some browsers restrict changing destination channelCount
    }
  }

  public setProfile(profile: AudioProfileId): void {
    this.currentProfile = profile;
    if (!this.profileGains || !this.ctx) return;
    const now = this.ctx.currentTime;
    (Object.keys(this.profileGains) as AudioProfileId[]).forEach(id => {
      this.profileGains![id].gain.setTargetAtTime(id === profile ? 1 : 0, now, 0.02);
    });
    this.syncDestinationChannels();
  }

  private activateNativeRoute(): void {
    if (!this.ctx || !this.source || this.directRouteActive) return;
    try {
      // If Web Audio is suspended/interrupted, restore the direct route before
      // relying on the optional DSP graph again.
      this.source.connect(this.ctx.destination);
      this.directRouteActive = true;
      this.nativeFallback = true;
    } catch {
      // Keep the current graph untouched if the browser rejects reconnection.
      this.nativeFallback = true;
    }
  }

  private activateDspRoute(): void {
    if (!this.ctx || !this.source || !this.dspGraphReady || this.ctx.state !== 'running') return;
    if (this.directRouteActive) {
      try {
        // Switch only after the optional DSP graph is ready and running.
        this.source.disconnect(this.ctx.destination);
        this.directRouteActive = false;
      } catch {
        // If routing cannot be switched safely, retain native audio.
        this.nativeFallback = true;
        return;
      }
    }
    this.nativeFallback = false;
  }

  public async resume(): Promise<void> {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // Keep the native route connected if autoplay policy blocks resume.
      }
    }
    if (this.ctx.state === 'running') this.activateDspRoute();
  }

  public isAttachedTo(video: HTMLVideoElement | null): boolean {
    return Boolean(video && this.video === video && this.ctx && this.source && !this.nativeFallback);
  }

  public destroy(): void {
    this.destroyed = true;
    try {
      if (this.ctx && this.contextStateHandler) {
        this.ctx.removeEventListener('statechange', this.contextStateHandler);
      }
      this.contextStateHandler = null;
      this.source?.disconnect();
      this.inputGain?.disconnect();
      this.limiter?.disconnect();
      if (this.ctx && this.ctx.state !== 'closed') {
        void this.ctx.close();
      }
    } catch {
      // Ignore cleanup errors
    }
    this.ctx = null;
    this.video = null;
    this.source = null;
    this.directRouteActive = false;
    this.dspGraphReady = false;
    this.inputGain = null;
    this.limiter = null;
    this.profileGains = null;
  }
}
