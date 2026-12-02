import { createEncoder } from './encoder-core.js';

let enc = null;

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      enc = createEncoder(m);
    } else if (m.type === 'samples') {
      enc.setSamples(new Uint8Array(m.buffer));
    } else if (m.type === 'frame') {
      enc.addFrame(new Uint8ClampedArray(m.buffer), m.x, m.y, m.w, m.h, m.delay);
      self.postMessage({ type: 'ack' });
    } else if (m.type === 'finish') {
      const bytes = enc.finish();
      self.postMessage({ type: 'done', bytes }, [bytes.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.stack) || err) });
  }
};
