class DictationProcessor extends AudioWorkletProcessor {
    samples = new Int16Array(sampleRate * 30);
    length = 0;
    done = false;

    constructor() {
        super();
        this.port.onmessage = () => this.finish();
    }

    finish() {
        if (this.done) return;
        this.done = true;
        const audio = this.samples.subarray(0, this.length);
        this.port.postMessage(audio, [audio.buffer]);
    }

    process(inputs) {
        if (this.done) return false;
        const channel = inputs[0]?.[0];
        const count = Math.min(channel?.length ?? 0, this.samples.length - this.length);
        for (let i = 0; i < count; i++) {
            const value = Math.max(-1, Math.min(1, channel[i]));
            this.samples[this.length++] = value * (value < 0 ? 32768 : 32767);
        }
        if (this.length === this.samples.length) this.finish();
        return !this.done;
    }
}

registerProcessor('dictation', DictationProcessor);
