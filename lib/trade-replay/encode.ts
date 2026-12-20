import { BufferTarget, CanvasSource, Mp4OutputFormat, Output, canEncodeVideo } from 'mediabunny';
import { replayTiming } from './timing';
import { landscape, makeTemplate } from './template';
import type { Replay } from './model';

export async function encodeReplay(data: Replay, progress: (percent: number) => void, signal: AbortSignal) {
  const { width, height, fps } = landscape;
  const { exportSeconds: duration } = replayTiming(data);
  const bitrate = 7_000_000;
  if (!(await canEncodeVideo('avc', { width, height, bitrate }))) {
    throw new Error('H.264 export is unavailable here. Try Chrome on localhost or HTTPS.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas unavailable.');
  const render = makeTemplate(data);
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const video = new CanvasSource(canvas, { codec: 'avc', bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(video, { frameRate: fps });
  await output.start();
  try {
    for (let i = 0; i < fps * duration; i++) {
      signal.throwIfAborted();
      render(ctx, i / fps);
      await video.add(i / fps, 1 / fps);
      if (i % 8 === 0) {
        progress(Math.floor((i * 100) / (fps * duration)));
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    await output.finalize();
    return new Blob([target.buffer!], { type: 'video/mp4' });
  } catch (error) {
    await output.cancel();
    throw error;
  }
}
