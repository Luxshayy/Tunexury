/**
 * Rolling frame-rate monitor. Writes nothing to the DOM; the stats overlay reads
 * `fps` on its own slow timer.
 */
export class FrameMonitor {
  constructor(windowSize = 60) {
    this.samples = new Float32Array(windowSize);
    this.index = 0;
    this.count = 0;
    this.last = 0;
    this.fps = 0;
  }

  sample(now) {
    if (this.last) {
      const dt = now - this.last;
      this.samples[this.index] = dt;
      this.index = (this.index + 1) % this.samples.length;
      this.count = Math.min(this.count + 1, this.samples.length);
      if (this.index === 0) {
        let sum = 0;
        for (let i = 0; i < this.count; i++) sum += this.samples[i];
        this.fps = sum > 0 ? Math.round((1000 * this.count) / sum) : 0;
      }
    }
    this.last = now;
  }
}
