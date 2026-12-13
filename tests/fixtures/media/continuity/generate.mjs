import { execFileSync } from 'node:child_process'

// Index the seven segments clockwise from the top, with the center bar last.
const digits = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f]
const segments = [[0, 0, 26, 6], [20, 0, 6, 26], [20, 22, 6, 26], [0, 42, 26, 6],
  [0, 22, 6, 26], [0, 0, 6, 26], [0, 20, 26, 6]]

const box = (x, y, w, h, enable = '1') => `drawbox=${x}:${y}:${w}:${h}:white:fill:enable='${enable}'`
const clock = [box(93, 39, 6, 6), box(93, 57, 6, 6)]
for (const [x, unit] of [[24, 600], [58, 60], [108, 10], [142, 1]]) {
  segments.forEach(([dx, dy, w, h], bit) => {
    const enabled = digits.flatMap((value, number) =>
      value & (1 << bit) ? [`eq(mod(floor(n/${12 * unit}),10),${number})`] : []).join('+')
    clock.push(box(x + dx, 26 + dy, w, h, enabled))
  })
}
for (let tick = 0; tick < 12; tick++) clock.push(box(24 + tick * 12, 86, 10, 4, `gte(mod(n,12),${tick})`))

for (const [name, background, tone] of [['primary', '0xaa2438', 440], ['live', '0x185ab6', 880]]) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
    ['color=' + background + ':s=192x108:r=12:d=32', ...clock].join(','),
    '-f', 'lavfi', '-i', 'sine=f=' + tone + ':r=48000:d=32',
    // Allow one 1024-sample AAC priming frame inside the 32-second timeline.
    '-af', 'atrim=end_sample=1534976,volume=0.2,asetpts=PTS+1024',
    '-c:v', 'libx264', '-profile:v', 'main', '-level', '1.0', '-pix_fmt', 'yuv420p',
    '-threads', '1', '-g', '24', '-keyint_min', '24', '-sc_threshold', '0', '-bf', '0', '-crf', '25',
    '-c:a', 'aac', '-b:a', '16k', '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file',
    '-hls_segment_filename', name + '.mp4', '-hls_time', '2', '-hls_list_size', '0', name + '.m3u8'], { cwd: import.meta.dirname })
}
