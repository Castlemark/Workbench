import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { replaySavedTurns, sessionTurnStatus } from './session-status.mjs';
import { activitySummary, clip } from './agent-presentation.mjs';
import { eventNormalizer, normalizeEvent, pickerModelId, replayable, replayNormalizer } from './agent-events.mjs';
import { createTurnEdits } from './agent-turn-edits.mjs';
import { generatedTurnId, readGeneratedTurn } from './generated-request.mjs';
import { createLanguageTool } from './language-tool.mjs';
import { createPrerequisiteDownload } from './prerequisite-download.mjs';
import { desktopPolicyBlock } from './computer-use-profile.mjs';
import { desktopApprovalForm } from './desktop-approval.mjs';
import { readHandoffDraft } from './markdown.mjs';
import { createChatMediaStore } from './chat-media-store.mjs';
import { isChatImage, maxChatAttachments, maxChatAttachmentBytes, maxChatFileBytes } from './chat-attachment-limits.mjs';

import { WorkbenchError as AgentError, requireValue } from './errors.mjs';
export { WorkbenchError as AgentError } from './errors.mjs';

export const agentModes = ['interactive', 'plan', 'autopilot'];
export const permissionModes = ['manual', 'assisted', 'allow-all'];
const humanDecision = { outcome: 'prompted_user', source: 'human_response', surface: 'sdk', responseCapability: 'interactive' };
const assistedDecision = { outcome: 'auto_approved', source: 'assisted_approval', surface: 'sdk', responseCapability: 'interactive' };
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const maxBufferedEvents = 5000;
const reasoningSummary = 'detailed';
const slashCommands = {
    context: { outcome: 'text' },
    usage: { outcome: 'text' },
    rename: { outcome: 'text', input: 'name' },
    research: { outcome: 'agent-prompt', input: 'topic' }
};
const planNames = {
    free: 'Copilot Free', edu: 'Copilot Education', pro: 'Copilot Pro', pro_plus: 'Copilot Pro+',
    business: 'Copilot Business', enterprise: 'Copilot Enterprise', access: 'Copilot Access', max: 'Copilot Max'
};

function sessionIdText(value) {
    return typeof value === 'string' && /^[\w.-]{1,200}$/.test(value);
}

