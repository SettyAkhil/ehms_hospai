/**
 * Real-time acoustic voice-style analyzer for Doctor vs. Patient separation.
 *
 * Extracts vocal characteristics directly from the live microphone MediaStream
 * using Web Audio API (no external model or server round-trip required):
 *  - Fundamental frequency (Pitch / F0) via normalized autocorrelation
 *  - Spectral centroid (vocal tract brightness / resonance)
 *  - Low-to-mid band warmth ratio (100-500 Hz vs 500-2500 Hz)
 *  - Zero-crossing rate (articulation / sibilance)
 *
 * Maintains adaptive Doctor and Patient voice profiles that learn automatically
 * from manual speaker selections, corrections, or high-confidence clinical turns.
 */

export type VoiceSpeaker = "doctor" | "patient"

export interface VoiceStyleFeatures {
  pitchHz: number
  spectralCentroidHz: number
  warmthRatio: number
  zcr: number
  voicedFrames: number
}

export interface SpeakerVoiceProfile {
  sampleCount: number
  pitchHz: number
  spectralCentroidHz: number
  warmthRatio: number
  zcr: number
}

export interface VoiceStyleMatch {
  speaker: VoiceSpeaker
  confidence: number
  distanceDoctor: number | null
  distancePatient: number | null
  pitchHz: number
  reason: string
}

export interface FrameFeatures {
  pitchHz: number
  spectralCentroidHz: number
  warmthRatio: number
  zcr: number
}

const MIN_RMS = 0.005
const MIN_PITCH_HZ = 75
const MAX_PITCH_HZ = 380
const MIN_AUTOCORR = 0.28

/**
 * Estimates fundamental frequency (F0) from a time-domain audio frame using
 * DC-removed normalized autocorrelation with octave-safe first-peak selection.
 * Returns null for silence or unvoiced frames.
 */
export function estimatePitchAutocorrelation(
  samples: Float32Array,
  sampleRate: number,
): number | null {
  const n = samples.length
  if (n < 256 || sampleRate <= 0) return null

  // Subtract DC offset / room hum bias so low frequencies don't dominate lag selection.
  let sum = 0
  for (let i = 0; i < n; i++) sum += samples[i]
  const mean = sum / n

  let energy = 0
  const centered = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const s = samples[i] - mean
    centered[i] = s
    energy += s * s
  }
  const rms = Math.sqrt(energy / n)
  if (rms < MIN_RMS) return null

  const minLag = Math.max(8, Math.floor(sampleRate / MAX_PITCH_HZ))
  const maxLag = Math.min(n - 2, Math.floor(sampleRate / MIN_PITCH_HZ))
  if (maxLag <= minLag) return null

  const corrs = new Float32Array(maxLag + 1)
  let globalMax = 0

  for (let lag = minLag; lag <= maxLag; lag++) {
    let num = 0
    let denomA = 0
    let denomB = 0
    const limit = n - lag
    for (let i = 0; i < limit; i++) {
      const a = centered[i]
      const b = centered[i + lag]
      num += a * b
      denomA += a * a
      denomB += b * b
    }
    const denom = Math.sqrt(denomA * denomB)
    const corr = denom > 1e-8 ? num / denom : 0
    corrs[lag] = corr
    if (corr > globalMax) globalMax = corr
  }

  if (globalMax < MIN_AUTOCORR) return null

  // Octave-safe first-peak selection: pick the earliest local peak that reaches
  // at least 85% of the global maximum so F0 is not misread as F0/2.
  const threshold = Math.max(MIN_AUTOCORR, globalMax * 0.85)
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (
      corrs[lag] >= threshold &&
      corrs[lag] >= corrs[lag - 1] &&
      corrs[lag] >= corrs[lag + 1]
    ) {
      return sampleRate / lag
    }
  }

  // Fallback to global peak if plateaued at boundary
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (corrs[lag] === globalMax) return sampleRate / lag
  }
  return null
}

/**
 * Extracts acoustic voice features from one time-domain + FFT magnitude frame.
 * Returns null if the frame is unvoiced or silent.
 */
export function extractFrameFeatures(
  timeDomain: Float32Array,
  freqBytes: Uint8Array,
  sampleRate: number,
  fftSize: number,
): FrameFeatures | null {
  const pitchHz = estimatePitchAutocorrelation(timeDomain, sampleRate)
  if (pitchHz === null) return null

  // Zero-crossing rate
  let crossings = 0
  for (let i = 1; i < timeDomain.length; i++) {
    if (
      (timeDomain[i] >= 0 && timeDomain[i - 1] < 0) ||
      (timeDomain[i] < 0 && timeDomain[i - 1] >= 0)
    ) {
      crossings += 1
    }
  }
  const zcr = crossings / Math.max(1, timeDomain.length - 1)

  // Spectral centroid + low/mid warmth ratio
  const binHz = sampleRate / fftSize
  let magSum = 0
  let weightedFreqSum = 0
  let lowEnergy = 0
  let midEnergy = 0

  for (let i = 1; i < freqBytes.length; i++) {
    const hz = i * binHz
    if (hz < 80 || hz > 6000) continue
    const mag = freqBytes[i] / 255
    magSum += mag
    weightedFreqSum += hz * mag
    if (hz >= 100 && hz < 500) lowEnergy += mag * mag
    else if (hz >= 500 && hz <= 2500) midEnergy += mag * mag
  }

  const spectralCentroidHz =
    magSum > 1e-5 ? Math.max(150, Math.min(5000, weightedFreqSum / magSum)) : 1000
  const warmthRatio = Math.min(4, lowEnergy / Math.max(1e-4, midEnergy))

  return { pitchHz, spectralCentroidHz, warmthRatio, zcr }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid]
}

