export class AudioStreamer {
  private micStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private scriptProcessor: ScriptProcessorNode | null = null;
  private mediaSource: MediaStreamAudioSourceNode | null = null;

  // Analyzers for real-time responsive visualizations
  public micAnalyser: AnalyserNode | null = null;
  public speakerAnalyser: AnalyserNode | null = null;

  // Playback scheduler details
  private nextStartTime: number = 0;
  private sampleRate: number = 24000; // Gemini Live outputs at 24kHz
  private activeSources: AudioBufferSourceNode[] = [];
  private gainNode: GainNode | null = null;

  constructor() {}

  /**
   * Starts capturing microphone input, setting up dual-analyzers,
   * downsampling on the fly to 16kHz PCM16, and executing a chunk callback.
   */
  async start(onAudioChunk: (base64: string) => void) {
    if (this.audioCtx) return;

    // Initialize audio context
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    this.audioCtx = new AudioContextClass();
    const nativeSampleRate = this.audioCtx.sampleRate;

    // Setup output pipeline: Source -> GainNode -> SpeakerAnalyser -> Destination
    this.speakerAnalyser = this.audioCtx.createAnalyser();
    this.speakerAnalyser.fftSize = 256;
    this.gainNode = this.audioCtx.createGain();
    this.gainNode.connect(this.speakerAnalyser);
    this.speakerAnalyser.connect(this.audioCtx.destination);

    // Request echo cancelled mic access
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    this.mediaSource = this.audioCtx.createMediaStreamSource(this.micStream);

    // Setup input analyzer
    this.micAnalyser = this.audioCtx.createAnalyser();
    this.micAnalyser.fftSize = 256;
    this.mediaSource.connect(this.micAnalyser);

    // Create downsampling processors
    this.scriptProcessor = this.audioCtx.createScriptProcessor(4096, 1, 1);
    this.mediaSource.connect(this.scriptProcessor);
    this.scriptProcessor.connect(this.audioCtx.destination); // Sink connection required to fire onaudioprocess

    this.scriptProcessor.onaudioprocess = (e) => {
      const channelData = e.inputBuffer.getChannelData(0);
      const base64PCM = this.downsampleAndEncode(channelData, nativeSampleRate, 16000);
      if (base64PCM) {
        onAudioChunk(base64PCM);
      }
    };

    // Initialize next playback start time
    this.nextStartTime = this.audioCtx.currentTime;
  }

  /**
   * Plays a 24kHz raw PCM chunk from Gemini Live, scheduled strictly for gapless sync.
   */
  playResponseChunk(base64: string) {
    if (!this.audioCtx || !this.gainNode) return;

    try {
      const binary = atob(base64);
      const len = binary.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const int16 = new Int16Array(bytes.buffer);
      const float32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) {
        float32[i] = int16[i] / 32768.0;
      }

      const audioBuffer = this.audioCtx.createBuffer(1, float32.length, this.sampleRate);
      audioBuffer.copyToChannel(float32, 0);

      const source = this.audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.gainNode);

      const currentTime = this.audioCtx.currentTime;
      // If latency caused starting scheduler to drift in the past, align it with some margin
      if (this.nextStartTime < currentTime) {
        this.nextStartTime = currentTime + 0.05;
      }

      source.start(this.nextStartTime);
      this.activeSources.push(source);

      source.onended = () => {
        this.activeSources = this.activeSources.filter((s) => s !== source);
      };

      this.nextStartTime += audioBuffer.duration;
    } catch (err) {
      console.error("Failed to decode or schedule audio playback segment:", err);
    }
  }

  /**
   * Stops any currently sounding or scheduled assistant vocal chunks (Interrupted trigger).
   */
  stopPlayback() {
    this.activeSources.forEach((source) => {
      try {
        source.stop();
      } catch (e) {}
    });
    this.activeSources = [];
    if (this.audioCtx) {
      this.nextStartTime = this.audioCtx.currentTime;
    }
  }

  /**
   * Gracefully tears down recording and playback pipeline, releases tracks and context.
   */
  stopAll() {
    this.stopPlayback();

    if (this.scriptProcessor) {
      this.scriptProcessor.disconnect();
      this.scriptProcessor.onaudioprocess = null;
      this.scriptProcessor = null;
    }

    if (this.mediaSource) {
      this.mediaSource.disconnect();
      this.mediaSource = null;
    }

    if (this.micStream) {
      this.micStream.getTracks().forEach((track) => track.stop());
      this.micStream = null;
    }

    if (this.audioCtx) {
      try {
        this.audioCtx.close();
      } catch (e) {
        console.error("AudioContext close failure:", e);
      }
      this.audioCtx = null;
    }

    this.micAnalyser = null;
    this.speakerAnalyser = null;
    this.gainNode = null;
  }

  /**
   * Helper downsampler utility that downsamples float32 array samples to 16kHz Int16 array PCM,
   * then converting buffer bytes to Base64 in standard format.
   */
  private downsampleAndEncode(buffer: Float32Array, inputRate: number, outputRate: number): string {
    const ratio = inputRate / outputRate;
    const newLen = Math.round(buffer.length / ratio);
    const result = new Int16Array(newLen);
    let offsetResult = 0;
    let offsetBuffer = 0;

    while (offsetResult < result.length) {
      const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      const val = count > 0 ? accum / count : 0;
      // Float to Int16
      result[offsetResult] = Math.min(1, Math.max(-1, val)) * 32767;
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }

    const uint8 = new Uint8Array(result.buffer);
    let binary = "";
    for (let i = 0; i < uint8.length; i++) {
      binary += String.fromCharCode(uint8[i]);
    }
    return btoa(binary);
  }
}
