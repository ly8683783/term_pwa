(function () {
const DEFAULT_RECENT_CHAR_LIMIT = 500000;
const VALID_KINDS = new Set(["tx", "rx", "system", "error"]);

function createTerminalLogService({
    store,
    debugLog = () => {},
    recentCharLimit = DEFAULT_RECENT_CHAR_LIMIT,
} = {}) {
    if (!store || typeof store.append !== "function") {
        throw new Error("createTerminalLogService requires a terminal log store");
    }

    const subscribers = new Set();
    let recentEntries = [];
    let recentChars = 0;
    let timestampEnabled = false;
    let persistenceChain = Promise.resolve();
    let disposed = false;

    function publish({
        source = "application",
        kind = "system",
        mode = "text",
        text = "",
        ts = Date.now(),
        timestamp = "auto",
    } = {}) {
        if (disposed || text === null || text === undefined || text === "") {
            return null;
        }

        const normalizedKind = VALID_KINDS.has(kind) ? kind : "system";
        const normalizedTimestamp = Number.isFinite(ts) ? ts : Date.now();
        const showTimestamp = timestamp === true || (timestamp === "auto" && timestampEnabled &&
            (normalizedKind === "tx" || normalizedKind === "rx"));
        const timestampText = showTimestamp ? `[${formatTimestampMs(new Date(normalizedTimestamp))}] ` : "";
        const entry = Object.freeze({
            source: String(source || "application"),
            kind: normalizedKind,
            dir: normalizedKind === "error" ? "system" : normalizedKind,
            mode: mode === "hex" ? "hex" : "text",
            text: String(text),
            ts: normalizedTimestamp,
            timestampText,
        });

        remember(entry);
        queuePersistence(() => store.append({
            source: entry.source,
            kind: entry.kind,
            dir: entry.dir,
            mode: entry.mode,
            text: `${entry.timestampText}${entry.text}`,
            ts: entry.ts,
        }));
        emit(entry);
        return entry;
    }

    function subscribe(owner, handler, { replay = false } = {}) {
        if (!owner) {
            throw new Error("terminal log subscriber owner is required");
        }
        if (typeof handler !== "function") {
            throw new TypeError("terminal log subscriber handler must be a function");
        }

        const item = { owner, handler };
        subscribers.add(item);
        if (replay) {
            recentEntries.forEach(entry => deliver(item, entry));
        }

        return () => subscribers.delete(item);
    }

    async function clear() {
        if (disposed) return;
        recentEntries = [];
        recentChars = 0;
        await queuePersistence(() => store.clear());
    }

    async function exportText() {
        await persistenceChain.catch(() => {});
        return await store.exportText();
    }

    async function getStats() {
        await persistenceChain.catch(() => {});
        return await store.getStats();
    }

    function setTimestampEnabled(enabled) {
        timestampEnabled = Boolean(enabled);
    }

    function remember(entry) {
        recentEntries.push(entry);
        recentChars += entry.text.length + entry.timestampText.length;

        const limit = Number.isFinite(recentCharLimit) && recentCharLimit > 0
            ? recentCharLimit
            : DEFAULT_RECENT_CHAR_LIMIT;
        while (recentEntries.length > 0 && recentChars > limit) {
            const removed = recentEntries.shift();
            recentChars -= removed.text.length + removed.timestampText.length;
        }
    }

    function emit(entry) {
        for (const item of Array.from(subscribers)) {
            deliver(item, entry);
        }
    }

    function deliver(item, entry) {
        try {
            item.handler(entry);
        } catch (error) {
            debugLog(`terminal log subscriber ${item.owner} failed`, error);
        }
    }

    function queuePersistence(task) {
        const operation = persistenceChain
            .catch(() => {})
            .then(task);
        persistenceChain = operation.catch(error => {
            debugLog("terminal log persistence failed", error);
        });
        return operation;
    }

    function dispose() {
        disposed = true;
        subscribers.clear();
        recentEntries = [];
        recentChars = 0;
    }

    return Object.freeze({
        publish,
        subscribe,
        clear,
        exportText,
        getStats,
        setTimestampEnabled,
        dispose,
    });
}

function formatTimestampMs(date) {
    const pad2 = value => String(value).padStart(2, "0");
    const pad3 = value => String(value).padStart(3, "0");
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`;
}

window.TermPWA = window.TermPWA || {};
window.TermPWA.createTerminalLogService = createTerminalLogService;
})();
