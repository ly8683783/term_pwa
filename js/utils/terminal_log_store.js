(function () {
const DB_NAME = "lr71-terminal-log-v1";
const DB_VERSION = 2;
const ENTRY_STORE = "entries";
const SESSION_STORE = "sessions";
const SCOPE_INDEX = "scope";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 50 * 1024 * 1024;
const FALLBACK_MAX_ENTRIES = 100000;

function createTerminalLogStore({ debugLog = () => {} } = {}) {
    let dbPromise = null;
    let useFallback = !window.indexedDB;
    let fallbackEntries = [];
    let fallbackSessions = new Map();
    let fallbackNextId = 1;
    let writeChain = Promise.resolve();

    function openDb() {
        if (useFallback) return Promise.resolve(null);
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = () => {
                const db = request.result;
                const entries = db.objectStoreNames.contains(ENTRY_STORE)
                    ? request.transaction.objectStore(ENTRY_STORE)
                    : db.createObjectStore(ENTRY_STORE, { keyPath: "id", autoIncrement: true });
                if (!entries.indexNames.contains(SCOPE_INDEX)) {
                    entries.createIndex(SCOPE_INDEX, ["appInstanceId", "connectionId", "stream"], { unique: false });
                }
                if (!db.objectStoreNames.contains(SESSION_STORE)) {
                    db.createObjectStore(SESSION_STORE, { keyPath: ["appInstanceId", "connectionId"] });
                }
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error("IndexedDB open failed"));
            request.onblocked = () => debugLog("terminal log IndexedDB upgrade blocked");
        }).catch(error => {
            useFallback = true;
            debugLog("terminal log IndexedDB unavailable, using memory fallback", error);
            return null;
        });
        return dbPromise;
    }

    function beginSession(session) {
        const record = normalizeSession(session);
        if (!record) return Promise.resolve();
        return queueWrite(async () => {
            const db = await openDb();
            if (!db) {
                fallbackSessions.set(sessionKey(record), record);
                return;
            }
            await transaction(db, [SESSION_STORE], "readwrite", stores => stores[SESSION_STORE].put(record));
        });
    }

    function endSession(scope) {
        if (!isScope(scope)) return Promise.resolve();
        return queueWrite(async () => {
            const db = await openDb();
            const endedAt = Date.now();
            if (!db) {
                const key = sessionKey(scope);
                const session = fallbackSessions.get(key);
                if (session) fallbackSessions.set(key, { ...session, endedAt, lastActivityAt: endedAt });
                pruneFallback();
                return;
            }
            await updateSession(db, scope, session => ({ ...session, endedAt, lastActivityAt: endedAt }));
            await pruneDb(db);
        });
    }

    function closeOpenSessions(appInstanceId) {
        if (!appInstanceId) return Promise.resolve();
        return queueWrite(async () => {
            const endedAt = Date.now();
            const db = await openDb();
            if (!db) {
                for (const [key, session] of fallbackSessions) {
                    if (session.appInstanceId === appInstanceId && !session.endedAt) {
                        fallbackSessions.set(key, { ...session, endedAt, lastActivityAt: endedAt });
                    }
                }
                pruneFallback();
                return;
            }
            const sessions = await readSessions();
            for (const session of sessions) {
                if (session.appInstanceId === appInstanceId && !session.endedAt) {
                    await updateSession(db, session, value => ({ ...value, endedAt, lastActivityAt: endedAt }));
                }
            }
            await pruneDb(db);
        });
    }

    function append(entry) {
        const record = normalizeEntry(entry);
        if (!record) return Promise.resolve();
        return queueWrite(async () => {
            const db = await openDb();
            if (!db) {
                fallbackEntries.push({ id: fallbackNextId++, ...record });
                touchFallbackSession(record);
                trimFallbackEntries();
                return;
            }
            await transaction(db, [ENTRY_STORE, SESSION_STORE], "readwrite", stores => {
                stores[ENTRY_STORE].add(record);
                const sessions = stores[SESSION_STORE];
                const request = sessions.get([record.appInstanceId, record.connectionId]);
                request.onsuccess = () => {
                    const session = request.result;
                    if (!session) return;
                    sessions.put({ ...session, streams: { ...(session.streams || {}), [record.stream]: true }, lastActivityAt: record.ts });
                };
            });
        });
    }

    async function exportText(scope) {
        await writeChain.catch(() => {});
        if (!isScopedStream(scope)) return "";
        const entries = useFallback ? filterFallback(scope) : await readScope(scope);
        return entries.map(entry => normalizeText(entry.text)).join("");
    }

    async function clear(scope) {
        await writeChain.catch(() => {});
        if (!isScopedStream(scope)) return;
        const db = await openDb();
        if (!db) {
            fallbackEntries = fallbackEntries.filter(entry => !matchesScope(entry, scope));
            removeFallbackStream(scope);
            return;
        }
        await deleteScope(db, scope);
        await updateSession(db, scope, session => {
            const streams = { ...(session.streams || {}) };
            delete streams[scope.stream];
            return { ...session, streams };
        });
    }

    async function listSessions({ appInstanceId, stream } = {}) {
        await writeChain.catch(() => {});
        if (!appInstanceId || !stream) return [];
        const sessions = useFallback ? Array.from(fallbackSessions.values()) : await readSessions();
        return sessions.filter(session => session.appInstanceId === appInstanceId && session.streams?.[stream])
            .sort((left, right) => right.startedAt - left.startedAt);
    }

    async function getStats(scope = null) {
        await writeChain.catch(() => {});
        const entries = scope && isScopedStream(scope)
            ? (useFallback ? filterFallback(scope) : await readScope(scope))
            : (useFallback ? fallbackEntries.slice() : await readAllScopedEntries());
        return { count: entries.length, persistent: !useFallback };
    }

    function queueWrite(task) {
        const operation = writeChain.catch(() => {}).then(task);
        writeChain = operation.catch(error => debugLog("terminal log storage write failed", error));
        return operation;
    }

    async function readScope(scope) {
        const db = await openDb();
        if (!db) return filterFallback(scope);
        return transaction(db, [ENTRY_STORE], "readonly", stores => stores[ENTRY_STORE].index(SCOPE_INDEX)
            .getAll([scope.appInstanceId, scope.connectionId, scope.stream]));
    }

    async function readAllScopedEntries() {
        const db = await openDb();
        if (!db) return fallbackEntries.slice();
        const entries = await transaction(db, [ENTRY_STORE], "readonly", stores => stores[ENTRY_STORE].getAll());
        return entries.filter(isScope);
    }

    async function readSessions() {
        const db = await openDb();
        if (!db) return Array.from(fallbackSessions.values());
        return transaction(db, [SESSION_STORE], "readonly", stores => stores[SESSION_STORE].getAll());
    }

    async function updateSession(db, scope, update) {
        await transaction(db, [SESSION_STORE], "readwrite", stores => {
            const sessions = stores[SESSION_STORE];
            const request = sessions.get([scope.appInstanceId, scope.connectionId]);
            request.onsuccess = () => { if (request.result) sessions.put(update(request.result)); };
        });
    }

    async function deleteScope(db, scope) {
        await transaction(db, [ENTRY_STORE], "readwrite", stores => deleteByIndex(stores[ENTRY_STORE], scope));
    }

    async function deleteSession(db, session) {
        const entries = await transaction(db, [ENTRY_STORE], "readonly", stores => stores[ENTRY_STORE].getAll());
        const scopeEntries = entries.filter(entry => entry.appInstanceId === session.appInstanceId && entry.connectionId === session.connectionId);
        await transaction(db, [ENTRY_STORE, SESSION_STORE], "readwrite", stores => {
            scopeEntries.forEach(entry => stores[ENTRY_STORE].delete(entry.id));
            stores[SESSION_STORE].delete([session.appInstanceId, session.connectionId]);
        });
        return scopeEntries.reduce((total, entry) => total + (entry.byteLength || byteLength(entry.text)), 0);
    }

    async function pruneDb(db) {
        const sessions = (await readSessions()).sort((a, b) => a.startedAt - b.startedAt);
        const entries = await readAllScopedEntries();
        let bytes = entries.reduce((total, entry) => total + (entry.byteLength || byteLength(entry.text)), 0);
        const cutoff = Date.now() - MAX_AGE_MS;
        for (const session of sessions) {
            if (!session.endedAt || (session.endedAt >= cutoff && bytes <= MAX_BYTES)) continue;
            bytes -= await deleteSession(db, session);
        }
    }

    function deleteByIndex(store, scope) {
        const request = store.index(SCOPE_INDEX).openCursor(IDBKeyRange.only([scope.appInstanceId, scope.connectionId, scope.stream]));
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            cursor.delete();
            cursor.continue();
        };
    }

    function transaction(db, storeNames, mode, operation) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeNames, mode);
            const stores = Object.fromEntries(storeNames.map(name => [name, tx.objectStore(name)]));
            let request;
            let result;
            try { request = operation(stores); } catch (error) { reject(error); return; }
            if (request && typeof request.onsuccess !== "undefined") {
                request.onsuccess = () => { result = request.result; };
                request.onerror = () => reject(request.error || tx.error || new Error("IndexedDB request failed"));
            }
            tx.oncomplete = () => resolve(result);
            tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
            tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
        });
    }

    function normalizeSession(session) {
        if (!isScope(session)) return null;
        const startedAt = Number.isFinite(session.startedAt) ? session.startedAt : Date.now();
        return { appInstanceId: String(session.appInstanceId), connectionId: String(session.connectionId), startedAt, endedAt: null, lastActivityAt: startedAt, streams: {} };
    }
    function normalizeEntry(entry) {
        if (!entry || !entry.text || !isScopedStream(entry)) return null;
        const text = String(entry.text);
        return { appInstanceId: String(entry.appInstanceId), connectionId: String(entry.connectionId), stream: String(entry.stream), ts: entry.ts || Date.now(), source: entry.source || "application", kind: entry.kind || entry.dir || "system", dir: entry.dir || "system", mode: entry.mode || "text", text, byteLength: byteLength(text) };
    }
    function isScope(value) { return Boolean(value && value.appInstanceId && value.connectionId); }
    function isScopedStream(value) { return isScope(value) && Boolean(value.stream); }
    function sessionKey(scope) { return `${scope.appInstanceId}\u0000${scope.connectionId}`; }
    function matchesScope(entry, scope) { return entry.appInstanceId === scope.appInstanceId && entry.connectionId === scope.connectionId && entry.stream === scope.stream; }
    function filterFallback(scope) { return fallbackEntries.filter(entry => matchesScope(entry, scope)); }
    function normalizeText(text) { return String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n"); }
    function byteLength(text) { return new TextEncoder().encode(String(text || "")).length; }
    function touchFallbackSession(record) {
        const key = sessionKey(record);
        const session = fallbackSessions.get(key);
        if (session) fallbackSessions.set(key, { ...session, streams: { ...session.streams, [record.stream]: true }, lastActivityAt: record.ts });
    }
    function removeFallbackStream(scope) {
        const key = sessionKey(scope);
        const session = fallbackSessions.get(key);
        if (!session) return;
        const streams = { ...session.streams };
        delete streams[scope.stream];
        fallbackSessions.set(key, { ...session, streams });
    }
    function trimFallbackEntries() { if (fallbackEntries.length > FALLBACK_MAX_ENTRIES) fallbackEntries.splice(0, fallbackEntries.length - FALLBACK_MAX_ENTRIES); }
    function pruneFallback() {
        const cutoff = Date.now() - MAX_AGE_MS;
        let bytes = fallbackEntries.reduce((total, entry) => total + (entry.byteLength || byteLength(entry.text)), 0);
        const sessions = Array.from(fallbackSessions.entries()).sort((left, right) => left[1].startedAt - right[1].startedAt);
        sessions.forEach(([key, session]) => {
            if (!session.endedAt || (session.endedAt >= cutoff && bytes <= MAX_BYTES)) return;
            const removed = fallbackEntries.filter(entry => sessionKey(entry) === key)
                .reduce((total, entry) => total + (entry.byteLength || byteLength(entry.text)), 0);
            if (session.endedAt < cutoff || bytes > MAX_BYTES) {
                fallbackSessions.delete(key);
                fallbackEntries = fallbackEntries.filter(entry => sessionKey(entry) !== key);
                bytes -= removed;
            }
        });
    }

    openDb();
    return { beginSession, endSession, closeOpenSessions, append, clear, exportText, listSessions, getStats };
}

window.TermPWA = window.TermPWA || {};
window.TermPWA.createTerminalLogStore = createTerminalLogStore;
})();
