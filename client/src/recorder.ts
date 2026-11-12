// Records the microphone and hands back 16 kHz, 16-bit mono WAV (what Azure's speech recognition takes), base64-encoded.

const RATE = 16000
const MAX_SECONDS = 55 // Azure's short-audio recognition takes up to 60 s

export type Recording = { stop: () => Promise<{ audio: string; seconds: number }>; cancel: () => void; onLimit: (fn: () => void) => void }

export async function startRecording(): Promise<Recording> {
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
  } catch (e) {
    throw new Error(
      (e as Error).name === 'NotAllowedError'
        ? 'The microphone is blocked. On Windows: Settings → Privacy → Microphone → allow desktop apps.'
        : 'No microphone was found.',
    )
  }
  const ctx = new AudioContext()
  const source = ctx.createMediaStreamSource(stream)
  // ScriptProcessor is old but simple, and works everywhere Electron runs.
  const node = ctx.createScriptProcessor(4096, 1, 1)
  const chunks: Float32Array[] = []
  let limitFn: () => void = () => {}
  node.onaudioprocess = (e) => {
    chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)))
    if (chunks.reduce((n, c) => n + c.length, 0) / ctx.sampleRate > MAX_SECONDS) limitFn()
  }
  source.connect(node)
  node.connect(ctx.destination)

  const end = () => {
    node.disconnect()
    source.disconnect()
    stream.getTracks().forEach((t) => t.stop())
    ctx.close().catch(() => {})
  }
  return {
    onLimit: (fn) => (limitFn = fn),
    cancel: end,
    stop: async () => {
      const rate = ctx.sampleRate
      end()
      const total = chunks.reduce((n, c) => n + c.length, 0)
      const all = new Float32Array(total)
      let at = 0
      for (const c of chunks) {
        all.set(c, at)
        at += c.length
      }
      const pcm = downsample(all, rate, RATE)
      return { audio: toBase64(wav(pcm)), seconds: pcm.length / RATE }
    },
  }
}

function downsample(input: Float32Array, from: number, to: number) {
  if (from === to) return input
  const ratio = from / to
  const out = new Float32Array(Math.floor(input.length / ratio))
  for (let i = 0; i < out.length; i++) {
    // Average the input samples that fall into this output sample (a simple low-pass).
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += input[j]
    out[i] = sum / Math.max(1, end - start)
  }
  return out
}

function wav(samples: Float32Array) {
  const buf = new ArrayBuffer(44 + samples.length * 2)
  const v = new DataView(buf)
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, RATE, true)
  v.setUint32(28, RATE * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  text(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return new Uint8Array(buf)
}

function toBase64(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
