import { readFileSync } from 'node:fs'
import { expect, it } from 'vite-plus/test'

const block = 480

it('matches the DPDFNet2 reference after the window, model delay and overlap, including after a reset', async () => {
  const { instance } = await WebAssembly.instantiate(readFileSync('src/player/voice/dpdfnet.wasm'))
  const model = instance.exports as {
    memory: WebAssembly.Memory, init: () => number, reset: () => void, process: () => void
  }
  const samples = new Float32Array(model.memory.buffer, model.init(), block)
  const render = () => {
    const output = new Float32Array(block * 48)
    for (let start = 0; start < output.length; start += block) {
      for (let j = 0; j < block; j++) {
        const i = start + j, t = i / 48000, angle = t * 2 * Math.PI
        const signal = .2 * Math.sin(angle * 153 * (1 + .7 * t)) + .1 * Math.cos(angle * 305 * (1 - .4 * t))
        const noise = (((i * 123457 + 1234) * 1712357 + i * i * 43215) % 65536 - 32768) / 32768
        samples[j] = signal * (.8 + .2 * Math.sin(angle * 8)) + .035 * noise
      }
      model.process()
      output.set(samples, start)
    }
    return output
  }
  const audio = render()
  // ONNX Runtime 1.32.0 with the published float32 weights. The shipped weights are half precision.
  for (const [index, sample] of [[2500, .0624321], [3540, -.0602305], [4680, .0033433], [7164, .0150691],
    [9000, .0016], [13107, .0009195], [16843, -.0007484], [21111, -.0000802]] as const) {
    expect(audio[index]).toBeCloseTo(sample, 3)
  }
  expect(Math.sqrt(audio.reduce((total, x) => total + x * x, 0) / audio.length)).toBeCloseTo(.0254182, 3)
  model.reset()
  const fresh = render()
  expect(fresh.every((sample, i) => sample === audio[i])).toBe(true)
})
