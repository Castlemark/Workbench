export function installDictation({ button, input, status, token, showError }) {
    let active;
    let disabled = true;
    let recording = false;
    const supported = button.dataset.available === 'true' && Boolean(navigator.mediaDevices?.getUserMedia && globalThis.AudioWorkletNode);
    button.hidden = !supported;

    const isAvailable = () => !disabled && (!active || recording);

    function render(nextRecording = false, message = '') {
        recording = nextRecording;
        button.disabled = !isAvailable();
        button.setAttribute('aria-pressed', String(recording));
        button.title = recording ? 'Stop dictation' : 'Start dictation';
        status.textContent = message;
    }

    function release(capture) {
        clearTimeout(capture.deadline);
        capture.stream?.getTracks().forEach(track => track.stop());
        capture.node?.port.close();
        const audio = capture.audio;
        capture.stream = capture.node = capture.audio = undefined;
        if (audio && audio.state !== 'closed') {
            void audio.close().catch(error => {
                console.error('Could not close the dictation audio context:', error);
            });
        }
    }

    function cancel() {
        if (!active) return;
        const capture = active;
        active = undefined;
        capture.controller.abort();
        release(capture);
        render();
    }

    function fail(capture, message) {
        if (capture !== active) return;
        cancel();
        showError(message);
    }

    async function request(route, signal, options) {
        const response = await fetch(`/api/dictation${route}`, {
            ...options, headers: { ...options?.headers, 'X-Workbench-Token': token }, signal
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        return result;
    }

    async function transcribe(capture, audio) {
        release(capture);
        render(false, 'Transcribing on this device\u2026');
        try {
            if (!audio.byteLength) throw new Error('No audio was recorded. Try dictating again.');
            const result = await request('', capture.controller.signal, {
                method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: audio
            });
            if (capture !== active) return;
            if (!result.text) throw new Error('No speech was recognized. Try speaking clearly and closer to the microphone.');
            const position = input.selectionEnd;
            const before = input.value.slice(0, position);
            const after = input.value.slice(position);
            const insertion = `${before && !/\s$/.test(before) ? ' ' : ''}${result.text}${after && !/^\s/.test(after) ? ' ' : ''}`;
            if (input.value.length + insertion.length > input.maxLength) {
                throw new Error('The dictation does not fit in the message. Shorten the draft and try again.');
            }
            input.setRangeText(insertion, position, position, 'end');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            cancel();
            input.focus();
        } catch (error) {
            fail(capture, error.message);
        }
    }

    button.onclick = async () => {
        if (!isAvailable()) return;
        if (active) {
            render(false, 'Finishing recording\u2026');
            active.node.port.postMessage('stop');
            return;
        }
        const capture = { controller: new AbortController() };
        active = capture;
        showError(null);
        render(false, 'Checking the local dictation model\u2026');
        try {
            const { signal } = capture.controller;
            const { installed } = await request('/status', signal);
            if (capture !== active) return;
            if (!installed) {
                if (!window.confirm('Download the Nemotron speech model for offline dictation? This is a one-time download.')) {
                    cancel();
                    return;
                }
                render(false, 'Downloading Nemotron for offline dictation\u2026');
                await request('/install', signal, { method: 'POST' });
                if (capture !== active) return;
                cancel();
                render(false, 'Nemotron is ready. Select the microphone to start dictation.');
                return;
            }
            render(false, 'Waiting for the microphone\u2026');
            capture.audio = new AudioContext({ sampleRate: 16_000 });
            await capture.audio.resume();
            if (capture !== active) return;
            if (capture.audio.sampleRate !== 16_000) throw new Error('This browser does not support the audio format needed for dictation.');
            capture.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            if (capture !== active) {
                release(capture);
                return;
            }
            await capture.audio.audioWorklet.addModule('/dictation-processor.mjs');
            if (capture !== active) return;
            const node = new AudioWorkletNode(capture.audio, 'dictation', { channelCount: 1, channelCountMode: 'explicit' });
            capture.node = node;
            node.port.onmessage = event => void transcribe(capture, event.data);
            node.onprocessorerror = () => fail(capture, 'The microphone stopped recording. Try dictating again.');
            for (const track of capture.stream.getAudioTracks()) {
                track.addEventListener('ended', () => fail(capture, 'The microphone disconnected. Try dictating again.'), { once: true });
            }
            capture.audio.createMediaStreamSource(capture.stream).connect(node).connect(capture.audio.destination);
            capture.deadline = setTimeout(() => fail(capture, 'The recording did not finish. Try dictating again.'), 33_000);
            render(true, 'Listening\u2026 Select the microphone again to stop.');
        } catch (error) {
            const message = {
                NotAllowedError: 'Microphone access was denied. Allow it in your browser and try again.',
                NotFoundError: 'No microphone was found. Connect a microphone and try again.',
                NotReadableError: 'The microphone could not be opened. Check your system microphone settings.'
            }[error.name] ?? error.message;
            fail(capture, message);
        }
    };

    render();
    return {
        cancel,
        isAvailable,
        setDisabled(value) {
            disabled = !supported || value;
            if (disabled) cancel();
            if (!active) render();
        }
    };
}
