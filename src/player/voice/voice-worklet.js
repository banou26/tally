// At 48 kHz DPDFNet2 returns the sound from five blocks ago. Ten blocks of delay
// leave the worker about 40 ms after gathering the input that completes each result.
const hop = 480
const delay = 10
const lead = 5
const floor = 10 ** (-24 / 20)
const fade = 128
const ramp = Float32Array.from({ length: fade + 1 }, (_, k) => (1 - Math.cos(Math.PI * k / fade)) / 2)

class VoiceIsolation extends AudioWorkletProcessor {
  constructor() {
    super()
    this.dry = new Float32Array(hop * delay)
    this.clean = new Float32Array(hop * delay)
    this.tags = new Float64Array(delay)
    this.block = new Float32Array(hop)
    this.pending = 0
    this.generation = 0
    this.reset(false)
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') {
        this.done = true
        this.worker?.close()
      } else if (data.port) {
        this.worker = data.port
        this.worker.onmessage = event => this.receive(event.data)
      } else this.reset(data.active)
    }
  }

  reset(active) {
    this.active = active
    this.generation++
    this.index = this.position = this.missed = this.played = 0
    this.tags.fill(-1)
    this.dry.fill(0)
    this.worker?.postMessage({ reset: true })
  }

  receive({ generation, index, samples }) {
    this.pending--
    if (generation !== this.generation) return
    const original = index - lead
    // Decide before the preceding block fades out. Never let a late reply overwrite a future block.
    if (original >= 0 && (original + delay - this.index) * hop >= this.position + fade) {
      const slot = original % delay
      this.clean.set(samples, slot * hop)
      this.tags[slot] = original
    }
    this.spare = samples
  }

  slow() {
    this.bypass = true
    this.port.postMessage('slow')
    this.worker.close()
  }

  process([input], [output]) {
    const left = input[0], right = input[1] ?? left
    if (this.done || this.bypass || !this.active || !this.worker) {
      for (let c = 0; c < output.length; c++) if (left) output[c].set(input[c] ?? left)
      return !this.done
    }

    for (let i = 0; i < output[0].length; i++) {
      const value = left ? (left[i] + right[i]) * 0.5 : 0
      const at = this.position, slot = this.index % delay, address = slot * hop + at
      const dry = this.dry[address]
      this.dry[address] = this.block[at] = value
      const original = this.index - delay
      const ready = original >= 0 && this.tags[slot] === original
      let y = dry
      if (ready) {
        let mix = 1
        if (at < fade && original && this.tags[(slot + delay - 1) % delay] !== original - 1) mix = ramp[at]
        if (at >= hop - fade && this.tags[(slot + 1) % delay] !== original + 1) mix = ramp[hop - at]
        y += mix * (1 - floor) * (this.clean[address] - dry)
      }
      for (let c = 0; c < output.length; c++) output[c][i] = y

      if (++this.position !== hop) continue
      this.position = 0
      if (original >= 0) {
        if (!ready) this.missed++
        if (++this.played === 100) {
          if (this.missed >= 20) this.slow()
          this.played = this.missed = 0
        }
      }
      // A stopped worker must not grow a message queue for as long as the stream plays.
      if (this.pending >= 24 && !this.bypass) this.slow()
      if (this.bypass) {
        for (let c = 0; c < output.length; c++) if (left) output[c].set((input[c] ?? left).subarray(i + 1), i + 1)
        return true
      }
      this.pending++
      this.worker.postMessage({ generation: this.generation, index: this.index++, samples: this.block }, [this.block.buffer])
      this.block = this.spare ?? new Float32Array(hop)
      this.spare = undefined
    }
    return true
  }
}

registerProcessor('tally-voice', VoiceIsolation)