/**
 * Aggregates a sequence of voiced frames from an utterance into a single
 * robust VoiceStyleFeatures vector.
 */
export function summarizeUtteranceFrames(
  frames: FrameFeatures[],
): VoiceStyleFeatures | null {
  if (frames.length < 1) return null

  const pitches = frames.map((f) => f.pitchHz)
  const centroids = frames.map((f) => f.spectralCentroidHz)
  const warmths = frames.map((f) => f.warmthRatio)
  const zcrs = frames.map((f) => f.zcr)

  const avg = (arr: number[]) => arr.reduce((s, v) => s + v, 0) / arr.length

  return {
    pitchHz: Math.round(median(pitches)),
    spectralCentroidHz: Math.round(avg(centroids)),
    warmthRatio: Number(avg(warmths).toFixed(3)),
    zcr: Number(avg(zcrs).toFixed(4)),
    voicedFrames: frames.length,
  }
}

/**
 * Weighted acoustic distance between two voice feature vectors.
 * 0.0 = identical voice; ~0.25 = same speaker; >=0.50 = clearly different speaker.
 */
export function voiceDistance(
  a: Pick<VoiceStyleFeatures, "pitchHz" | "spectralCentroidHz" | "warmthRatio" | "zcr">,
  b: Pick<VoiceStyleFeatures, "pitchHz" | "spectralCentroidHz" | "warmthRatio" | "zcr">,
): number {
  const pitchDiff =
    Math.abs(Math.log2(Math.max(50, a.pitchHz) / Math.max(50, b.pitchHz))) / 0.35
  const centroidDiff =
    Math.abs(
      Math.log2(
        Math.max(100, a.spectralCentroidHz) / Math.max(100, b.spectralCentroidHz),
      ),
    ) / 0.55
  const warmthDiff = Math.abs(a.warmthRatio - b.warmthRatio) / 0.9
  const zcrDiff = Math.abs(a.zcr - b.zcr) / 0.08

  return (
    pitchDiff * 0.52 +
    centroidDiff * 0.24 +
    warmthDiff * 0.14 +
    zcrDiff * 0.1
  )
}

function updateProfile(
  existing: SpeakerVoiceProfile | null,
  features: VoiceStyleFeatures,
): SpeakerVoiceProfile {
  if (!existing) {
    return {
      sampleCount: 1,
      pitchHz: features.pitchHz,
      spectralCentroidHz: features.spectralCentroidHz,
      warmthRatio: features.warmthRatio,
      zcr: features.zcr,
    }
  }
  const nextCount = existing.sampleCount + 1
  const alpha = 1 / Math.min(nextCount, 5)
  const blend = (prev: number, next: number) => prev * (1 - alpha) + next * alpha

  return {
    sampleCount: nextCount,
    pitchHz: Math.round(blend(existing.pitchHz, features.pitchHz)),
    spectralCentroidHz: Math.round(
      blend(existing.spectralCentroidHz, features.spectralCentroidHz),
    ),
    warmthRatio: Number(blend(existing.warmthRatio, features.warmthRatio).toFixed(3)),
    zcr: Number(blend(existing.zcr, features.zcr).toFixed(4)),
  }
}

/**
 * Tracks Doctor and Patient acoustic voice profiles across a consultation
 * and classifies incoming utterances by voice style.
 */
export class VoiceStyleTracker {
  doctor: SpeakerVoiceProfile | null = null
  patient: SpeakerVoiceProfile | null = null

  enroll(speaker: VoiceSpeaker, features: VoiceStyleFeatures | null | undefined): void {
    if (!features || features.voicedFrames < 1) return
    if (speaker === "doctor") {
      this.doctor = updateProfile(this.doctor, features)
    } else {
      this.patient = updateProfile(this.patient, features)
    }
  }

