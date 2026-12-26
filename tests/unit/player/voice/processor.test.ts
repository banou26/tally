import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vite-plus/test'

type Block = { index: number, generation: number, samples: Float32Array }
type Processor = {
  port: { onmessage: (event: { data: unknown }) => void }
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean
}

const script = readFileSync('src/player/voice/voice-worklet.js', 'utf8')
const quantum = 128
const hop = 480
const latency = 4800
const floor = 10 ** (-24 / 20)

// Exercise the shipped processor on the browser's clock. The worker returns a distinct, quieter signal
// five 10 ms frames behind its input, just as the network does after overlap-add.
const start = () => {
  const notices: string[] = []
  const messages: Block[] = []
  let history: Float32Array[] = []
  const worker = {
    onmessage: (_event: { data: Block }) => {},
    close: () => {},
    postMessage: (data: Block | { reset: true }) => {
      if ('reset' in data) { history = []; return }
      const block = structuredClone(data, { transfer: [data.samples.buffer] })
      history.push(block.samples.slice())
      if (history.length > 5) block.samples.set(history.shift()!.map(x => x / 2))
      messages.push(block)
    },
  }
  let work!: Processor
  runInNewContext(script, {
    AudioWorkletProcessor: class { port = { postMessage: (value: string) => notices.push(value) } },
    registerProcessor: (name: string, Type: new () => Processor) => {
      expect(name).toBe('tally-voice')
      work = new Type()
    },
  }, { timeout: 1000 })
  const send = (data: unknown) => work.port.onmessage({ data })
  const receive = (data: Block) => worker.onmessage({ data })
  send({ port: worker })
  send({ active: true })
  const render = (left: Float32Array, right: Float32Array = left) => {
    const output = [new Float32Array(quantum), new Float32Array(quantum)]
    work.process([[left, right]], [output])
    return output
  }
  return { notices, messages, render, send, receive }
}

it('keeps the 100 ms delay sample-accurate across render quanta and ring wraps, including a late block', () => {
  const { render, messages, receive, notices } = start()
  const samples = new Float32Array(quantum * 180)
  for (const n of [0, 1, 127, 128, 479, 480, 3840, 4050, 4319, 4760, 4800, 9613, 16000]) samples[n] = .8
  const result = new Float32Array(samples.length)
  let late: Block | undefined
  for (let i = 0; i < samples.length; i += quantum) {
    const [left, right] = render(samples.slice(i, i + quantum), new Float32Array(quantum))
    expect(left).toEqual(right)
    result.set(left!, i)
    for (const message of messages.splice(0)) {
      if (message.index === 13) late = message
      else receive(message)
    }
    if (late && i >= latency + 8 * hop) { receive(late); late = undefined }
  }
  const expected = new Float32Array(samples.length)
  for (let i = 0; i < samples.length - latency; i++) {
    if (!samples[i]) continue
    const missed = Math.floor(i / hop) === 8
    expected[i + latency] = samples[i]! / 2 * (missed ? 1 : (1 + floor) / 2)
  }
  expect(result).toEqual(expected)
  expect(notices).toEqual([])
})

it('drops pending audio on a seek, even when old worker replies arrive after the new sound', () => {
  const { render, messages, receive, send } = start()
  for (let i = 0; i < 32; i++) render(new Float32Array(quantum).fill(.5))
  const pending = messages.splice(0)
  expect(pending.length).toBeGreaterThan(5)
  send({ active: false })
  send({ active: true })
  for (let i = 0; i < 96; i++) {
    const [output] = render(new Float32Array(quantum))
    for (const block of messages.splice(0)) receive(block)
    if (i === 16) for (const block of pending) receive(block)
    expect(output!.some(sample => sample !== 0)).toBe(false)
  }
})

it('bounds work and restores the original stereo sound when the worker stops responding', () => {
  const { render, messages, notices } = start()
  const left = new Float32Array(quantum).fill(.2), right = new Float32Array(quantum).fill(.6)
  for (let i = 0; i < 400; i++) render(left, right)
  expect(messages.length).toBeGreaterThan(5)
  expect(messages.length).toBeLessThanOrEqual(24)
  expect(notices).toEqual(['slow'])
  expect(render(left, right)).toEqual([left, right])
})

it('switches off for consistently late output even when the queue never fills', () => {
  const { render, messages, notices, receive } = start()
  for (let i = 0; i < 450; i++) {
    render(new Float32Array(quantum))
    if (messages.length > 6) receive(messages.shift()!)
  }
  expect(notices).toEqual(['slow'])
})
