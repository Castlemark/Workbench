import { WorkbenchError } from './store.mjs';

const alias = 'nemotron-3.5-asr-streaming-0.6b';
const sampleRate = 16_000;
export const maxDictationBytes = sampleRate * 2 * 30;

export function createNemotronDictation() {
    const supported = (process.platform === 'win32' && ['x64', 'arm64'].includes(process.arch))
        || (process.platform === 'darwin' && process.arch === 'arm64');
    if (!supported) return undefined;

    let runtime;
    let download;
    let loaded;

    function initialize() {
        runtime ??= import('foundry-local-sdk').then(sdk => ({
            ...sdk,
            catalog: sdk.FoundryLocalManager.create({
                appName: 'workbench', logLevel: 'error', disableNonessentialTelemetry: true
            }).catalog
        })).catch(error => {
            runtime = undefined;
            throw new Error('Could not start Foundry Local for dictation. Check the Workbench installation.', { cause: error });
        });
        return runtime;
    }

    async function cachedModel(catalog) {
        return (await catalog.getCachedModels()).find(model => model.alias === alias);
    }

    async function status() {
        const { catalog } = await initialize();
        return { installed: Boolean(await cachedModel(catalog)) };
    }

    async function install(signal) {
        if (download) throw new WorkbenchError('SESSION_BUSY', 'Nemotron is already downloading in another chat.');
        download = (async () => {
            const { catalog } = await initialize();
            if (await cachedModel(catalog)) return;
            const model = await catalog.getModel(alias);
            await model.download(AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]));
        })();
        try {
            await download;
        } catch (error) {
            signal.throwIfAborted();
            throw new Error('Could not download Nemotron. Check your internet connection and available disk space, then try again.', { cause: error });
        } finally {
            download = undefined;
        }
        return { installed: true };
    }

    async function transcribe(audio, signal) {
        const { catalog, AudioSession, ItemQueue, Item, Request } = await initialize();
        loaded ??= (async () => {
            const model = await cachedModel(catalog);
            if (!model) throw new WorkbenchError('SETUP_REQUIRED', 'Download Nemotron before starting voice dictation.');
            await model.load();
            return model;
        })().catch(error => {
            loaded = undefined;
            throw error;
        });
        const model = await loaded;
        signal.throwIfAborted();
        const session = new AudioSession(model);
        const queue = new ItemQueue();
        try {
            for (let offset = 0; offset < audio.length; offset += 3200) {
                queue.push(Item.bytes(audio.subarray(offset, offset + 3200)));
            }
            queue.markFinished();
            const request = new Request().addItem(Item.audioDescriptor('pcm', sampleRate, 1)).addItem(queue)
                .setOptions({ additionalOptions: { language: 'auto' } });
            const stream = session.processStreamingRequest(request, {
                signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)])
            });
            const { output } = await stream.response;
            const result = output.find(item => item.type === 'speechResult');
            if (!result) throw new Error('Nemotron finished without returning a transcript result.');
            return result.text.trim();
        } finally {
            queue.dispose();
            session.dispose();
        }
    }

    return { status, install, transcribe };
}
