(function () {
const DEFAULT_RECENT_CHAR_LIMIT = 500000;
const INSTANCE_STORAGE_KEY = "lr71-terminal-log-instance-id";
const VALID_KINDS = new Set(["tx", "rx", "system", "error"]);

function createTerminalLogService({ store, debugLog = () => {}, recentCharLimit = DEFAULT_RECENT_CHAR_LIMIT } = {}) {
    if (!store || typeof store.append !== "function") {
        throw new Error("createTerminalLogService requires a terminal log store");
    }

    const appInstanceId = getAppInstanceId();
    const subscribers = new Set();
    let recentEntries = [];
    let recentChars = 0;
    let timestampEnabled = false;
    let activeConnectionId = null;
    let selectedConnectionId = null;
    let persistenceChain = Promise.resolve();
    let disposed = false;

    if (typeof store.closeOpenSessions === "function") {
        store.closeOpenSessions(appInstanceId).catch(error => debugLog("terminal log session recovery failed", error));
    }

    function beginConnection() {
        if (disposed) return null;
        activeConnectionId = createId();
        selectedConnectionId = activeConnectionId;
        recentEntries = [];
        recentChars = 0;
        queuePersistence(() => store.beginSession({ appInstanceId, connectionId: activeConnectionId, startedAt: Date.now() }));
        return getCurrentScope();
    }

    function endConnection() {
        if (!activeConnectionId) return;
        const connectionId = activeConnectionId;
        activeConnectionId = null;
        queuePersistence(() => store.endSession({ appInstanceId, connectionId }));
    }

    function publish({ source = "application", stream, kind = "system", mode = "text", text = "", ts = Date.now(), timestamp = "auto" } = {}) {
        if (disposed || text === null || text === undefined || text === "" || !activeConnectionId || !stream) return null;
        const normalizedKind = VALID_KINDS.has(kind) ? kind : "system";
        const normalizedTimestamp = Number.isFinite(ts) ? ts : Date.now();
        const showTimestamp = timestamp === true || (timestamp === "auto" && timestampEnabled &&
            (normalizedKind === "tx" || normalizedKind === "rx"));
        const timestampText = showTimestamp ? `[${formatTimestampMs(new Date(normalizedTimestamp))}] ` : "";
        const entry = Object.freeze({
            appInstanceId,
            connectionId: activeConnectionId,
            stream: String(stream),
            source: String(source || "application"),
            kind: normalizedKind,
            dir: normalizedKind === "error" ? "system" : normalizedKind,
            mode: mode === "hex" ? "hex" : "text",
            text: String(text),
            ts: normalizedTimestamp,
            timestampText,
        });
        remember(entry);
        queuePersistence(() => store.append({ ...entry, text: `${entry.timestampText}${entry.text}` }));
        emit(entry);
        return entry;
    }

    function subscribe(owner, handler, { replay = false, stream = null } = {}) {
        if (!owner) throw new Error("terminal log subscriber owner is required");
        if (typeof handler !== "function") throw new TypeError("terminal log subscriber handler must be a function");
        const item = { owner, handler, stream: stream ? String(stream) : null };
        subscribers.add(item);
        if (replay) recentEntries.forEach(entry => deliver(item, entry));
        return () => subscribers.delete(item);
    }

    async function clear({ stream } = {}) {
        const scope = getCurrentScope(stream);
        if (disposed || !scope) return;
        recentEntries = recentEntries.filter(entry => entry.stream !== scope.stream);
        recentChars = recentEntries.reduce((total, entry) => total + entry.text.length + entry.timestampText.length, 0);
        await queuePersistence(() => store.clear(scope));
    }

    async function exportText({ stream, connectionId = selectedConnectionId } = {}) {
        if (!stream || !connectionId) return "";
        await persistenceChain.catch(() => {});
        return store.exportText({ appInstanceId, connectionId, stream: String(stream) });
    }

    async function listExportSessions(stream) {
        await persistenceChain.catch(() => {});
        return store.listSessions({ appInstanceId, stream: String(stream || "") });
    }

    async function getStats({ stream } = {}) {
        await persistenceChain.catch(() => {});
        return store.getStats(stream ? getCurrentScope(stream) : null);
    }

    function getCurrentScope(stream = null) {
        const connectionId = activeConnectionId || selectedConnectionId;
        if (!connectionId) return null;
        return { appInstanceId, connectionId, ...(stream ? { stream: String(stream) } : {}) };
    }

    function getSelectedConnectionId() { return selectedConnectionId; }
    function setTimestampEnabled(enabled) { timestampEnabled = Boolean(enabled); }

    function remember(entry) {
        recentEntries.push(entry);
        recentChars += entry.text.length + entry.timestampText.length;
        const limit = Number.isFinite(recentCharLimit) && recentCharLimit > 0 ? recentCharLimit : DEFAULT_RECENT_CHAR_LIMIT;
        while (recentEntries.length && recentChars > limit) {
            const removed = recentEntries.shift();
            recentChars -= removed.text.length + removed.timestampText.length;
        }
    }
    function emit(entry) { Array.from(subscribers).forEach(item => deliver(item, entry)); }
    function deliver(item, entry) {
        if (item.stream && item.stream !== entry.stream) return;
        try { item.handler(entry); } catch (error) { debugLog(`terminal log subscriber ${item.owner} failed`, error); }
    }
    function queuePersistence(task) {
        const operation = persistenceChain.catch(() => {}).then(task);
        persistenceChain = operation.catch(error => debugLog("terminal log persistence failed", error));
        return operation;
    }
    function dispose() {
        disposed = true;
        subscribers.clear();
        recentEntries = [];
        recentChars = 0;
    }

    return Object.freeze({ beginConnection, endConnection, publish, subscribe, clear, exportText, listExportSessions, getStats, getCurrentScope, getSelectedConnectionId, setTimestampEnabled, dispose });
}

function getAppInstanceId() {
    try {
        const existing = sessionStorage.getItem(INSTANCE_STORAGE_KEY);
        if (existing) return existing;
        const value = createId();
        sessionStorage.setItem(INSTANCE_STORAGE_KEY, value);
        return value;
    } catch (error) {
        return createId();
    }
}

function createId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function formatTimestampMs(date) {
    const pad2 = value => String(value).padStart(2, "0");
    const pad3 = value => String(value).padStart(3, "0");
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`;
}

window.TermPWA = window.TermPWA || {};
window.TermPWA.createTerminalLogService = createTerminalLogService;
})();
