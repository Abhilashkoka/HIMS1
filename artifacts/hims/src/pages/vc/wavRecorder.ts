/**
 * Browser-side 16 kHz mono WAV recorder (Task #959 §6).
 *
 * `MediaRecorder` does not emit WAV — its containers (webm/ogg/mp4)
 * pin sample rates that don't match what the MedASR pipeline expects.
 * To keep the file format simple end-to-end, we tap an
 * `AudioContext` ScriptProcessor at the source rate, downsample +
 * downmix to 16 kHz mono PCM in JS, and emit one 44-byte-headered
 * WAV blob every `chunkMs` (default 10 s).
 *
 * Each chunk is a self-contained, valid WAV file — the server's
 * `finalizeRecording` strips per-chunk RIFF headers and stitches
 * the PCM into a single master file, so chunks can be uploaded
 * out-of-order and retried without coordinating with peers.
 *
 * NOTE: ScriptProcessorNode is technically deprecated in favour of
 * AudioWorklet. We deliberately use ScriptProcessor because it
 * doesn't require shipping a separate worklet bundle (which would
 * complicate the Vite build for a feature that runs only inside
 * the live consultation room). When AudioWorklet becomes the only
 * option in mainstream browsers, swap the implementation here —
 * the public API (`start()`, `stop()`, `onChunk`) is unchanged.
 */
const TARGET_SAMPLE_RATE = 16000;
const TARGET_CHANNELS = 1;
const TARGET_BITS_PER_SAMPLE = 16;
const DEFAULT_CHUNK_MS = 10_000;
const SCRIPT_PROCESSOR_BUFFER = 4096;

export interface WavChunk {
  index: number;
  blob: Blob;
  /** Wallclock when the chunk was emitted. */
  atIso: string;
  durationMs: number;
}

export interface WavRecorderOptions {
  /** Emit a chunk every `chunkMs` ms; default 10 000. */
  chunkMs?: number;
  /** Called for every emitted WAV chunk. */
  onChunk: (chunk: WavChunk) => void | Promise<void>;
  /** Called once if the recorder hits a fatal error. */
  onError?: (err: Error) => void;
}

interface InternalState {
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
  /** Float32 [-1,1] samples at the source rate, awaiting downsample. */
  buffer: Float32Array[];
  bufferSamples: number;
  chunkIndex: number;
  startedAtMs: number;
  flushTimer: ReturnType<typeof setInterval> | null;
}

export interface WavRecorder {
  /** Stop recording and emit a final partial chunk if any audio remains. */
  stop(): Promise<void>;
}

export async function startWavRecorder(
  stream: MediaStream,
  opts: WavRecorderOptions,
): Promise<WavRecorder> {
  const Ctx = (window.AudioContext ??
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext);
  if (!Ctx) throw new Error("AudioContext unsupported in this browser");
  const ctx = new Ctx();
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(SCRIPT_PROCESSOR_BUFFER, 1, 1);
  const state: InternalState = {
    ctx,
    source,
    processor,
    buffer: [],
    bufferSamples: 0,
    chunkIndex: 0,
    startedAtMs: Date.now(),
    flushTimer: null,
  };

  processor.onaudioprocess = (ev) => {
    const input = ev.inputBuffer.getChannelData(0);
    // Copy because the underlying buffer is reused by the worklet.
    const copy = new Float32Array(input.length);
    copy.set(input);
    state.buffer.push(copy);
    state.bufferSamples += copy.length;
  };
  source.connect(processor);
  // Required for the processor to fire in many browsers; gain=0 avoids
  // local mic echo. This is a well-known workaround for the
  // "ScriptProcessor only fires when connected to destination" bug.
  const muteGain = ctx.createGain();
  muteGain.gain.value = 0;
  processor.connect(muteGain);
  muteGain.connect(ctx.destination);

  const chunkMs = opts.chunkMs ?? DEFAULT_CHUNK_MS;
  state.flushTimer = setInterval(() => {
    flushChunk(state, opts).catch((e) => opts.onError?.(e as Error));
  }, chunkMs);

  return {
    async stop() {
      if (state.flushTimer) clearInterval(state.flushTimer);
      state.flushTimer = null;
      // Final partial-chunk flush.
      await flushChunk(state, opts).catch((e) => opts.onError?.(e as Error));
      try {
        processor.disconnect();
        source.disconnect();
        muteGain.disconnect();
      } catch {
        /* ignore disconnect-after-close race */
      }
      try {
        await ctx.close();
      } catch {
        /* ignore */
      }
    },
  };
}

async function flushChunk(state: InternalState, opts: WavRecorderOptions): Promise<void> {
  if (state.bufferSamples === 0) return;
  const sourceRate = state.ctx.sampleRate;
  const float = concatFloat32(state.buffer, state.bufferSamples);
  state.buffer = [];
  state.bufferSamples = 0;
  const downsampled =
    sourceRate === TARGET_SAMPLE_RATE
      ? float
      : downsampleFloat32(float, sourceRate, TARGET_SAMPLE_RATE);
  const pcm16 = floatToPCM16(downsampled);
  const wav = encodeWav(pcm16, TARGET_SAMPLE_RATE, TARGET_CHANNELS, TARGET_BITS_PER_SAMPLE);
  const idx = state.chunkIndex++;
  const durationMs = Math.round((downsampled.length / TARGET_SAMPLE_RATE) * 1000);
  await opts.onChunk({
    index: idx,
    blob: new Blob([wav], { type: "audio/wav" }),
    atIso: new Date().toISOString(),
    durationMs,
  });
}

function concatFloat32(parts: Float32Array[], totalSamples: number): Float32Array {
  const out = new Float32Array(totalSamples);
  let off = 0;
  for (const part of parts) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

/** Linear-interpolation downsample. Adequate for speech (16 kHz target). */
function downsampleFloat32(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  if (toRate > fromRate) throw new Error("Cannot upsample");
  const ratio = fromRate / toRate;
  const outLength = Math.floor(input.length / ratio);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const t = srcIdx - i0;
    out[i] = input[i0] * (1 - t) + input[i1] * t;
  }
  return out;
}

function floatToPCM16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function encodeWav(
  pcm: Int16Array,
  sampleRate: number,
  channels: number,
  bitsPerSample: number,
): ArrayBuffer {
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = pcm.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);
  // Copy PCM samples into the tail.
  const tail = new Int16Array(buffer, 44);
  tail.set(pcm);
  return buffer;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}
