#!/bin/bash
# Generates the test videos (synthetic test patterns, no real footage). Needs ffmpeg with libx264.
set -euo pipefail
cd "$(dirname "$0")"
ff() { ffmpeg -v error -y "$@"; }

# GIF-style clip: 3s, 20fps, no audio, B-frames.
ff -f lavfi -i testsrc=size=480x270:rate=20:duration=3 -c:v libx264 -pix_fmt yuv420p -bf 2 test.mp4
# Video post: 20s 720p30 with B-frames and AAC audio.
ff -f lavfi -i testsrc=size=1280x720:rate=30:duration=20 -f lavfi -i sine=frequency=440:sample_rate=44100:duration=20 \
  -c:v libx264 -pix_fmt yuv420p -bf 2 -b:v 3M -c:a aac -b:a 128k -ac 1 -shortest video.mp4
# The same as a fragmented MP4 (how some sites serve video).
ff -i video.mp4 -c copy -movflags frag_keyframe+empty_moov+default_base_moof video-frag.mp4
# Hard to compress: 15s of noisy 720p30 at 5 Mbps.
ff -f lavfi -i testsrc=size=1280x720:rate=30:duration=15 -f lavfi -i sine=frequency=660:sample_rate=44100:duration=15 \
  -vf noise=alls=40:allf=t -c:v libx264 -pix_fmt yuv420p -bf 2 -b:v 5M -maxrate 5M -bufsize 10M \
  -c:a aac -b:a 128k -ac 1 -shortest noisy.mp4
ls -lh test.mp4 video.mp4 video-frag.mp4 noisy.mp4
