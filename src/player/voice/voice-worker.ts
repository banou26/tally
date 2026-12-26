import model from './dpdfnet.wasm?url'

type Network = {
  memory: WebAssembly.Memory
  init: () => number
  reset: () => void
  process: () => void
}

const boot = async (port: MessagePort) => {
  const file = await fetch(model, { credentials: 'omit', redirect: 'error' })
  if (!file.ok) throw Error('Voice filter unavailable.')
  const { instance } = await WebAssembly.instantiate(await file.arrayBuffer())
  const network = instance.exports as Network
  const input = new Float32Array(network.memory.buffer, network.init(), 480)
  // Compile the hot loops off the audio thread before changing the sound.
  for (let i = 0; i < 20; i++) network.process()
  network.reset()
  port.onmessage = ({ data }) => {
    if (data.reset) return network.reset()
    const samples: Float32Array = data.samples
    input.set(samples)
    network.process()
    samples.set(input)
    port.postMessage(data, [samples.buffer])
  }
  self.postMessage('ready')
}

self.onmessage = ({ data }) => {
  void boot(data).catch(() => self.postMessage('failed'))
}
