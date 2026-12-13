# Playback continuity fixtures

These synthetic clips share a 32-second timeline. The clock shows minutes and seconds. Each tick below it represents one frame at 12 fps. Sample a corner for the source color.

| Playlist | Background | Mono tone | MP4 bytes |
| --- | --- | --- | --- |
| `primary.m3u8` | Red | 440 Hz | 114799 |
| `live.m3u8` | Blue | 880 Hz | 125698 |

Both use 192 × 108 H.264 Main and 48 kHz AAC-LC (`avc1.4d400a,mp4a.40.2`). Each playlist starts at sequence zero and contains 16 independent two-second fragments. Use each playlist’s own byte ranges. The initialization range is `1324@0` in both files. The first video frame in every fragment is a keyframe at exactly `2 × index` seconds. AAC packet boundaries match between sources and fall within 16 ms of the video boundary.

Regenerate and check from this directory with Node 24 and FFmpeg 9.1 with libx264.

```sh
~/dev/agent/rigs/capped-run/capped.sh tally-clock-build node generate.mjs
~/dev/agent/rigs/capped-run/capped.sh tally-clock-check sh -ec '
  for f in primary live
  do
    ffmpeg -v error -xerror -i "$f.m3u8" -f null -
    ffprobe -v error -count_frames -show_entries stream=codec_name,start_time,duration,nb_read_frames "$f.mp4"
  done'
```

Each file decoded to 384 video frames and 1500 audio frames, with both tracks starting at zero. A one-second sample inside every fragment measured the expected tone above -35 dBFS and the other tone below -106 dBFS.