async function savedSessionHistory(sessionId) {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(sessionId)) return [];
    const file = path.join(process.env.COPILOT_HOME || path.join(homedir(), '.copilot'), 'session-state', sessionId, 'events.jsonl');
    let journal;
    try {
        journal = await readFile(file, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
    return journal.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
}

export function validateSettings(settings, catalog) {
    requireValue(settings && typeof settings === 'object' && !Array.isArray(settings), 'Settings must be an object.');
    requireValue(Object.keys(settings).every(key => ['agent', 'mode', 'permissionMode', 'model', 'effort', 'contextTier'].includes(key)), 'Unexpected setting.');
    const { agent = null, mode = 'interactive', permissionMode = 'manual', model = null, effort = null, contextTier = null } = settings;
    requireValue(agentModes.includes(mode), 'Unknown agent mode.');
    requireValue(permissionModes.includes(permissionMode), 'Unknown permission mode.');
    requireValue(agent === null || catalog.agents.some(candidate => candidate.name === agent), 'Unknown agent profile.');
    const modelInfo = model === null ? null : catalog.models.find(candidate => candidate.id === model);
    requireValue(model === null || modelInfo, 'Unknown model.');
    requireValue(effort === null || (efforts.includes(effort) && modelInfo?.efforts.includes(effort)), 'This model does not support that reasoning effort.');
    requireValue(contextTier === null || (typeof contextTier === 'string' && Object.hasOwn(modelInfo?.contextSizes ?? {}, contextTier)),
        'This model does not support that context size.');
    return { agent, mode, permissionMode, model, effort, contextTier };
}

// Keeps only resumed-session settings the pickers can represent; the rest fall back to defaults.
export function tolerantSettings(raw, catalog) {
    const model = catalog.models.find(candidate => candidate.id === raw.model);
    return {
        agent: catalog.agents.some(candidate => candidate.name === raw.agent) ? raw.agent : null,
        mode: agentModes.includes(raw.mode) ? raw.mode : 'interactive',
        permissionMode: permissionModes.includes(raw.permissionMode) ? raw.permissionMode : 'manual',
        model: model ? model.id : null,
        effort: model?.efforts.includes(raw.effort) ? raw.effort : null,
        contextTier: Object.hasOwn(model?.contextSizes ?? {}, raw.contextTier) ? raw.contextTier : null
    };
}

export function validateAttachments(attachments, fileReferences) {
    requireValue(attachments === undefined || (Array.isArray(attachments) && attachments.length <= maxChatAttachments),
        `Attach at most ${maxChatAttachments} files.`);
    let totalBytes = 0;
    return (attachments ?? []).map(item => {
        if (item && Object.hasOwn(item, 'reference')) {
            const registered = typeof item.reference === 'string' && fileReferences?.get(item.reference);
            requireValue(registered && Object.keys(item).length === 1, 'This file reference is unavailable. Attach the file again.');
            return registered;
        }
        requireValue(item && typeof item.name === 'string' && item.name.length <= 200 && typeof item.mimeType === 'string'
            && item.mimeType.length <= 200 && typeof item.data === 'string', 'Invalid attachment.');
        const bytes = Buffer.from(item.data, 'base64');
        const image = isChatImage(item.mimeType);
        requireValue(bytes.length > 0 && bytes.length <= (image ? maxChatAttachmentBytes : maxChatFileBytes),
            `Attachment "${item.name}" must be 1 byte to ${image ? 18 : 10} MB.`);
        totalBytes += bytes.length;
        requireValue(totalBytes <= maxChatAttachmentBytes, 'Attachments must be at most 18 MB in total.');
        return { name: path.basename(item.name).replace(/[^\w.\- ]/g, '_') || 'attachment', mimeType: item.mimeType, bytes };
    });
}

function modelPricing(prices, batchSize, unit) {
    if (!prices || !Number.isSafeInteger(batchSize) || batchSize <= 0 || !['ai_credits', 'nano_aiu'].includes(unit)) {
        return null;
    }
    const rates = {
        input: prices.inputPrice, output: prices.outputPrice,
        cacheRead: prices.cacheReadPrice ?? prices.cachePrice, cacheWrite: prices.cacheWritePrice
    };
    const divisor = unit === 'nano_aiu' ? 1e9 : 1;
    const credits = Object.fromEntries(Object.entries(rates)
        .filter(([, rate]) => Number.isFinite(rate) && rate >= 0)
        .map(([name, rate]) => [name, rate / divisor]));
    return Object.keys(credits).length ? { batchSize, credits } : null;
}

function modelContextSizes(prices) {
    const standard = prices?.maxPromptTokens ?? prices?.contextMax;
    const long = prices?.longContext?.maxPromptTokens ?? prices?.longContext?.contextMax;
    return Number.isSafeInteger(standard) && standard > 0 && Number.isSafeInteger(long) && long > standard
        ? { default: standard, long_context: long } : null;
}

function modelListNotices(model) {
    const retirement = model.infoMessages?.find(notice => notice.code === 'model_pending_deprecation');
    const promo = model.billing?.promo;
    const discount = promo?.discountPercent;
    return {
        retirement: retirement?.message ? clip(retirement.message, 300) : null,
        promotion: Number.isFinite(discount) && discount > 0 && discount <= 100
            && (promo.startsAt == null || Date.parse(promo.startsAt) <= Date.now())
            && (promo.endsAt == null || Date.parse(promo.endsAt) > Date.now())
            ? { discount, endsAt: promo.endsAt ?? null, message: clip(promo.message ?? '', 300) } : null
    };
}

export function createAgentHub({ repo, attachmentDirectory, createClient, agentBrowser, languageAdapters, loadTypeScript, roslynDirectory, dotnetScopeFile, dotnetHost, readSavedHistory = savedSessionHistory, preferences = { load: async () => ({}), save: async () => {} }, computerUse, desktopProfile, isWorkflowChat, submitWayfinderResult, submitWayfinderResearchResult, chartWayfinderResearch, interruptWayfinderResearch, log = () => {} }) {
    const chatMedia = createChatMediaStore();
    const fileReferences = new Map();
    const languageTool = createLanguageTool({ repo, languageAdapters, loadTypeScript, roslynDirectory, dotnetScopeFile,
        chooseDotnetScope, approveLargerPage, dotnetHost, runDownload, log });
    let clientPromise;
    let catalogPromise;
    let pricingPromise;
    let modelPrices;
    let fusionTier;
    const fusionRoutingIds = new Set();
    const live = new Map();
    const restartingConversations = new Set();
    const sendingTurns = new Map();
    const hasDelivery = entry => sendingTurns.has(entry.sessionId) || entry.deliveries > 0;
    const attaching = new Map();
    const savedStatuses = new Map();
    // Test harness only: neither effective policy nor a compatible plugin is available to the production host.
    const acquisition = computerUse?.fixture;
    let computerUseEnabled = false;
    let fixtureEpoch = 0;
    let desktopEpoch = 0;
    const fixtureIds = new Set();
    const closingDesktopSessions = new Map();

    function fixturePolicyBlock() {
        let policy;
        try { policy = computerUse?.policy?.(); } catch { /* No trustworthy policy result. */ }
        return policy === 'allowed' ? undefined : policy === 'denied' ? 'Managed policy denies the desktop computer use experiment.'
            : 'Workbench could not determine whether managed policy permits the desktop computer use experiment.';
    }

    async function fixtureAvailability() {
        if (typeof computerUse?.createFixtureClient !== 'function') return { reason: 'No fake SDK client is configured.' };
        const asset = await acquisition.state();
        const reason = fixturePolicyBlock() ?? (asset.state === 'installed' ? undefined : asset.message);
        return reason ? { reason } : { directory: acquisition.fixtureDirectory };
    }

    async function computerUseState() {
        const { directory, reason } = await fixtureAvailability();
        return { enabled: computerUseEnabled, available: Boolean(directory), reason };
    }

    async function setComputerUseEnabled(enabled) {
        requireValue(typeof enabled === 'boolean', 'Choose whether to enable the desktop computer use fixture.');
        if (enabled) {
            const epoch = fixtureEpoch;
            const { reason } = await fixtureAvailability();
            requireValue(!reason, reason);
            requireValue(epoch === fixtureEpoch && !closingDesktopSessions.size, 'The fixture session is closing.', 'SESSION_BUSY');
            computerUseEnabled = true;
        } else {
            computerUseEnabled = false;
            fixtureEpoch += 1;
            for (const [id, entry] of live) if (entry.fixture) void release(id);
            await Promise.all(closingDesktopSessions.values());
        }
        return computerUseState();
    }

    function requireOpenFixture(entry) {
        requireValue(live.get(entry.sessionId) === entry, 'The desktop computer use fixture session was closed.', 'NOT_FOUND');
        const reason = fixturePolicyBlock();
        if (reason) {
            void release(entry.sessionId);
            throw new AgentError('FORBIDDEN', reason);
        }
    }

    function client() {
        clientPromise ??= (async () => {
            const created = await createClient({ workingDirectory: repo, logLevel: 'error' });
            await created.start();
            return created;
        })().catch(error => {
            clientPromise = undefined;
            throw new AgentError('AGENT_UNAVAILABLE', `Cannot start Copilot: ${error.message}`);
        });
        return clientPromise;
    }

    async function warmClient() {
        await client();
    }

    async function catalog({ includePricing = true } = {}) {
        const options = await loadCatalog();
        let defaults = {};
        try {
            const saved = await preferences.load() ?? {};
            try {
                defaults = validateSettings(saved, options);
            } catch {
                if (permissionModes.includes(saved.permissionMode)) defaults = { permissionMode: saved.permissionMode };
            }
        } catch (error) {
            log(`Loading chat preferences failed: ${error.message}`);
        }
        return { ...options, defaults, ...(includePricing ? { models: await pricedModels(options.models) } : {}) };
    }

    function pricedModels(models) {
        if (!models.some(model => modelPrices.has(model.id))) return models;
        pricingPromise ??= (async () => {
            try {
                const { units } = await (await client()).rpc.models.listTokenPriceUnits();
                const priceUnits = new Map(units.map(({ modelId, unit }) => [modelId, unit]));
                return models.map(model => {
                    const prices = modelPrices.get(model.id);
                    const unit = priceUnits.get(model.id);
                    return { ...model, pricing: modelPricing(prices, prices?.batchSize, unit),
                        longContextPricing: modelPricing(prices?.longContext, prices?.batchSize, unit) };
                });
            } catch (error) {
                log(`Model pricing unavailable: ${error.message}`);
                return models;
            }
        })();
        return pricingPromise;
    }

    async function remember(settings, rememberPermissionMode) {
        try {
            await preferences.save(settings, { rememberPermissionMode });
        } catch (error) {
            log(`Saving chat preferences failed: ${error.message}`);
        }
    }

    async function loadCatalog() {
        catalogPromise ??= (async () => {
            const copilot = await client();
            const [auth, { models, auto }, discovered] = await Promise.all([
                copilot.getAuthStatus(),
                copilot.rpc.models.list(),
                copilot.rpc.agents.discover({ projectPaths: [repo] })
            ]);
            const fusionTiers = ['standard', 'high', 'max'].map(tier =>
                auto?.tiers.find(route => route.fusionTier === tier && route.status.enabled && route.status.pickerVisible)
            ).filter(Boolean);
            const fusion = fusionTiers[0];
            fusionTier = fusion?.fusionTier;
            for (const route of auto?.tiers ?? []) {
                if (route.fusionTier) fusionRoutingIds.add(route.id);
            }
            modelPrices = new Map(models.filter(model => model.billing?.tokenPrices)
                .map(model => [model.id, model.billing.tokenPrices]));
            return {
                auth: { authenticated: Boolean(auth.isAuthenticated), login: auth.login ?? null, message: auth.statusMessage ?? null },
                models: [...(fusion ? [{
                    id: 'fusion', name: 'Copilot Fusion', description: 'Picks or combines models to suit your task.',
                    efforts: [], defaultEffort: null, contextSizes: null, pricing: null, longContextPricing: null,
                    ...modelListNotices(fusion)
                }] : []), ...models.filter(model => model.id !== 'fusion' && model.policy?.state !== 'disabled').map(model => {
                    const prices = model.billing?.tokenPrices;
                    return {
                        id: model.id, name: model.name ?? model.id,
                        efforts: model.capabilities?.supports?.reasoningEffort ? model.supportedReasoningEfforts ?? [] : [],
                        defaultEffort: model.defaultReasoningEffort ?? null,
                        ...modelListNotices(model),
                        contextSizes: modelContextSizes(prices),
                        pricing: null, longContextPricing: null
                    };
                })],
                agents: discovered.agents.filter(agent => agent.userInvocable !== false).map(agent => ({
                    name: agent.name, displayName: agent.displayName ?? agent.name, description: clip(agent.description, 300)
                }))
            };
        })().catch(error => {
            catalogPromise = undefined;
            throw error instanceof AgentError ? error : new AgentError('AGENT_UNAVAILABLE', `Cannot load Copilot options: ${error.message}`);
        });
        return catalogPromise;
    }

    function transcriptEvent(raw, previousStatus, seq) {
        const data = raw.type === 'assistant.turn_start' && previousStatus === 'stopped'
            ? { ...raw.data, resumed: true } : raw.data;
        return { ...raw, data, seq };
    }

    function emit(entry, raw, record = true) {
        if (entry.replaying) {
            entry.replaying.push({ event: raw });
            return;
        }
        const previousStatus = entry.status;
        const researchAgentEvent = Boolean(raw.agentId && entry.researchAgentIds?.has(raw.agentId));
        const status = researchAgentEvent ? previousStatus : sessionTurnStatus(previousStatus, raw.type);
        const resume = raw.type === 'assistant.turn_start' && entry.queuedFromStopped;
        if (!researchAgentEvent && (raw.type === 'assistant.turn_start' || raw.type === 'session.idle' || raw.type === 'abort')) {
            entry.lastTurnEvent = raw;
            entry.queuedFromStopped = false;
        }
        if (previousStatus === 'stopped' && status === 'busy') entry.summary = null;
        entry.status = status;
        entry.summary = activitySummary(raw) ?? entry.summary;
        if (raw.type === 'abort' && !researchAgentEvent) cancelInteractions(entry);
        if (raw.type === 'permission.requested' && !researchAgentEvent) {
            if (!raw.data.researchRequest && raw.data.assisted?.recommendation === 'approve' && entry.session) {
                approveAssisted(entry, raw);
            } else {
                entry.pending.set(raw.data.requestId, { kind: 'permission', data: raw.data });
            }
        } else if (raw.type === 'permission.completed' && !researchAgentEvent) {
            entry.pending.delete(raw.data.requestId);
            entry.assisting.delete(raw.data.requestId);
        } else if (raw.type === 'session.model_change' && !researchAgentEvent) {
            entry.settings = { ...entry.settings, model: raw.data.model, effort: raw.data.effort,
                contextTier: raw.data.contextTier === undefined && raw.data.model === entry.settings.model
                    ? entry.settings.contextTier : raw.data.contextTier ?? null };
        } else if (raw.type === 'session.mode_changed' && !researchAgentEvent) {
            entry.settings = { ...entry.settings, mode: raw.data.mode };
        } else if (raw.type === 'session.permissions_changed' && !researchAgentEvent) {
            entry.settings = { ...entry.settings, permissionMode: raw.data.permissionMode };
        }
        if (!record) return;
        const event = transcriptEvent(raw, resume ? 'stopped' : previousStatus, entry.seq += 1);
        // Usage notifications invalidate live metrics, not the transcript.
        if (replayable(raw)) {
            entry.events.push(event);
            if (entry.events.length > maxBufferedEvents) {
                entry.events.splice(0, entry.events.length - maxBufferedEvents);
            }
        }
        for (const listener of entry.listeners) {
            listener(event);
        }
        if (entry.researchParent && !raw.agentId) {
            const parent = live.get(entry.researchParent.parentSessionId);
            const requestKinds = { 'permission.requested': 'permission', 'workbench.input': 'input',
                'workbench.plan': 'plan', 'workbench.download': 'download', 'workbench.desktopApproval': 'desktopApproval' };
            if (parent && !requestKinds[raw.type]) {
                emit(parent, { ...raw, agentId: entry.sessionId,
                    data: { ...raw.data, parentToolCallId: entry.researchParent.toolCallId } });
            }
            if (parent && raw.data?.requestId) {
                const requestId = `research:${entry.sessionId}:${raw.data.requestId}`;
                const kind = requestKinds[raw.type];
                if (kind) {
                    const data = { ...raw.data, requestId, researchRequest: true };
                    emit(parent, { ...raw, id: randomUUID(), data });
                    parent.pending.set(requestId, { kind, data, researchSessionId: entry.sessionId,
                        originalRequestId: raw.data.requestId });
                } else if (['permission.completed', 'workbench.resolved'].includes(raw.type)) {
                    parent.pending.delete(requestId);
                    emit(parent, { ...raw, id: randomUUID(), data: { ...raw.data, requestId } });
                }
            }
            if (['session.idle', 'abort', 'session.error', 'session.shutdown', 'workbench.released'].includes(raw.type)) {
                void endResearch(entry, raw.data?.message ?? `Research session ended (${raw.type}) without recording a result.`);
            }
        }
    }

    function endResearch(entry, reason) {
        if (!entry.researchParent) return;
        if (entry.researchEnding) return entry.researchEnding;
        entry.researchEnding = finishResearch(entry, reason);
        return entry.researchEnding;
    }

    async function finishResearch(entry, reason) {
        let outcome;
        try {
            outcome = await interruptWayfinderResearch?.(entry.sessionId, reason);
        } catch (error) {
            outcome = { error: `Research lifecycle save failed: ${error.message}; inspect its ticket and dashboard claim before retrying.` };
            log(outcome.error);
        }
        const parent = live.get(entry.researchParent.parentSessionId);
        if (parent) emit(parent, { id: randomUUID(), timestamp: new Date().toISOString(),
            type: outcome && outcome.status !== 'completed' ? 'subagent.failed' : 'subagent.completed',
            data: { toolCallId: entry.researchParent.toolCallId, error: outcome?.error, cancelled: false } });
    }

    // In assisted mode the runtime's judge only recommends; the client applies the approval.
    function approveAssisted(entry, raw) {
        const { requestId } = raw.data;
        entry.assisting.add(requestId);
        entry.session.rpc.permissions.handlePendingPermissionRequest({ requestId, result: { kind: 'approve-once' }, decisionContext: assistedDecision })
            .then(() => entry.assisting.delete(requestId), () => {
                // Only fall back while the runtime still waits on this request.
                if (!entry.assisting.delete(requestId) || entry.pending.has(requestId)) {
                    return;
                }
                const data = { ...raw.data, assisted: { recommendation: 'error', reason: 'Automatic approval failed.' } };
                entry.pending.set(requestId, { kind: 'permission', data });
                emit(entry, { ...raw, id: randomUUID(), data });
            });
    }

    function handle(entry, event) {
        if (entry.fixture && live.get(entry.sessionId) !== entry) return;
        if (entry.replaying) {
            entry.replaying.push({ event, runtime: true });
            return;
        }
        const normalized = entry.normalize(event);
        const turnDiff = entry.turnEdits.complete(event);
        if (normalized) {
            if (turnDiff) normalized.data.turnDiff = turnDiff;
            if (event.type === 'user.message') {
                log(`[DEBUG-chat-delivery] ${JSON.stringify({ sessionId: entry.sessionId,
                    stage: 'transcript-published', runtimeTimestamp: event.timestamp })}`);
            }
            emit(entry, normalized);
        }
    }

    function interactionEvent(entry, type, data) {
        emit(entry, { type: `workbench.${type}`, id: randomUUID(), timestamp: new Date().toISOString(), data });
    }

    function registerInteraction(entry, kind, data, { resolve, decide, cancel } = {}, requestId = randomUUID()) {
        const pending = { kind, data: { requestId, ...data }, resolve, decide };
        if (cancel) pending.cancel = closing => cancel(pending, closing === true);
        entry.pending.set(requestId, pending);
        interactionEvent(entry, kind, pending.data);
        return pending;
    }

    function settleInteraction(entry, pending, outcome, answer) {
        const { kind, data: { requestId } } = pending;
        if (entry.pending.get(requestId) !== pending) return;
        entry.pending.delete(requestId);
        pending.resolve?.(answer);
        interactionEvent(entry, 'resolved', { requestId, kind, ...outcome });
    }

    function cancelInteractions(entry, closing = false) {
        for (const pending of entry.pending.values()) pending.cancel?.(closing);
    }

    function interaction(kind, toData, cancellation) {
        return (request, invocation) => {
            const entry = live.get(invocation.sessionId);
            if (!entry) {
                throw new AgentError('NOT_FOUND', 'Session is not attached.');
            }
            requireValue(!entry.summarizing, 'This completion-summary turn does not accept interactive requests.', 'SESSION_BUSY');
            return new Promise(resolve => {
                registerInteraction(entry, kind, toData(request),
                    { resolve, cancel: pending => settleInteraction(entry, pending, { dismissed: true }, cancellation) },
                    request.requestId ?? undefined);
            });
        };
    }

    const onUserInputRequest = interaction('input',
        request => ({ question: request.question, choices: request.choices ?? [], allowFreeform: request.allowFreeform !== false }),
        { answer: 'The user closed this session.', wasFreeform: true });
    function chooseDotnetScope(choices, invocation) {
        return chooseLanguageOption({
            question: 'Choose a .NET solution or project to analyze.', choices, dotnetScope: true
        }, invocation);
    }

    async function approveLargerPage({ request, scope, limit }, invocation) {
        const target = request.file ?? scope.projects[0] ?? 'the active project';
        const answer = await chooseLanguageOption({
            question: `Allow up to ${limit} results per list once for ${request.operation} in ${target}?`,
            choices: ['Allow once', 'Keep standard page'], languagePage: true
        }, invocation);
        return answer === 'Allow once';
    }

    async function chooseLanguageOption(data, invocation) {
        const entry = live.get(invocation?.sessionId);
        const signal = invocation?.signal;
        if (!entry || entry.summarizing || signal?.aborted) return null;
        const { promise, resolve } = Promise.withResolvers();
        const pending = registerInteraction(entry, 'input', { ...data, allowFreeform: false }, {
                resolve: answer => resolve(answer.dismissed ? null : answer.answer),
                cancel: request => {
                    const outcome = { dismissed: true };
                    settleInteraction(entry, request, outcome, outcome);
                }
            });
        signal?.addEventListener('abort', pending.cancel, { once: true });
        try {
            if (signal?.aborted) pending.cancel();
            return await promise;
        } finally {
            signal?.removeEventListener('abort', pending.cancel);
        }
    }

    const onExitPlanModeRequest = interaction('plan',
        request => ({ summary: request.summary, plan: clip(request.planContent ?? '', 20000), actions: request.actions ?? [], recommendedAction: request.recommendedAction ?? null }),
        { approved: false });

    async function runDownload({ sessionId, toolCallId, signal: invocationSignal } = {}, { title, reason, source, action }, perform) {
        const entry = live.get(sessionId);
        const label = action === 'build' ? 'Build' : action === 'restore' ? 'Restore' : 'Download';
        const context = action ? { action } : {};
        requireValue(entry && !entry.summarizing, `${label} consent requires an interactive chat.`);
        if (invocationSignal?.aborted) throw new Error(`${label} cancelled.`);
        const download = createPrerequisiteDownload({ action }, perform, {
            signal: invocationSignal,
            onProgress(phase) {
                pending.data = { ...pending.data, phase };
                interactionEvent(entry, 'download-progress', pending.data);
            }
        });
        const finish = (request, outcome) => settleInteraction(entry, request, { outcome, ...context });
        const pending = registerInteraction(entry, 'download', { title, reason, source, toolCallId, ...context }, {
            decide: download.answer,
            cancel(request, closing) {
                download.cancel();
                if (closing) finish(request, 'cancelled');
            }
        });
        try {
            return await download.completion;
        } finally {
            finish(pending, download.outcome);
        }
    }

    function sessionConfig(settings) {
        return {
            workingDirectory: repo, enableConfigDiscovery: true, streaming: true, interactiveUser: true,
            clientName: 'workbench', reasoningSummary, includeSubAgentStreamingEvents: true,
            tools: [...(agentBrowser?.tools ?? []), languageTool, ...(submitWayfinderResult ? [{
                name: 'workbench_wayfinder_result',
                description: 'Submit a proposed result for a Wayfinder decision claimed by this session. For parallel runs, include the exact ticketSource. To revise before user confirmation, resubmit the complete proposal for the same ticket; it replaces the previous proposal. This does not resolve it; the user must confirm. Never edit tracker files directly.',
                parameters: {
                    type: 'object', additionalProperties: false, required: ['answer'],
                    properties: {
                        answer: { type: 'string' },
                        ticketSource: { type: 'string' },
                        resolvedFog: { type: 'array', items: { type: 'string' } },
                        newTickets: { type: 'array', items: { type: 'object', additionalProperties: false,
                            required: ['title', 'question', 'type', 'blockedBy'], properties: {
                                title: { type: 'string' }, question: { type: 'string' },
                                type: { type: 'string', enum: ['research', 'prototype', 'grilling', 'task'] },
                                blockedBy: { type: 'array', items: { type: 'integer' } }
                            } } },
                        invalidatedTicketSources: { type: 'array', items: { type: 'string' } },
                        outOfScopeTicketSources: { type: 'array', items: { type: 'string' } }
                    }
                },
                handler: async (args, invocation) => JSON.stringify(await submitWayfinderResult(invocation.sessionId, args))
            }] : []), ...(submitWayfinderResearchResult ? [{
                name: 'workbench_wayfinder_research_result',
                description: 'Record completed, failed, or interrupted local Wayfinder charting research for this claimed ticket. Never push or publish.',
                parameters: {
                    type: 'object', additionalProperties: false, required: ['status'],
                    properties: {
                        status: { type: 'string', enum: ['completed', 'failed', 'interrupted'] },
                        findings: { type: 'string' },
                        artifactPath: { type: 'string' },
                        error: { type: 'string' }
                    }
                },
                handler: async (args, invocation) => JSON.stringify(await submitWayfinderResearchResult(invocation.sessionId, args))
            }] : []), ...(chartWayfinderResearch ? [{
                name: 'workbench_wayfinder_chart',
                description: 'Link the local Wayfinder map and dispatch eligible research during charting. Call as soon as the map and question tickets are saved. Does not confirm or advance the workflow.',
                parameters: { type: 'object', additionalProperties: false, required: ['trackerFolder'],
                    properties: { trackerFolder: { type: 'string' } } },
                handler: async (args, invocation) => {
                    const state = await chartWayfinderResearch(invocation.sessionId, args);
                    const work = state.items.find(work => work.sessionId === invocation.sessionId
                        || work.deliverySessionId === invocation.sessionId);
                    if (!work || work.trackerFolder !== args.trackerFolder || !work.project) {
                        throw new Error('Charting did not return the linked Wayfinder tracker.');
                    }
                    return JSON.stringify({ trackerFolder: work.trackerFolder, research: work.wayfinderResearch ?? [],
                        mapIssues: work.project.wayfinderMapIssues });
                }
            }] : [])],
            onUserInputRequest, onExitPlanModeRequest,
            // Registering a handler tells the runtime someone can approve; without it every request is denied.
            // "no-result" leaves the request pending so the chat's permission card answers it.
            onPermissionRequest: () => ({ kind: 'no-result' }),
            hooks: {
                onPreToolUse: (input, { sessionId }) => {
                    if (input.sessionId === sessionId) {
                        const entry = live.get(sessionId);
                        if (entry?.roadmapProposal) return { permissionDecision: 'deny', permissionDecisionReason: 'Roadmap proposals must not use tools.' };
                        return entry?.turnEdits.before(input);
                    }
                },
                onPostToolUse: (input, { sessionId }) => {
                    if (input.sessionId === sessionId) return live.get(sessionId)?.turnEdits.after(input);
                }
            },
            permissionMode: settings.permissionMode,
            ...(settings.model ? { model: settings.model } : {}),
            ...(settings.model === 'fusion' ? { capi: { fusionTier } } : {}),
            ...(settings.effort ? { reasoningEffort: settings.effort } : {}),
            ...(settings.contextTier ? { contextTier: settings.contextTier } : {}),
            ...(settings.agent ? { agent: settings.agent } : {})
        };
    }

    async function register(sessionId, open, settings, replaying, fixture, connection = {}) {
        const entry = {
            sessionId, session: null, events: [], listeners: new Set(), pending: new Map(), assisting: new Set(),
            status: 'idle', seq: 0, historyKey: randomUUID(), settings, deliveries: 0, compacting: false, replaying,
            normalize: eventNormalizer(fusionRoutingIds, {
                attachment: (item, name) => chatMedia.attachment(sessionId, item, name)
            }), turnEdits: createTurnEdits(path.resolve(repo), log), fixture, connection
        };
        live.set(sessionId, entry);
        try {
            const opening = open(event => {
                if (ownsConnection(entry, connection)) handle(entry, event);
            });
            entry.opening = opening;
            entry.session = await opening;
        } catch (error) {
            if (live.get(sessionId) === entry) live.delete(sessionId);
            throw error;
        }
        return entry;
    }

    async function resume(sessionId, progress, workflowChat, standard) {
        const startedAt = performance.now();
        const copilot = await client();
        const clientMs = performance.now() - startedAt;
        let entry;
        let opening;
        let connection;
        try {
            let permissionMode = 'manual';
            const userChat = isWorkflowChat?.(sessionId) ?? workflowChat;
            if (userChat) {
                try {
                    const saved = (await preferences.load())?.permissionMode;
                    if (permissionModes.includes(saved)) permissionMode = saved;
                } catch (error) {
                    log(`Loading chat preferences failed: ${error.message}`);
                }
            }
            connection = await selectChatProfile(!standard && userChat);
            const replaying = [];
            const attachStartedAt = performance.now();
            const attached = opening = register(sessionId, onEvent => {
                requireCurrentProfile(connection);
                return (connection.client ?? copilot).resumeSession(sessionId, {
                    ...sessionConfig({ permissionMode }), onEvent, ...(connection.client && desktopElicitation(sessionId, connection))
                });
            }, { permissionMode }, replaying, undefined, connection).then(async result => {
                entry = result;
                if (connection.client) await requireDesktopPolicy(entry.session);
                requireCurrentProfile(connection);
                return performance.now() - attachStartedAt;
            });
            let catalogMs;
            const catalogReady = loadCatalog().then(options => {
                catalogMs = performance.now() - attachStartedAt;
                return options;
            });
            const timed = async operation => {
                const start = performance.now();
                return { value: await operation(), duration: performance.now() - start };
            };
            const [resumeMs, catalog, history, permissions, settings] = await Promise.all([
                attached, catalogReady,
                attached.then(() => timed(() => entry.session.getEvents())).then(result => {
                    progress.history = result.value;
                    for (const listener of progress.listeners) listener();
                    return result;
                }),
                attached.then(() => timed(() => entry.session.rpc.permissions.pendingRequests())),
                attached.then(() => timed(() => currentSettings(entry.session)))
            ]);
            if (connection.client) {
                await confirmPermissionMode(entry.session, settings.value.permissionMode ?? permissionMode);
                requireCurrentProfile(connection);
                connection.desktopReady = true;
            }
            requireValue(live.get(sessionId) === entry, 'The session was closed during attach.', 'SESSION_UNAVAILABLE');
            const pendingIds = new Set(permissions.value.items.map(item => item.requestId));
            const restored = {};
            const normalizeSavedEvent = replayNormalizer(fusionRoutingIds, entry.normalize);
            const replayStartedAt = performance.now();
            const turn = replaySavedTurns(history.value, (event, previousStatus) => {
                const normalized = normalizeSavedEvent(event);
                if (normalized) {
                    if (normalized.type === 'permission.requested' && pendingIds.has(normalized.data.requestId)) {
                        const data = normalized.data;
                        if (data.assisted?.recommendation === 'approve') {
                            data.assisted = { recommendation: 'error', reason: 'Approval is still pending after reconnecting.' };
                        }
                        entry.pending.set(data.requestId, { kind: 'permission', data });
                    }
                    if (replayable(normalized)) {
                        entry.events.push(transcriptEvent(normalized, previousStatus, entry.seq += 1));
                    }
                    if (normalized.type === 'session.model_change') {
                        Object.assign(restored, normalized.data);
                    }
                }
            });
            if (turn.status === 'stopped') entry.status = turn.status;
            // An unfinished saved turn may have been interrupted. Only a matching live start confirms it.
            if (turn.startId && replaying.some(({ event }) => event.id === turn.startId)) entry.status = 'busy';
            const { reportedModel, ...current } = settings.value;
            if (reportedModel?.modelId) {
                current.model = pickerModelId(reportedModel.modelId, reportedModel.pendingAutoTier !== undefined
                    ? reportedModel.pendingAutoTier : reportedModel.activatingAutoTier !== undefined
                        ? reportedModel.activatingAutoTier : reportedModel.autoTier, fusionRoutingIds);
                current.effort = reportedModel.reasoningEffort ?? null;
                current.contextTier = reportedModel.contextTier ?? null;
            }
            entry.settings = tolerantSettings({ permissionMode, ...restored, ...current }, catalog);
            entry.events = entry.events.slice(-maxBufferedEvents);
            entry.replaying = null;
            for (const { event, runtime } of replaying) {
                if (event.id && turn.seen.has(event.id)) {
                    if (event.type === 'permission.completed') {
                        const normalized = runtime ? entry.normalize(event) : event;
                        if (normalized) emit(entry, normalized, false);
                    }
                    continue;
                }
                if (event.id) turn.seen.add(event.id);
                if (runtime) handle(entry, event);
                else emit(entry, event);
            }
            entry.attachTimings = { clientMs, catalogMs, resumeMs, historyMs: history.duration,
                pendingMs: permissions.duration, settingsMs: settings.duration, normalizeMs: performance.now() - replayStartedAt };
            recordChatProfile(entry, connection);
            return entry;
        } catch (error) {
            await opening?.catch(() => {}); // Release the SDK handle even if another dependency failed first.
            if (entry && live.get(sessionId) === entry) await release(sessionId);
            else if (!entry && !connection?.closed) await stopOwnedClient(connection?.client);
            throw new AgentError('SESSION_UNAVAILABLE', `Cannot resume the session: ${error.message}`);
        }
    }

    async function attach(sessionId, { workflowChat = false, standard = false } = {}) {
        requireValue(sessionIdText(sessionId), 'A valid session ID is required.');
        if (closingDesktopSessions.has(sessionId)) await closingDesktopSessions.get(sessionId);
        requireValue(!restartingConversations.has(sessionId), 'Wait for the conversation to finish closing.', 'SESSION_BUSY');
        if (attaching.has(sessionId)) return attaching.get(sessionId).ready;
        const existing = live.get(sessionId);
        requireValue(!existing?.desktopConnecting, 'Wait for desktop computer use to connect.', 'SESSION_BUSY');
        if (fixtureIds.has(sessionId)) {
            requireValue(existing, 'The desktop computer use fixture session was closed.', 'NOT_FOUND');
            await existing.opening;
            requireOpenFixture(existing);
        }
        if (existing?.session) {
            requireValue(!existing.deleting, 'Wait for the setup session to finish closing.', 'SESSION_BUSY');
            return existing;
        }
        const progress = { listeners: new Set() };
        progress.ready = resume(sessionId, progress, workflowChat, standard).finally(() => attaching.delete(sessionId));
        attaching.set(sessionId, progress);
        return progress.ready;
    }

    async function currentSettings(session) {
        const [mode, agent, permission, model] = await Promise.all([
            session.rpc.mode.get().catch(() => null),
            session.rpc.agent.getCurrent().catch(() => null),
            session.rpc.permissions.getMode?.().catch(() => null),
            session.rpc.model?.getCurrent?.().catch(() => null)
        ]);
        return {
            ...(mode ? { mode } : {}),
            ...(agent ? { agent: agent.agent?.name ?? null } : {}),
            ...(permission?.mode ? { permissionMode: permission.mode } : {}),
            reportedModel: model
        };
    }

    async function resolveFileReference(filename, name) {
        try {
            const target = await realpath(filename);
            requireValue((await stat(target)).isFile(), `"${name}" is not a regular file.`);
            return target;
        } catch (error) {
            requireValue(!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code),
                `Cannot access "${name}". It may have moved, been deleted, or become unreadable.`);
            throw error;
        }
    }

    async function registerFileReference(filename) {
        requireValue(typeof filename === 'string' && path.isAbsolute(filename) && !filename.includes('\0'),
            'Choose a local file to attach.');
        const name = path.basename(filename);
        const target = await resolveFileReference(filename, name);
        const reference = randomUUID();
        fileReferences.set(reference, { filename, name, target });
        if (fileReferences.size > 1024) fileReferences.delete(fileReferences.keys().next().value);
        return { reference, name };
    }

    async function toAttachments(sessionId, attachments) {
        const results = [];
        for (const item of attachments) {
            if (item.filename) {
                const target = await resolveFileReference(item.filename, item.name);
                requireValue(path.relative(item.target, target) === '',
                    `"${item.name}" now points to a different file. Attach it again.`);
                results.push({ type: 'file', path: item.filename, displayName: item.name });
                continue;
            }
            if (isChatImage(item.mimeType)) {
                results.push({ type: 'blob', data: item.bytes.toString('base64'), mimeType: item.mimeType, displayName: item.name });
                continue;
            }
            const directory = path.join(attachmentDirectory, sessionId);
            await mkdir(directory, { recursive: true });
            const file = path.join(directory, `${randomUUID().slice(0, 8)}-${item.name}`);
            await writeFile(file, item.bytes, { flag: 'wx' });
            chatMedia.file(sessionId, file, item.name, item.mimeType);
            results.push({ type: 'file', path: file, displayName: item.name });
        }
        return results;
    }

    async function sendTo(entry, { prompt, skill, command, displayPrompt = prompt, attachments = [], mode, clientTurnId, stepStart, assertActive }) {
        const startedAt = performance.now();
        const traceId = randomUUID();
        const trace = stage => log(`[DEBUG-chat-delivery] ${JSON.stringify({
            traceId, sessionId: entry.sessionId, stage, skill: Boolean(skill), command: Boolean(command),
            attachmentCount: attachments.length, elapsedMs: Math.round(performance.now() - startedAt)
        })}`);
        trace('preparing');
        requireValue(!entry.desktopConnecting, 'Wait for desktop computer use to connect.', 'SESSION_BUSY');
        requireValue(!entry.deleting, 'Wait for the setup session to finish closing.', 'SESSION_BUSY');
        requireValue(!entry.compacting, 'Wait for conversation compaction to finish.', 'SESSION_BUSY');
        entry.deliveries += 1;
        try {
            const message = command ? { prompt: (await invokeCommand(entry, command, prompt)).prompt, displayPrompt }
                : skill ? { prompt: await expandSkill(entry, skill, prompt), displayPrompt } : { prompt };
            trace('expanded');
            if (mode && mode !== entry.settings.mode) {
                await entry.session.rpc.mode.set({ mode });
                entry.settings = { ...entry.settings, mode };
            }
            const files = await toAttachments(entry.sessionId, attachments).catch(error => {
                if (error instanceof AgentError && error.code === 'INVALID_INPUT') throw error;
                throw new AgentError('DELIVERY_FAILED', error.message);
            });
            assertActive?.(entry);
            trace('sdk-send');
            try {
                const lastTurnEvent = entry.lastTurnEvent;
                if (entry.fixture) requireOpenFixture(entry);
                const messageId = await entry.session.send({
                    ...message, ...(clientTurnId ? { clientTurnId } : {}),
                    attachments: files, agentMode: entry.settings.mode ?? 'interactive'
                });
                trace('sdk-accepted');
                // A step can attach after send is acknowledged but before the runtime reports its turn.
                if (stepStart && entry.lastTurnEvent === lastTurnEvent && entry.status !== 'busy') {
                    entry.queuedFromStopped = entry.status === 'stopped';
                    entry.status = 'busy';
                    entry.summary = null;
                }
                return messageId;
            } catch (error) {
                throw new AgentError('DELIVERY_FAILED', error.message);
            }
        } finally {
            entry.deliveries -= 1;
            trace('finished');
        }
    }

    async function sessionSkills(entry) {
        try {
            return (await entry.session.rpc.skills.list()).skills;
        } catch (error) {
            throw new AgentError('SKILL_UNAVAILABLE', `Cannot list the session's skills: ${error.message}`);
        }
    }

    async function listSkills(sessionId) {
        let skills;
        if (sessionId) {
            skills = await sessionSkills(await attach(sessionId));
        } else {
            const copilot = await client();
            try {
                ({ skills } = await copilot.rpc.skills.discover({ projectPaths: [repo] }));
            } catch (error) {
                throw new AgentError('SKILL_UNAVAILABLE', `Cannot discover skills: ${error.message}`);
            }
        }
        const commands = new Map();
        const performanceSkills = [];
        for (const skill of skills) {
            const name = skill.commandName ?? skill.name;
            if (skill.enabled && skill.userInvocable && /^[\w.:-]{1,120}$/.test(name) && !commands.has(name)) {
                const entry = { name, description: clip(skill.description ?? '', 300) };
                commands.set(name, entry);
                if (sessionId && [name, skill.name, skill.declaredName].includes('analyzing-dotnet-performance')) {
                    performanceSkills.push(entry);
                }
            }
        }
        if (performanceSkills.length) {
            try {
                if ((await languageAdapters?.())?.dotnet === true) {
                    for (const entry of performanceSkills) entry.recommended = true;
                }
            } catch (error) {
                log(`Cannot read language adapter settings for skill recommendations: ${error.message}`);
            }
        }
        return [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    async function listCommands(sessionId) {
        const { session } = await attach(sessionId);
        try {
            const { commands } = await session.rpc.commands.list({ includeBuiltins: true, includeSkills: false, includeClientCommands: false });
            return commands.filter(({ kind, name }) => kind === 'builtin' && Object.hasOwn(slashCommands, name))
                .map(({ name, description, allowDuringAgentExecution }) => ({
                    name, description: clip(description, 300), allowDuringAgentExecution,
                    sendsMessage: slashCommands[name].outcome === 'agent-prompt'
                }));
        } catch (error) {
            throw new AgentError('COMMAND_UNAVAILABLE', `Cannot list Copilot commands: ${error.message}`);
        }
    }

    async function invokeCommand(entry, name, input) {
        let result;
        try {
            result = await entry.session.rpc.commands.invoke({ name, input });
        } catch (error) {
            throw new AgentError('COMMAND_UNAVAILABLE', `Cannot run /${name}: ${error.message}`);
        }
        const outcome = slashCommands[name].outcome;
        if (result?.kind !== outcome || typeof (outcome === 'text' ? result.text : result.prompt) !== 'string') {
            throw new AgentError('COMMAND_UNAVAILABLE', `/${name} returned a result Workbench cannot display.`);
        }
        return result;
    }

    // Workflow skills such as grill-with-docs disable model invocation, so they must run as user slash commands.
    async function expandSkill(entry, skill, input) {
        const skills = await sessionSkills(entry);
        const matches = skills.filter(item => item.commandName === skill);
        const candidates = matches.length ? matches : skills.filter(item => item.name === skill || item.declaredName === skill);
        const match = candidates.find(item => item.enabled && item.userInvocable) ?? candidates[0];
        if (!match || !match.userInvocable) {
            throw new AgentError('SKILL_UNAVAILABLE', `The "${skill}" skill is not available in this repository. Install the plugin that provides it (for example mattpocock-skills), then retry.`);
        }
        if (!match.enabled) {
            throw new AgentError('SKILL_UNAVAILABLE', `The "${skill}" skill is disabled. Enable it in your Copilot skill settings, then retry.`);
        }
        let result;
        try {
            result = await entry.session.rpc.commands.invoke({ name: match.commandName ?? match.name, input });
        } catch (error) {
            throw new AgentError('SKILL_UNAVAILABLE', `Cannot invoke /${match.commandName ?? match.name}: ${error.message}`);
        }
        if (result?.kind !== 'agent-prompt' || typeof result.prompt !== 'string') {
            throw new AgentError('SKILL_UNAVAILABLE', `/${match.commandName ?? match.name} did not produce an agent prompt.`);
        }
        return result.prompt;
    }

    async function createSession(settings, { previousSessionId, acquireSessionId, persistSessionId, workflowChat = false }) {
        const ordinaryClient = await client();
        const epoch = fixtureEpoch;
        const { directory: fixture, reason } = computerUseEnabled ? await fixtureAvailability() : {};
        requireValue(!reason, reason, 'FORBIDDEN');
        if (previousSessionId) await remove(previousSessionId);
        const sessionId = acquireSessionId ? await acquireSessionId() : randomUUID();
        const fixtureOwner = fixture ? {} : undefined;
        if (fixtureOwner) {
            if (epoch !== fixtureEpoch) {
                throw new AgentError('FORBIDDEN', 'Desktop computer use fixture was disabled.');
            }
            fixtureIds.add(sessionId);
        }
        let creationOutcome = 'not-created';
        const connection = await selectChatProfile(!fixture && workflowChat);
        try {
            const entry = await register(sessionId, async onEvent => {
                const copilot = fixture ? (fixtureOwner.client = await computerUse.createFixtureClient({ workingDirectory: repo, logLevel: 'error' }))
                    : connection.client ?? ordinaryClient;
                if (fixture) {
                    await copilot.start();
                    const block = fixturePolicyBlock();
                    requireValue(epoch === fixtureEpoch && live.has(sessionId) && !block,
                        block ?? 'The desktop computer use fixture session was closed.', 'FORBIDDEN');
                }
                const config = {
                    ...sessionConfig(settings), sessionId, onEvent, ...(fixture ? { pluginDirectories: [fixture] } : {}),
                    ...(connection.client && desktopElicitation(sessionId, connection))
                };
                if (persistSessionId) {
                    requireValue(live.has(sessionId), 'The session was closed before creation.', 'SESSION_UNAVAILABLE');
                    await persistSessionId(sessionId);
                    requireValue(live.has(sessionId), 'The session was closed before creation.', 'SESSION_UNAVAILABLE');
                    if (fixture) {
                        const block = fixturePolicyBlock();
                        requireValue(epoch === fixtureEpoch && !block,
                            block ?? 'The desktop computer use fixture was closed.', 'FORBIDDEN');
                    }
                }
                requireCurrentProfile(connection);
                creationOutcome = 'unknown';
                try {
                    return await copilot.createSession(config);
                } catch (error) {
                    if ([-32601, -32602].includes(error.code)) creationOutcome = 'not-created';
                    throw error;
                }
            }, settings, undefined, fixtureOwner, connection);
            if (connection.client) {
                try {
                    await requireDesktopPolicy(entry.session);
                    requireCurrentProfile(connection);
                    requireValue(live.get(sessionId) === entry, 'The chat was closed while connecting.', 'SESSION_UNAVAILABLE');
                    connection.desktopReady = true;
                } catch (error) {
                    await release(sessionId);
                    throw error;
                }
            }
            recordChatProfile(entry, connection);
            return entry;
        } catch (error) {
            if (!closingDesktopSessions.has(sessionId) && live.get(sessionId)?.connection !== connection && !connection.closed) {
                await stopOwnedClient(fixtureOwner?.client ?? connection.client);
            }
            const message = `Cannot create the session: ${error.message}`;
            if (persistSessionId) {
                throw Object.assign(new AgentError(creationOutcome === 'not-created' ? 'AGENT_UNAVAILABLE' : 'DELIVERY_FAILED', message),
                    { creationOutcome });
            }
            throw Object.assign(new AgentError('AGENT_UNAVAILABLE', message), { previousDeleted: Boolean(previousSessionId) });
        }
    }

    function start(input) {
        return trackSend(input.reuse && input.previousSessionId, () => startTurn(input));
    }

    async function startTurn({ previousSessionId = null, reuse = false, settings: requested, prompt, skill, attachments, acquireSessionId, generatedRequest, deliveryAttemptId }) {
        const automaticResearch = generatedRequest?.kind === 'wayfinder-research';
        let researchSettings;
        if (automaticResearch) {
            const parent = live.get(generatedRequest.parentSessionId);
            requireValue(parent?.session && !parent.summarizing, 'The Wayfinder chart session is unavailable for research dispatch.', 'SESSION_UNAVAILABLE');
            const { mode: parentMode } = await parent.session.rpc.permissions.getMode();
            requireValue(permissionModes.includes(parentMode), 'Cannot determine the Wayfinder chart permission mode.', 'SESSION_UNAVAILABLE');
            researchSettings = { ...requested, permissionMode: parentMode };
        }
        const settings = validateSettings(researchSettings ?? requested, await loadCatalog());
        const files = validateAttachments(attachments, fileReferences);
        requireValue(typeof prompt === 'string' && prompt.trim(), 'A prompt is required.');
        requireValue(skill === undefined || (typeof skill === 'string' && /^[\w.:-]{1,120}$/.test(skill)), 'Invalid skill name.');
        const rememberPermissionMode = generatedRequest?.kind !== 'setup' && requested?.permissionMode !== undefined;
        requireValue(previousSessionId === null || sessionIdText(previousSessionId), 'Invalid previous session.');
        requireValue(!reuse || previousSessionId, 'There is no previous session to continue.');
        if (!reuse && !automaticResearch) await remember(settings, rememberPermissionMode);
        const workflowChat = generatedRequest?.kind === 'step';
        const entry = reuse
            ? generatedRequest?.kind === 'setup' ? await attachWithoutDesktop(previousSessionId) : await attach(previousSessionId, { workflowChat })
            : await createSession(settings, { previousSessionId, acquireSessionId, workflowChat });
        if (automaticResearch) {
            try {
                await confirmPermissionMode(entry.session, settings.permissionMode);
            } catch (error) {
                await release(entry.sessionId);
                throw error;
            }
            entry.researchParent = { parentSessionId: generatedRequest.parentSessionId, toolCallId: generatedRequest.toolCallId };
            const parent = live.get(generatedRequest.parentSessionId);
            if (parent) {
                parent.researchAgentIds ??= new Set();
                parent.researchAgentIds.add(entry.sessionId);
                emit(parent, { id: randomUUID(), timestamp: new Date().toISOString(), type: 'tool.execution_start',
                    data: { toolCallId: generatedRequest.toolCallId, toolName: 'task', title: 'Automatic charting research',
                        summary: `Research ${generatedRequest.ticketSource}`, ticketSource: generatedRequest.ticketSource } });
                emit(parent, { id: randomUUID(), timestamp: new Date().toISOString(), type: 'subagent.started',
                    agentId: entry.sessionId, data: { toolCallId: generatedRequest.toolCallId,
                        name: 'research', displayName: 'Charting research', description: generatedRequest.ticketSource } });
            }
        }
        if (reuse) await configure(previousSessionId, settings, {
            rememberPermissionMode, permissionRejectionCode: 'PERMISSION_MODE_REJECTED'
        });
        try {
            if (entry.fixture) requireOpenFixture(entry);
            if (!reuse && entry.connection.client) {
                await confirmPermissionMode(entry.session, settings.permissionMode);
                requireLiveDesktopConnection(entry);
            }
            if (!reuse && settings.mode !== 'interactive') {
                await entry.session.rpc.mode.set({ mode: settings.mode });
            }
            const messageId = await sendTo(entry, {
                prompt, skill, attachments: files, mode: settings.mode, stepStart: Boolean(skill),
                clientTurnId: generatedRequest && generatedTurnId({ ...generatedRequest, skill }, deliveryAttemptId),
                assertActive: entry.connection.client ? requireLiveDesktopConnection : undefined
            });
            return { sessionId: entry.sessionId, messageId };
        } catch (error) {
            await endResearch(entry, error.message);
            error.sessionId = entry.sessionId;
            throw error;
        }
    }

    async function findStepDelivery({ sessionId, id, currentStepId, deliveryAttemptId }) {
        try {
            const entry = await attach(sessionId, { workflowChat: true });
            const events = await entry.session.getEvents();
            const request = events.find(event => {
                if (event.type !== 'user.message' || event.agentId || event.data?.parentToolCallId || !event.id) return false;
                const turn = readGeneratedTurn(event.data?.clientTurnId);
                return turn?.turnId === deliveryAttemptId && turn.request.kind === 'step'
                    && turn.request.workId === id && turn.request.stepId === currentStepId;
            });
            return request?.id;
        } catch (error) {
            log(`Cannot verify interrupted step delivery from saved chat: ${error.message}`);
        }
    }

    async function trackSend(sessionId, perform) {
        if (!sessionId) return perform();
        requireValue(!restartingConversations.has(sessionId), 'Wait for the conversation to finish closing.', 'SESSION_BUSY');
        sendingTurns.set(sessionId, (sendingTurns.get(sessionId) ?? 0) + 1);
        try {
            return await perform();
        } finally {
            const count = sendingTurns.get(sessionId) - 1;
            if (count) sendingTurns.set(sessionId, count);
            else sendingTurns.delete(sessionId);
        }
    }

    function send(sessionId, input, options) {
        return trackSend(sessionId, async () => {
            if (sessionId) await options?.assertOwned?.();
            return deliverTurn(sessionId, input, options);
        });
    }

    async function deliverTurn(sessionId, { prompt, attachments, mode, clientTurnId, skill, command, resume }, { workflowChat = false, firstTurn } = {}) {
        requireValue(typeof prompt === 'string' && (prompt.trim() || attachments?.length), 'Write a message or attach a file.');
        requireValue(mode === undefined || agentModes.includes(mode), 'Unknown agent mode.');
        requireValue(clientTurnId === undefined || sessionIdText(clientTurnId), 'Invalid client turn ID.');
        requireValue(resume === undefined || (resume === true && !skill && !command && !attachments?.length), 'Invalid resume request.');
        requireValue(skill === undefined || command === undefined, 'Choose either a skill or a command.');
        const slash = skill === undefined && command === undefined ? null : /^\/([\w.:-]{1,120})(?:\s+([\s\S]*))?$/.exec(prompt.trim());
        requireValue(skill === undefined || slash?.[1] === skill, 'The skill must match the slash command.');
        requireValue(command === undefined || (slash?.[1] === command && Object.hasOwn(slashCommands, command)), 'Unsupported slash command.');
        const input = slash?.[2] ?? '';
        const files = validateAttachments(attachments, fileReferences);
        const spec = command === undefined ? null : slashCommands[command];
        if (spec) {
            requireValue(!firstTurn || spec.outcome !== 'text', 'Send a message before running a text-only command.');
            requireValue(spec.input ? Boolean(input) : !input, spec.input ? `Provide a ${spec.input} after /${command}.` : `/${command} does not take arguments.`);
            requireValue(spec.outcome !== 'text' || !files.length, `/${command} does not accept attachments.`);
        }
        let entry;
        const assertFirstTurnActive = firstTurn && (current => {
            firstTurn.assertProjectActive();
            requireValue(live.get(current.sessionId) === current, 'The session was closed before sending.', 'SESSION_UNAVAILABLE');
        });
        if (firstTurn) {
            const settings = validateSettings(firstTurn.settings ?? {}, await loadCatalog());
            entry = await createSession(settings, { persistSessionId: firstTurn.persistSessionId, workflowChat });
            assertFirstTurnActive(entry);
            const applied = await initialPermissionMode(entry.session, settings.permissionMode);
            assertFirstTurnActive(entry);
            if (permissionModes.includes(applied?.mode)) entry.settings = { ...entry.settings, permissionMode: applied.mode };
            requireAppliedPermissionMode(applied, settings.permissionMode, 'PERMISSION_MODE_REJECTED');
            await remember(settings, firstTurn.settings?.permissionMode !== undefined);
            assertFirstTurnActive(entry);
            if (settings.mode !== 'interactive') await entry.session.rpc.mode.set({ mode: settings.mode });
        } else {
            entry = await attach(sessionId, { workflowChat });
        }
        assertFirstTurnActive?.(entry);
        requireValue(!entry.summarizing, 'Wait for the workflow summary to finish.', 'SESSION_BUSY');
        if (spec?.outcome === 'text') {
            requireValue(!entry.desktopConnecting, 'Wait for desktop computer use to connect.', 'SESSION_BUSY');
            entry.deliveries += 1;
            try {
                const result = await invokeCommand(entry, command, input);
                return { commandOutput: clip(stripVTControlCharacters(result.text), 16000) };
            } finally {
                entry.deliveries -= 1;
            }
        }
        if (spec) requireValue(entry.status !== 'busy' && entry.deliveries === 0, 'Wait for the agent to finish before starting research.', 'SESSION_BUSY');
        if (resume) clientTurnId = generatedTurnId({ kind: 'resume' }, clientTurnId);
        else if (!prompt) clientTurnId = generatedTurnId({ kind: 'attachments' }, clientTurnId);
        return { messageId: await sendTo(entry, {
            prompt: slash ? input : prompt || 'See the attached files.', skill, command, displayPrompt: prompt,
            attachments: files, mode, assertActive: assertFirstTurnActive || (entry.connection.client ? requireLiveDesktopConnection : undefined),
            clientTurnId
        }) };
    }

    function desktopApproval(entry, request) {
        const decline = { action: 'decline' };
        if (request.sessionId !== entry.sessionId || request.elicitationSource !== 'computer-use' ||
            live.get(entry.sessionId) !== entry || !entry.connection?.client) return decline;
        const form = desktopApprovalForm(request);
        if (!form) {
            interactionEvent(entry, 'error', { message: 'Workbench could not display this desktop computer-use request. It was declined.' });
            return decline;
        }

        return new Promise(resolve => {
            const pending = registerInteraction(entry, 'desktopApproval', { message: form.message, choices: form.choices }, {
                resolve,
                cancel: request => settleInteraction(entry, request, { decision: 'dismiss' }, { action: 'cancel' })
            });
            pending.decide = ({ decision, choice }) => {
                requireValue(['submit', 'decline', 'dismiss'].includes(decision), 'Choose how to respond to the desktop request.');
                const result = form.answer(decision, choice);
                requireValue(result, 'Select one of the displayed choices.');
                settleInteraction(entry, pending, { decision }, { ...result, decisionContext: humanDecision });
            };
        });
    }

    function chatIsIdle(entry) {
        return live.get(entry.sessionId) === entry && ['idle', 'stopped'].includes(entry.status) &&
            !entry.pending.size && !hasDelivery(entry) && !entry.configuring && !entry.compacting &&
            !entry.summarizing && !entry.deleting && !entry.assisting.size;
    }

    async function attachWithoutDesktop(sessionId) {
        const entry = await attach(sessionId, { standard: true });
        if (entry.connection.client) {
            await replaceDesktopConnection(entry, false, { cancelPrevious: true });
            agentBrowser?.close(sessionId);
            publishDesktopUse(entry);
        }
        return entry;
    }

    function requireAppliedPermissionMode(applied, mode, code = 'FORBIDDEN') {
        requireValue(applied?.success && applied.mode === mode, 'Copilot did not apply the selected permission mode.', code);
    }

    async function initialPermissionMode(session, mode) {
        return session.permissionModeResult ?? session.rpc.permissions.setMode({ mode });
    }

    async function confirmPermissionMode(session, mode) {
        requireAppliedPermissionMode(await initialPermissionMode(session, mode), mode);
    }

    async function setDesktopForChat(sessionId, enabled) {
        const entry = await attach(sessionId);
        await replaceDesktopConnection(entry, enabled);
        requireValue(live.get(sessionId) === entry, 'The chat was closed while reconnecting.', 'NOT_FOUND');
        try {
            await preferences.saveDesktopDefault?.(enabled);
            entry.desktopDefault = enabled;
            entry.desktopReason = undefined;
        } finally {
            if (live.get(sessionId) === entry) publishDesktopUse(entry);
        }
        return snapshot(entry);
    }

    function ownsConnection(entry, connection) {
        return live.get(entry.sessionId) === entry && entry.connection === connection;
    }

    function desktopElicitation(sessionId, connection) {
        return { onElicitationRequest: request => {
            const entry = live.get(sessionId);
            return entry && connection.desktopReady && ownsConnection(entry, connection)
                ? desktopApproval(entry, request) : { action: 'decline' };
        } };
    }

    async function requireDesktopPolicy(session) {
        const reason = desktopPolicyBlock(await session.rpc.managedSettings.get());
        requireValue(!reason, reason, 'FORBIDDEN');
    }

    function desktopUseState(entry) {
        const enabled = Boolean(entry.connection?.client);
        return { enabled, saved: entry.desktopDefault ?? null, reason: entry.desktopReason ??
            (entry.desktopDefault && !enabled ? 'The saved desktop preference has not been applied to this chat.' : undefined) };
    }

    function publishDesktopUse(entry) {
        interactionEvent(entry, 'desktopComputerUse', desktopUseState(entry));
    }

    async function replaceDesktopConnection(entry, enabled, { cancelPrevious = false } = {}) {
        const { sessionId } = entry;
        const epoch = desktopEpoch;
        requireValue(desktopProfile && !entry.fixture, 'Desktop computer use is unavailable.', 'FORBIDDEN');
        const busy = 'Wait for this chat to finish before changing desktop computer use.';
        requireValue(!entry.desktopConnecting, busy, 'SESSION_BUSY');
        if (Boolean(entry.connection.client) === enabled) return;
        requireValue(chatIsIdle(entry), busy, 'SESSION_BUSY');
        const previous = entry.connection;
        const original = entry.session;
        const next = {};
        const buffered = [];
        let resumed;
        let buffering = true;
        const ensureCurrent = () => {
            requireValue(live.get(sessionId) === entry, 'The chat was closed while reconnecting.', 'NOT_FOUND');
            requireValue(!enabled || desktopEpoch === epoch,
                'Desktop computer use was disabled while the chat was connecting.', 'FORBIDDEN');
        };
        const transition = (async () => {
            const { processing } = await original.rpc.metadata.isProcessing();
            ensureCurrent();
            requireValue(!processing && chatIsIdle(entry), busy, 'SESSION_BUSY');
            const copilot = enabled ? (next.client = await desktopProfile.openClient()) : await client();
            requireValue(copilot, 'Enable desktop computer use in Copilot setup and check managed policy first.', 'FORBIDDEN');
            const latest = await original.rpc.metadata.isProcessing();
            ensureCurrent();
            requireValue(!latest.processing && chatIsIdle(entry), busy, 'SESSION_BUSY');
            entry.connection = null;
            entry.session = null;
            try {
                if (cancelPrevious) await requestDesktopCancellation(original);
                await original.disconnect();
            } finally {
                await stopOwnedClient(previous.client);
            }
            ensureCurrent();
            resumed = await copilot.resumeSession(sessionId, {
                ...sessionConfig(entry.settings),
                ...(enabled && desktopElicitation(sessionId, next)),
                onEvent: event => {
                    if (ownsConnection(entry, next)) handle(entry, event);
                    else if (buffering && live.get(sessionId) === entry) buffered.push(event);
                }
            });
            if (enabled) await requireDesktopPolicy(resumed);
            await confirmPermissionMode(resumed, entry.settings.permissionMode);
            ensureCurrent();
            next.desktopReady = enabled;
            entry.session = resumed;
            entry.connection = next;
            const known = new Set(entry.events.map(event => event.id));
            for (const event of buffered) {
                if (event.id && known.has(event.id)) continue;
                if (event.id) known.add(event.id);
                handle(entry, event);
            }
        })().catch(async error => {
            await closeConnection(resumed, next.client);
            throw error;
        }).finally(() => {
            buffering = false;
            buffered.length = 0;
        });
        entry.desktopConnecting = transition;
        try {
            await transition;
        } catch (error) {
            if ((!entry.connection || entry.connection === next) && live.get(sessionId) === entry) {
                entry.connection = null;
                entry.session = null;
                entry.desktopConnecting = undefined;
                await release(sessionId);
            }
            throw error;
        } finally {
            entry.desktopConnecting = undefined;
        }
    }

    async function selectChatProfile(useSaved) {
        const connection = { epoch: desktopEpoch };
        if (!useSaved || !desktopProfile || !preferences.loadDesktopDefault) return connection;
        try {
            connection.saved = await preferences.loadDesktopDefault() === true;
            if (connection.saved) {
                connection.client = await desktopProfile.openClient();
                requireValue(connection.client, 'Enable desktop computer use in Copilot setup and check managed policy first.', 'FORBIDDEN');
            }
        } catch (error) {
            connection.reason = error.message;
        }
        return connection;
    }

    function requireCurrentProfile(connection) {
        requireValue(!connection.client || connection.epoch === desktopEpoch,
            'Desktop computer use was disabled while the chat was connecting.', 'FORBIDDEN');
    }

    function requireLiveDesktopConnection(entry) {
        requireValue(live.get(entry.sessionId) === entry && entry.connection?.client,
            'The desktop connection was closed before sending.', 'SESSION_UNAVAILABLE');
    }

    function recordChatProfile(entry, { saved, reason }) {
        entry.desktopDefault = saved;
        entry.desktopReason = reason;
    }

    async function configure(sessionId, changes, { rememberPermissionMode = changes.permissionMode !== undefined, permissionRejectionCode } = {}) {
        const entry = await attach(sessionId);
        requireValue(!entry.summarizing, 'Wait for the workflow summary to finish.', 'SESSION_BUSY');
        requireValue(!entry.compacting, 'Wait for conversation compaction to finish.', 'SESSION_BUSY');
        entry.configuring = (entry.configuring ?? 0) + 1;
        try {
            return await configureEntry(entry, changes, rememberPermissionMode, permissionRejectionCode);
        } finally {
            entry.configuring -= 1;
        }
    }

    async function configureEntry(entry, changes, rememberPermissionMode, permissionRejectionCode) {
        const catalog = await loadCatalog();
        const next = validateSettings({ ...entry.settings,
            ...(changes.model !== undefined && changes.model !== entry.settings.model ? { contextTier: null } : {}),
            ...changes }, catalog);
        const { session } = entry;
        const contextChanged = next.model === entry.settings.model && next.contextTier !== entry.settings.contextTier;
        if (contextChanged) requireValue(entry.status !== 'busy', 'Wait for the agent to finish before changing context size.', 'SESSION_BUSY');
        if (changes.agent !== undefined && changes.agent !== entry.settings.agent) {
            await (next.agent ? session.rpc.agent.select({ name: next.agent }) : session.rpc.agent.deselect());
        }
        if (changes.mode !== undefined && changes.mode !== entry.settings.mode) {
            await session.rpc.mode.set({ mode: next.mode });
        }
        if (changes.permissionMode !== undefined && changes.permissionMode !== entry.settings.permissionMode) {
            const applied = await session.rpc.permissions.setMode({ mode: next.permissionMode });
            requireAppliedPermissionMode(applied, next.permissionMode, permissionRejectionCode);
            entry.settings = { ...entry.settings, permissionMode: applied.mode };
        }
        if (next.model && (next.model !== entry.settings.model || next.effort !== entry.settings.effort || contextChanged)) {
            const options = { reasoningSummary,
                ...(next.effort !== null || entry.settings.effort !== null ? { reasoningEffort: next.effort } : {}),
                ...(next.model === 'fusion' ? { fusionTier } : {}),
                ...(next.model === 'auto' && fusionTier ? { autoTier: null } : {}),
                ...(next.contextTier ? { contextTier: next.contextTier } : {}) };
            if (contextChanged) {
                const result = await session.rpc.model.switchTo({ modelId: next.model, ...options, runCompactionPreflight: true });
                requireValue(result.status !== 'confirmation_required',
                    'Compact the conversation before switching to this context size.', 'SESSION_BUSY');
                requireValue(!result.deferred, 'The context size change is queued until the current turn finishes.', 'SESSION_BUSY');
            } else {
                await session.setModel(next.model, options);
            }
        }
        // A model RPC can finish after a newer permission change; keep the confirmed mode.
        entry.settings = { ...next, permissionMode: entry.settings.permissionMode };
        await remember(entry.settings, rememberPermissionMode);
        return snapshot(entry);
    }

    async function summarize(sessionId, prompt) {
        const entry = await attachWithoutDesktop(sessionId);
        requireValue(!entry.connection.client, 'Automatic summaries are unavailable in desktop computer use chats.', 'FORBIDDEN');
        const busy = () => entry.status === 'busy' || hasDelivery(entry) || entry.configuring
            || entry.compacting || entry.pending.size || entry.assisting.size;
        const busyMessage = 'Wait for the current agent turn to finish before generating a summary.';
        requireValue(!entry.summarizing && !busy(), busyMessage, 'SESSION_BUSY');
        entry.summarizing = true;
        const { session } = entry;
        const permissions = session.rpc.permissions;
        let previous;
        let discard = false;
        try {
            const { processing } = await session.rpc.metadata.isProcessing();
            requireValue(!processing && !busy(), busyMessage, 'SESSION_BUSY');
            ({ mode: previous } = await permissions.getMode());
            requireValue(permissionModes.includes(previous), 'Cannot determine the session permission mode.', 'SESSION_UNAVAILABLE');
            await permissions.setMode({ mode: 'allow-all' });
            try {
                await session.sendAndWait({ prompt, agentMode: 'interactive', clientTurnId: generatedTurnId({ kind: 'summary' }) }, 180000);
            } catch (error) {
                try {
                    await session.abort();
                } catch (abortError) {
                    discard = true;
                    throw new AgentError('SUMMARY_FAILED', `${error.message} Could not stop the summary turn: ${abortError.message}`);
                }
                throw new AgentError('SUMMARY_FAILED', `The summary turn did not finish: ${error.message}`);
            }
        } finally {
            try {
                if (permissionModes.includes(previous)) {
                    try {
                        await permissions.setMode({ mode: previous });
                        entry.settings = { ...entry.settings, permissionMode: previous };
                    } catch (error) {
                        discard = true;
                        throw new AgentError('SUMMARY_FAILED', `Could not restore the session permission mode: ${error.message}`);
                    }
                }
            } finally {
                try {
                    if (discard) await release(sessionId);
                } finally {
                    entry.summarizing = false;
                }
            }
        }
    }

    async function proposeRoadmap(sessionId, prompt) {
        const entry = await attachWithoutDesktop(sessionId);
        requireValue(!entry.connection.client, 'Roadmap proposals are unavailable in desktop computer use chats.', 'FORBIDDEN');
        const busy = () => entry.status === 'busy' || hasDelivery(entry) || entry.configuring
            || entry.compacting || entry.pending.size || entry.assisting.size || entry.summarizing;
        requireValue(!busy(), 'Wait for the current agent turn to finish before proposing roadmap entries.', 'SESSION_BUSY');
        entry.summarizing = true;
        entry.roadmapProposal = true;
        try {
            const { processing } = await entry.session.rpc.metadata.isProcessing();
            requireValue(!processing, 'Wait for the current agent turn to finish before proposing roadmap entries.', 'SESSION_BUSY');
            let response;
            try {
                response = await entry.session.sendAndWait({
                    prompt, agentMode: 'interactive', clientTurnId: generatedTurnId({ kind: 'roadmap' }),
                    responseSchema: { type: 'object', additionalProperties: false, required: ['entries'],
                        properties: { entries: { type: 'string' } } }
                }, 180000);
            } catch (error) {
                try { await entry.session.abort(); }
                catch (abortError) {
                    await release(sessionId);
                    throw new AgentError('SUMMARY_FAILED', `Roadmap proposal failed: ${error.message}. Could not stop the agent: ${abortError.message}`);
                }
                throw new AgentError('SUMMARY_FAILED', `Roadmap proposal failed: ${error.message}`);
            }
            let result;
            try { result = JSON.parse(response?.data?.content); }
            catch { throw new AgentError('SUMMARY_FAILED', 'The agent did not return a valid roadmap proposal. Try again.'); }
            requireValue(typeof result?.entries === 'string' && result.entries.trim(),
                'The agent returned an empty roadmap proposal. Try again.', 'SUMMARY_FAILED');
            return result.entries;
        } finally {
            entry.roadmapProposal = false;
            entry.summarizing = false;
        }
    }

    function pendingEntry(entry, requestId, kind) {
        const pending = entry.pending.get(requestId);
        requireValue(pending && pending.kind === kind, 'That request is no longer pending.', 'NOT_FOUND');
        return pending;
    }

    async function respond(sessionId, { requestId, kind, ...answer }) {
        const entry = await attach(sessionId);
        if (entry.fixture) requireOpenFixture(entry);
        requireValue(typeof requestId === 'string', 'A request ID is required.');
        const pending = pendingEntry(entry, requestId, kind);
        if (pending.researchSessionId) {
            return respond(pending.researchSessionId, { requestId: pending.originalRequestId, kind, ...answer });
        }
        if (kind === 'desktopApproval') {
            pending.decide(answer);
            return { ok: true };
        }
        if (kind === 'download') {
            pending.decide(answer.decision);
            return { ok: true };
        }
        if (kind === 'permission') {
            requireValue(['once', 'session', 'reject'].includes(answer.decision), 'Unknown permission decision.');
            requireValue(answer.decision !== 'session' || pending.data.canOfferSessionApproval, 'Session approval is not available for this request.');
            const result = answer.decision === 'once' ? { kind: 'approve-once', approvedInteractively: true }
                : answer.decision === 'session' ? { kind: 'approve-for-session' }
                    : { kind: 'reject', ...(answer.feedback ? { feedback: clip(answer.feedback, 2000) } : {}) };
            const applied = await entry.session.rpc.permissions.handlePendingPermissionRequest({ requestId, result, decisionContext: humanDecision });
            requireValue(applied.success, 'Copilot did not apply this permission decision. The request may no longer be active.', 'NOT_FOUND');
            return { ok: true };
        }
        if (kind === 'input') {
            if (pending.data.dotnetScope || pending.data.languagePage) {
                requireValue(answer.dismissed === true ? answer.answer === undefined : pending.data.choices.includes(answer.answer),
                    pending.data.dotnetScope ? 'Choose one of the listed .NET scopes or dismiss the request.'
                        : 'Choose one of the listed page options or dismiss the request.');
                const outcome = answer.dismissed === true ? { dismissed: true } : { answer: answer.answer };
                settleInteraction(entry, pending, outcome, outcome);
                return { ok: true };
            }
            requireValue(typeof answer.answer === 'string' && answer.answer.trim() && answer.answer.length <= 12000, 'An answer is required.');
            settleInteraction(entry, pending, { answer: clip(answer.answer, 500) },
                { answer: answer.answer, wasFreeform: !pending.data.choices.includes(answer.answer) });
        } else if (kind === 'plan') {
            requireValue(typeof answer.approved === 'boolean', 'Approve or reject the plan.');
            requireValue(answer.selectedAction === undefined || pending.data.actions.includes(answer.selectedAction), 'Unknown plan action.');
            const outcome = { approved: answer.approved, ...(answer.selectedAction ? { selectedAction: answer.selectedAction } : {}) };
            settleInteraction(entry, pending, outcome, {
                ...outcome,
                ...(answer.feedback ? { feedback: clip(answer.feedback, 12000) } : {})
            });
        } else {
            requireValue(false, 'Unknown request kind.');
        }
        return { ok: true };
    }

    function snapshot(entry) {
        return {
            sessionId: entry.sessionId, status: entry.status, settings: entry.settings,
            ...(desktopProfile && { desktopUse: desktopUseState(entry) }),
            pending: [...entry.pending.values()].map(({ kind, data }) => ({ ...data, kind }))
        };
    }

    function historyPage({ events, historyKey }, end = events.length) {
        let start = 0;
        let idle = false;
        const tools = new Set();
        const delegates = new Set();
        const requests = new Set();
        for (let index = 0; index <= end - 100; index++) {
            const event = events[index];
            const { type, data } = event;
            if (type === 'tool.execution_start') tools.add(data.toolCallId);
            if (type === 'tool.execution_complete') tools.delete(data.toolCallId);
            if (type === 'subagent.started') delegates.add(data.toolCallId);
            if (type === 'subagent.completed' || type === 'subagent.failed') delegates.delete(data.toolCallId);
            if (['permission.requested', 'workbench.input', 'workbench.plan', 'workbench.download', 'workbench.desktopApproval'].includes(type)
                && data.assisted?.recommendation !== 'approve') requests.add(data.requestId);
            if (type === 'permission.completed' || type === 'workbench.resolved') requests.delete(data.requestId);
            if (event.agentId || event.data?.parentToolCallId) continue;
            if (idle && !tools.size && !delegates.size && !requests.size && type === 'user.message') start = index;
            if (type === 'session.idle' || type === 'assistant.turn_end' || type === 'abort') idle = true;
            else if (type === 'user.message' || type === 'assistant.turn_start') idle = false;
        }
        return { events: events.slice(start, end), before: start ? `${historyKey}.${events[start].seq}` : null };
    }

    function olderHistory(sessionId, before) {
        const cursor = /^([\da-f-]{36})\.(\d+)$/.exec(before);
        requireValue(cursor, 'Invalid chat history cursor.');
        const entry = live.get(sessionId);
        const end = entry?.historyKey === cursor[1] ? entry.events.findIndex(event => event.seq === Number(cursor[2])) : -1;
        requireValue(end >= 0, 'This history page is no longer available. Reopen the chat to refresh it.', 'SESSION_UNAVAILABLE');
        return historyPage(entry, end);
    }

    async function subscribe(sessionId, listener, { earlyHistory = false, paged = false, workflowChat = false } = {}) {
        const startedAt = performance.now();
        const ready = attach(sessionId, { workflowChat });
        const progress = attaching.get(sessionId);
        let timer;
        let offerHistory;
        if (progress && earlyHistory) {
            let delayElapsed = false;
            offerHistory = () => {
                if (!delayElapsed || !progress.history) return;
                progress.listeners.delete(offerHistory);
                const events = [];
                const seen = new Set();
                for (const raw of progress.history.slice(-1000)) {
                    if (!['user.message', 'assistant.message'].includes(raw.type) || raw.agentId || raw.data?.parentToolCallId) continue;
                    if (raw.id && seen.has(raw.id)) continue;
                    if (raw.id) seen.add(raw.id);
                    const event = normalizeEvent(raw, fusionRoutingIds);
                    if (event && replayable(event)) events.push(event);
                }
                if (events.length) listener({ type: 'workbench.history', data: { events: events.slice(-200) } });
            };
            progress.listeners.add(offerHistory);
            timer = setTimeout(() => {
                delayElapsed = true;
                offerHistory();
            }, 150);
        }
        const entry = await ready.finally(() => {
            clearTimeout(timer);
            progress?.listeners.delete(offerHistory);
        });
        const page = paged ? historyPage(entry) : { events: entry.events };
        let handoff;
        if (page.before) {
            let draft;
            for (let index = entry.events.length - page.events.length - 1; index >= 0; index--) {
                const { type, data, agentId } = entry.events[index];
                if (agentId || data?.parentToolCallId) continue;
                if (type === 'user.message' && data.request?.kind === 'step') {
                    handoff = { workId: data.request.workId, stepId: data.request.stepId, draft };
                    break;
                }
                if (type === 'assistant.message' && !draft) draft = readHandoffDraft(data.content);
            }
        }
        listener({ type: 'workbench.snapshot', seq: entry.seq, data: { ...snapshot(entry), ...page,
            ...(handoff ? { handoff } : {}),
            ...(earlyHistory ? { timings: { cold: Boolean(progress), totalMs: performance.now() - startedAt, ...(progress ? entry.attachTimings : {}) } } : {})
        } });
        entry.listeners.add(listener);
        return () => entry.listeners.delete(listener);
    }

    async function readQuota(entry) {
        const projection = await entry.session.rpc.quota.get();
        const missingReset = !Object.values(projection?.snapshots ?? {}).some(snapshot => snapshot?.resetDateEpochMs);
        if (!missingReset || entry.quotaRefreshed) {
            return projection;
        }
        // The cached projection omits reset dates until the provider catalog has been fetched once.
        entry.quotaRefreshed = true;
        return entry.session.rpc.quota.refresh().catch(error => {
            log(`Cannot refresh quota: ${error.message}`);
            return projection;
        });
    }

    function accountInfo(projection) {
        if (!projection) {
            return null;
        }
        const snapshots = projection.snapshots ?? {};
        const snapshot = snapshots.premium_interactions ?? Object.values(snapshots).find(Boolean);
        const remaining = snapshot?.remainingPercentage;
        return {
            plan: planNames[projection.planTier] ?? null,
            quota: snapshot ? {
                unit: snapshot.tokenBasedBilling || projection.isTbbUser ? 'credits' : 'premium requests',
                unlimited: Boolean(snapshot.isUnlimitedEntitlement),
                usedPercent: Number.isFinite(remaining) ? Math.min(100, Math.max(0, 100 - remaining)) : null,
                used: Number.isFinite(snapshot.usedRequests) ? snapshot.usedRequests : null,
                entitlement: snapshot.entitlementRequests > 0 ? snapshot.entitlementRequests : null,
                resetAt: Number.isFinite(snapshot.resetDateEpochMs) ? snapshot.resetDateEpochMs : null
            } : null
        };
    }

    async function readAttribution(entry) {
        const result = await entry.session.rpc.metadata.getContextAttribution();
        if (result?.contextAttribution) {
            // Mode and model changes discard the built tools again, so allow another rebuild after any later loss.
            entry.toolsInitialized = false;
        }
        return result;
    }

    async function readContext(entry) {
        const result = await readAttribution(entry);
        if (result?.contextAttribution || entry.toolsInitialized || entry.status === 'busy') {
            return result;
        }
        // Resumed sessions report no attribution until their system prompt and tools are built, which normally waits for the next turn.
        entry.toolsInitialized = true;
        try {
            await entry.session.rpc.tools.initializeAndValidate();
        } catch (error) {
            log(`Cannot initialize session tools: ${error.message}`);
            return result;
        }
        return readAttribution(entry);
    }

    async function sessionInfo(sessionId) {
        const entry = await attach(sessionId);
        const { session } = entry;
        const [contextResult, costResult, quotaResult] = await Promise.allSettled([
            readContext(entry),
            session.rpc.usage.getMetrics(),
            readQuota(entry)
        ]);
        const errors = [];
        if (quotaResult.status === 'rejected') {
            log(`Cannot read account quota: ${quotaResult.reason.message}`);
        }
        for (const [result, label] of [[contextResult, 'context usage'], [costResult, 'session cost']]) {
            if (result.status === 'rejected') {
                log(`Cannot read ${label}: ${result.reason.message}`);
                errors.push(`Could not read ${label}.`);
            }
        }
        const attribution = contextResult.value?.contextAttribution;
        const { categories } = attribution ?? {};
        const { aiCreditsStatus, totalNanoAiu } = costResult.value ?? {};
        return {
            context: attribution?.limit > 0 && categories ? {
                used: attribution.totalTokens, limit: attribution.limit, reserve: attribution.bufferTokens,
                systemPrompt: categories.systemPrompt, customInstructions: categories.customInstructions,
                toolDefinitions: categories.systemTools + categories.mcpTools, messages: categories.messages
            } : null,
            cost: ['complete', 'partial'].includes(aiCreditsStatus) && Number.isFinite(totalNanoAiu) && totalNanoAiu >= 0
                ? { credits: totalNanoAiu / 1e9, partial: aiCreditsStatus === 'partial' } : null,
            account: accountInfo(quotaResult.value),
            errors
        };
    }

    async function mcpInfo(sessionId) {
        const { session } = await attach(sessionId);
        const [configured, offered] = await Promise.all([
            session.rpc.mcp.listConfigured(),
            session.rpc.mcp.getToolTokenBreakdown()
        ]).catch(error => {
            log(`Cannot read MCP integrations (runtime error ${error.code ?? 'unknown'}).`);
            throw new AgentError('MCP_UNAVAILABLE', 'The Copilot runtime could not report MCP status.');
        });
        const tools = new Map(offered.servers.map(server => [server.serverName, server.tools.map(tool => tool.name)]));
        const servers = configured.servers.map(({ name, source, enabled, live }) => {
            const names = tools.get(name) ?? [];
            tools.delete(name);
            return { name, source, status: enabled ? live?.status ?? 'not-started' : 'disabled', tools: enabled ? names : [] };
        });
        for (const [name, names] of tools) {
            servers.push({ name, status: 'available', tools: names });
        }
        return { servers };
    }

    async function compact(sessionId) {
        const entry = await attach(sessionId);
        requireValue(!entry.summarizing, 'Wait for the workflow summary to finish.', 'SESSION_BUSY');
        const busy = () => entry.status === 'busy' || hasDelivery(entry) || entry.pending.size || entry.assisting.size;
        const message = 'Wait until the agent is idle before compacting the conversation.';
        requireValue(!entry.compacting && !busy(), message, 'SESSION_BUSY');
        entry.compacting = true;
        try {
            const { processing } = await entry.session.rpc.metadata.isProcessing();
            requireValue(live.get(sessionId) === entry, 'The session was closed.', 'NOT_FOUND');
            requireValue(!processing && !busy(), message, 'SESSION_BUSY');
            const result = await entry.session.rpc.history.compact({ trigger: 'manual' });
            requireValue(result.success, 'Copilot could not compact this conversation.', 'COMPACTION_FAILED');
            return { tokensRemoved: result.tokensRemoved };
        } finally {
            entry.compacting = false;
        }
    }

    async function abort(sessionId) {
        if (fixtureIds.has(sessionId) || live.get(sessionId)?.connection?.client || live.get(sessionId)?.desktopConnecting) {
            await release(sessionId);
            return { ok: true };
        }
        const entry = await attach(sessionId);
        requireValue(!entry.summarizing, 'Wait for the workflow summary to finish.', 'SESSION_BUSY');
        agentBrowser?.close(sessionId);
        cancelInteractions(entry);
        await entry.session.abort();
        await endResearch(entry, 'Research was stopped by the user.');
        return { ok: true };
    }

    async function release(sessionId) {
        const entry = live.get(sessionId);
        if (!entry) {
            return closingDesktopSessions.get(sessionId);
        }
        await endResearch(entry, 'Research session was released without recording a result.');
        live.delete(sessionId);
        savedStatuses.delete(sessionId);
        agentBrowser?.close(sessionId);
        const ownsDesktop = entry.fixture || entry.connection?.client || entry.desktopConnecting;
        cancelInteractions(entry, true);
        if (ownsDesktop) {
            for (const pending of entry.pending.values()) settleInteraction(entry, pending, { dismissed: true });
            entry.assisting.clear();
        }
        emit(entry, { type: 'workbench.released', id: randomUUID(), timestamp: new Date().toISOString(), data: {} });
        entry.listeners.clear();
        if (ownsDesktop) {
            const closing = (async () => {
                await entry.desktopConnecting?.catch(() => {});
                const session = entry.session ?? (entry.connection && await entry.opening?.catch(() => null));
                if (entry.connection) entry.connection.closed = true;
                await closeConnection(session, entry.fixture?.client ?? entry.connection?.client);
            })().finally(() => closingDesktopSessions.delete(sessionId));
            closingDesktopSessions.set(sessionId, closing);
            return closing;
        }
        await entry.session?.disconnect().catch(error => log(`Disconnect failed: ${error.message}`));
    }

    async function stopOwnedClient(client) {
        await client?.stop().catch(error => log(`Desktop client shutdown request failed: ${error.message}`));
    }

    async function requestDesktopCancellation(session) {
        // These SDK calls request cancellation and detach the chat, not native-helper quiescence.
        await session?.abort().catch(error => log(`Desktop cancellation request failed: ${error.message}`));
    }

    async function closeConnection(session, client) {
        if (client) await requestDesktopCancellation(session);
        await session?.disconnect().catch(error => log(`Disconnect failed: ${error.message}`));
        await stopOwnedClient(client);
    }

    async function hasSession(sessionId) {
        if (fixtureIds.has(sessionId)) return live.has(sessionId);
        return live.has(sessionId) || Boolean(await (await client()).getSessionMetadata(sessionId));
    }

    const idleForClosing = entry => ['idle', 'stopped'].includes(entry.status) && !entry.pending.size && !hasDelivery(entry)
        && !entry.configuring && !entry.compacting && !entry.summarizing && !entry.assisting.size && !entry.desktopConnecting;

    async function restartConversation(sessionId, unlink, assertActive) {
        const message = 'Wait for the conversation to become idle before starting fresh.';
        requireValue(!restartingConversations.has(sessionId) && !sendingTurns.has(sessionId), message, 'SESSION_BUSY');
        restartingConversations.add(sessionId);
        try {
            try {
                await attaching.get(sessionId)?.ready;
            } catch (error) {
                if (error.code !== 'SESSION_UNAVAILABLE') throw error;
            }
            const entry = live.get(sessionId);
            if (entry?.opening && !entry.session) await entry.opening;
            if (entry && live.get(sessionId) === entry) {
                requireValue(idleForClosing(entry), message, 'SESSION_BUSY');
                const { processing } = await entry.session.rpc.metadata.isProcessing();
                requireValue(!processing && idleForClosing(entry), message, 'SESSION_BUSY');
            }
            assertActive();
            try {
                await remove(sessionId, { strict: true, allowMissing: true });
            } catch (error) {
                throw new AgentError('SESSION_UNAVAILABLE', `Could not delete the previous conversation: ${error.message}`);
            }
            await unlink();
        } finally {
            restartingConversations.delete(sessionId);
        }
    }

    async function remove(sessionId, { strict = false, requireIdle = false, allowMissing = false } = {}) {
        const removeMedia = () => chatMedia.remove(sessionId).catch(error => log(`Removing chat media failed: ${error.message}`));
        if (!strict && fixtureIds.has(sessionId)) {
            await release(sessionId);
            return removeMedia();
        }
        if (allowMissing && !await hasSession(sessionId)) return;
        if (strict) {
            const entry = requireIdle ? await attach(sessionId) : undefined;
            const idle = () => idleForClosing(entry);
            const message = 'Wait for the setup agent to finish.';
            if (entry) {
                requireValue(!entry.deleting && idle(), message, 'SESSION_BUSY');
                entry.deleting = true;
            }
            try {
                if (entry) {
                    const { processing } = await entry.session.rpc.metadata.isProcessing();
                    requireValue(!processing && idle(), message, 'SESSION_BUSY');
                }
                const copilot = live.get(sessionId)?.connection?.client ?? await client();
                await copilot.deleteSession(sessionId);
                await release(sessionId);
                await removeMedia();
            } finally {
                if (entry) entry.deleting = false;
            }
            return;
        }
        await release(sessionId);
        const copilot = await client();
        await copilot.deleteSession(sessionId).then(removeMedia,
            error => log(`Delete session ${sessionId} failed: ${error.message}`));
    }

    async function stop() {
        if (acquisition) await setComputerUseEnabled(false);
        await closeDesktopSessions();
        await Promise.all([...live.keys()].map(release));
        chatMedia.clear();
        fileReferences.clear();
        if (clientPromise) {
            await (await clientPromise.catch(() => null))?.stop();
        }
    }

    async function closeDesktopSessions() {
        desktopEpoch += 1;
        await Promise.all([...live].filter(([, entry]) => entry.connection?.client || entry.desktopConnecting).map(([id]) => release(id)));
        await Promise.all(closingDesktopSessions.values());
    }

    const busyCount = () => [...live.values()].filter(entry =>
        entry.status === 'busy' || hasDelivery(entry) || entry.pending.size || entry.compacting || entry.summarizing).length;

    const activity = () => Object.fromEntries([...live.values()].map(entry => [entry.sessionId, {
        status: entry.pending.size ? 'waiting' : entry.status,
        summary: entry.status === 'stopped' && !entry.pending.size ? null : entry.summary ?? null
    }]));

    async function activityFor(sessionId) {
        requireValue(sessionIdText(sessionId), 'A valid session ID is required.');
        if (live.has(sessionId) && !attaching.has(sessionId)) return activity()[sessionId];
        if (!savedStatuses.has(sessionId)) {
            savedStatuses.set(sessionId, Promise.resolve().then(() => readSavedHistory(sessionId)).then(history => {
                const turn = replaySavedTurns(history);
                return turn.status === 'stopped' ? { status: 'stopped', summary: null } : null;
            }).catch(error => {
                log(`Cannot read saved session status: ${error.message}`);
                savedStatuses.delete(sessionId);
                throw new AgentError('SESSION_UNAVAILABLE', 'Cannot read saved session status.');
            }));
        }
        const saved = await savedStatuses.get(sessionId);
        return live.has(sessionId) && !attaching.has(sessionId) ? activity()[sessionId] : saved;
    }

    async function recoverWayfinderResearch(research) {
        const entry = await attachWithoutDesktop(research.sessionId);
        entry.researchParent = { parentSessionId: research.parentSessionId, toolCallId: research.owner };
        const parent = live.get(research.parentSessionId);
        if (parent) {
            parent.researchAgentIds ??= new Set();
            parent.researchAgentIds.add(entry.sessionId);
        }
        return activityFor(research.sessionId);
    }

    return { warmClient, catalog, listSkills, listCommands, start, findStepDelivery, send, configure, summarize, proposeRoadmap, respond, subscribe, olderHistory, sessionInfo, mcpInfo, compact, abort, release, restartConversation, remove, hasSession, stop, busyCount, activity, activityFor, recoverWayfinderResearch, computerUseState, setComputerUseEnabled, enableDesktopForChat: id => setDesktopForChat(id, true), disableDesktopForChat: id => setDesktopForChat(id, false), closeDesktopSessions, registerFileReference, readChatMedia: chatMedia.read, isLive: sessionId => live.has(sessionId) };
}
