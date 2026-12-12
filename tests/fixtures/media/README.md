# Native video test media

These generated clips contain only colored rectangles. No Twitch media or account data is stored here.

- `tiles.mp4` and `tiles.m3u8` are a 24-second H.264 clip and its single-file HLS playlist, with two-second fragments and 12 frames per second. The browser fixtures reuse it as a short MP4, a recording with byte ranges and a live playlist. The initialization range is 821 bytes.
- `rolling/` uses the same format with one-second segments, a 12-frame keyframe interval and 96 seconds of video compressed with `gzip -n -9`. The test serves a moving 15-second slice to exercise longer rewind without putting retired segments back in a playlist.
- `seek.mp4.gz` contains a 70-second progressive H.264 test at a constant 450 kbps with the index after the media. Repeated padding compresses to a small fixture. The test server inflates it before answering range requests so a real decoder and demuxer must read different parts of the file.
- `silence.m4a` and `silence.m3u8` contain 24 seconds of silent mono AAC at 48 kHz. Both test audio renditions use these fragments at different addresses. The test checks the requested track and decoded video, along with a WebVTT cue.

The fixtures were made with FFmpeg’s color and drawbox filters, libx264 main profile at 192 by 108, 24-frame keyframes, no audio, and pixel format yuv420p. The HLS build used `-hls_segment_type fmp4 -hls_flags single_file -hls_time 2 -hls_list_size 0`. The seek test used `-b:v 450k -minrate 450k -maxrate 450k -bufsize 250k -x264-params nal-hrd=cbr:force-cfr=1` followed by `gzip -n -9`.