  classify(features: VoiceStyleFeatures | null | undefined): VoiceStyleMatch | null {
    if (!features || features.voicedFrames < 1) return null

    const dDoc = this.doctor ? voiceDistance(features, this.doctor) : null
    const dPat = this.patient ? voiceDistance(features, this.patient) : null

    if (dDoc !== null && dPat !== null) {
      const margin = Math.abs(dDoc - dPat)
      if (margin < 0.08) return null
      const speaker: VoiceSpeaker = dDoc < dPat ? "doctor" : "patient"
      const confidence = Math.max(0.55, Math.min(0.95, 0.55 + margin * 0.6))
      const label = speaker === "doctor" ? "Doctor" : "Patient"
      return {
        speaker,
        confidence,
        distanceDoctor: dDoc,
        distancePatient: dPat,
        pitchHz: features.pitchHz,
        reason: `voice style: ${label} (${features.pitchHz} Hz)`,
      }
    }

    if (dDoc !== null) {
      if (dDoc <= 0.32) {
        const confidence = Math.max(0.6, Math.min(0.88, 0.88 - dDoc * 0.8))
        return {
          speaker: "doctor",
          confidence,
          distanceDoctor: dDoc,
          distancePatient: null,
          pitchHz: features.pitchHz,
          reason: `voice style: Doctor (${features.pitchHz} Hz)`,
        }
      }
      if (dDoc >= 0.52) {
        const confidence = Math.max(0.62, Math.min(0.86, 0.52 + (dDoc - 0.52) * 0.6))
        return {
          speaker: "patient",
          confidence,
          distanceDoctor: dDoc,
          distancePatient: null,
          pitchHz: features.pitchHz,
          reason: `voice style: distinct from Doctor (${features.pitchHz} Hz)`,
        }
      }
      return null
    }

    if (dPat !== null) {
      if (dPat <= 0.32) {
        const confidence = Math.max(0.6, Math.min(0.88, 0.88 - dPat * 0.8))
        return {
          speaker: "patient",
          confidence,
          distanceDoctor: null,
          distancePatient: dPat,
          pitchHz: features.pitchHz,
          reason: `voice style: Patient (${features.pitchHz} Hz)`,
        }
      }
      if (dPat >= 0.52) {
        const confidence = Math.max(0.62, Math.min(0.86, 0.52 + (dPat - 0.52) * 0.6))
        return {
          speaker: "doctor",
          confidence,
          distanceDoctor: null,
          distancePatient: dPat,
          pitchHz: features.pitchHz,
          reason: `voice style: distinct from Patient (${features.pitchHz} Hz)`,
        }
      }
      return null
    }

    return null
  }

  getProfiles(): {
    doctor: SpeakerVoiceProfile | null
    patient: SpeakerVoiceProfile | null
  } {
    return {
      doctor: this.doctor ? { ...this.doctor } : null,
      patient: this.patient ? { ...this.patient } : null,
    }
  }

  reset(): void {
    this.doctor = null
    this.patient = null
  }
}

export interface LiveVoiceSampler {
  consumeUtteranceFeatures: () => VoiceStyleFeatures | null
  getLivePitch: () => number | null
  stop: () => void
}

/**
 * Attaches a Web Audio AnalyserNode to an active microphone MediaStream and
 * continuously samples voiced frames for real-time voice-style recognition.
 */
export function createLiveVoiceSampler(
  stream: MediaStream,
  onLivePitch?: (pitchHz: number | null) => void,
): LiveVoiceSampler | null {
  if (typeof window === "undefined") return null
  const AudioCtx =
    (window as any).AudioContext || (window as any).webkitAudioContext
  if (!AudioCtx) return null

  let ctx: AudioContext
  try {
    ctx = new AudioCtx()
  } catch {
    return null
  }

  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 2048
  analyser.smoothingTimeConstant = 0.2
  source.connect(analyser)

  const timeBuffer = new Float32Array(analyser.fftSize)
  const freqBuffer = new Uint8Array(analyser.frequencyBinCount)
  let frames: FrameFeatures[] = []
  let latestPitch: number | null = null
  let lastUiNotifyAt = 0

  const timer = window.setInterval(() => {
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {})
    }
    analyser.getFloatTimeDomainData(timeBuffer)
    analyser.getByteFrequencyData(freqBuffer)
    const frame = extractFrameFeatures(
      timeBuffer,
      freqBuffer,
      ctx.sampleRate,
      analyser.fftSize,
    )
    if (frame) {
      frames.push(frame)
      if (frames.length > 250) frames.shift()
      latestPitch = Math.round(frame.pitchHz)
    } else {
      latestPitch = null
    }
    const now = Date.now()
    if (now - lastUiNotifyAt >= 250) {
      lastUiNotifyAt = now
      onLivePitch?.(latestPitch)
    }
  }, 25)

  return {
    consumeUtteranceFeatures() {
      const summary = summarizeUtteranceFrames(frames)
      frames = []
      return summary
    },
    getLivePitch() {
      return latestPitch
    },
    stop() {
      window.clearInterval(timer)
      try {
        source.disconnect()
      } catch {
        /* ignore */
      }
      ctx.close().catch(() => {})
    },
  }
}
