(function () {
const appModules = window.TermPWA || {};

const COMMAND_HISTORY_KEY = "lr71TerminalCommandHistory";
const COMMAND_HISTORY_MAX = 50;
const TERMINAL_MAX_NODES = 6000;
const TERMINAL_TRIM_TARGET_RATIO = 2 / 3;
const RX_IDLE_DEFAULT_MS = 10;
const TEXT_COMMAND_PLACEHOLDER = "Enter AT command (e.g. at+ab info)";
const HEX_COMMAND_PLACEHOLDER = "Enter HEX bytes (e.g. 61 74 2B 61 62 20 69 6E 66 6F)";

function createTerminalPage({
    rootSelector = "#view-terminal",
    serialSession,
    terminalLog = null,
    debugLog = () => {},
    createResizeController = null,
} = {}) {
    const root = document.querySelector(rootSelector) || document;
    const findById = id => root.querySelector(`#${id}`);

    const terminalOutput = findById("terminalOutput");
    const atCommandInput = findById("atCommandInput");
    const sendCmdBtn = findById("sendCmdBtn");
    const autoScrollToggle = findById("autoScrollToggle");
    const showLineTimeToggle = findById("showLineTimeToggle");
    const terminalThemeSelect = findById("terminalThemeSelect");
    const terminalNotice = findById("terminalNotice");
    const copyTerminalOutputBtn = findById("copyTerminalOutputBtn");
    const exportTerminalLogBtn = findById("exportTerminalLogBtn");
    const terminalExportScope = findById("terminalExportScope");
    const clearTerminalOutputBtn = findById("clearTerminalOutputBtn");
    const hexSendToggle = findById("hexSendToggle");
    const rxIdleInput = findById("rxIdleInput");
    const appendNewlineToggle = findById("appendNewlineToggle");
    const sendIntervalInput = findById("sendIntervalInput");
    const intervalSendBtn = findById("intervalSendBtn");

    let intervalSendTimer = null;
    let intervalSendBusy = false;
    let commandHistory = loadCommandHistory();
    let commandHistoryIndex = commandHistory.length;
    let commandHistoryDraft = "";
    let uartAtLineStart = true;
    let hexRxBuffer = [];
    let textRxBuffer = "";
    let rxFlushTimer = null;
    let disposed = false;
    let unsubscribeTerminalLog = null;

    const ownsTerminalLog = !terminalLog;
    const logService = terminalLog || appModules.createTerminalLogService({
        store: appModules.createTerminalLogStore({ debugLog }),
        debugLog,
    });
    const consoleView = appModules.createUartConsole({
        outputElement: terminalOutput,
        copyButton: copyTerminalOutputBtn,
        exportButton: exportTerminalLogBtn,
        clearButton: clearTerminalOutputBtn,
        noticeElement: terminalNotice,
        themeApi: appModules.terminalTheme || null,
        themeSelect: terminalThemeSelect,
        autoScrollToggle,
        maxNodes: TERMINAL_MAX_NODES,
        flushIntervalMs: 10,
        trimTargetRatio: TERMINAL_TRIM_TARGET_RATIO,
        getExportFileName: () => `uart-log-${appModules.formatFilenameTimestamp(new Date())}.txt`,
        getExportText: () => logService.exportText({
            stream: "terminal",
            connectionId: getSelectedExportConnectionId(),
        }),
        onClear: async () => {
            clearUartRxBuffer();
            uartAtLineStart = true;
            await logService.clear({ stream: "terminal" });
        },
        clearNotice: "Cleared terminal and log",
        debugLog,
    });
    const handleShowLineTimeChange = () => {
        if (disposed) {
            return;
        }
        uartAtLineStart = true;
        logService.setTimestampEnabled(isUartTimeEnabled());
    };
    const handleHexToggleChange = () => {
        if (disposed) {
            return;
        }
        handleTerminalHexToggle();
    };
    const handleRxIdleChange = () => {
        if (disposed) {
            return;
        }
        normalizeRxIdleInput();
    };
    const handleTerminalOutputClick = () => {
        if (disposed || !terminalOutput) {
            return;
        }
        terminalOutput.focus();
    };
    const handleTerminalOutputKeydown = event => {
        if (disposed) {
            return;
        }
        logTerminalKeyEvent("output", event);
        sendTerminalKey(event);
    };
    const handleTerminalKeyCapture = event => {
        if (!disposed && root.classList.contains("active") && isTerminalControlKey(event)) {
            logTerminalKeyEvent("capture", event);
            queueMicrotask(() => logTerminalKeyEvent("after", event));
        }
    };
    const handleSendClick = () => {
        if (disposed) {
            return;
        }
        sendCommand();
    };
    const handleIntervalSendClick = () => {
        if (disposed) {
            return;
        }
        startIntervalSend();
    };
    const handleAtCommandKeydown = event => {
        if (disposed) {
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();
            sendCommand();
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            browseCommandHistory(-1);
        } else if (event.key === "ArrowDown") {
            event.preventDefault();
            browseCommandHistory(1);
        }
    };
    const handleAtCommandInput = () => {
        if (disposed || !atCommandInput) {
            return;
        }
        commandHistoryIndex = commandHistory.length;
        commandHistoryDraft = atCommandInput.value;
    };

    if (rxIdleInput) {
        rxIdleInput.value = String(RX_IDLE_DEFAULT_MS);
    }
    logService.setTimestampEnabled(isUartTimeEnabled());
    unsubscribeTerminalLog = logService.subscribe("terminal-page", renderLogEntry, {
        replay: Boolean(terminalOutput && !terminalOutput.textContent),
        stream: "terminal",
    });
    refreshExportSessions();
    updateCommandPlaceholder();

    const quickSendPanel = createTerminalQuickSendPanel({
        rootSelector: `${rootSelector} #quickSendPanel`,
        serialSession,
        appendNewlineToggle,
        writeTerminal: writeSystem,
        writeTerminalTxEcho: writeTxEcho,
        debugLog,
        createResizeController,
    });

    bindEvents();

    function bindEvents() {
        if (showLineTimeToggle) {
            showLineTimeToggle.addEventListener("change", handleShowLineTimeChange);
        }
        if (hexSendToggle) {
            hexSendToggle.addEventListener("change", handleHexToggleChange);
        }
        if (rxIdleInput) {
            rxIdleInput.addEventListener("change", handleRxIdleChange);
        }
        if (terminalOutput) {
            terminalOutput.addEventListener("click", handleTerminalOutputClick);
            terminalOutput.addEventListener("keydown", handleTerminalOutputKeydown);
        }
        document.addEventListener("keydown", handleTerminalKeyCapture, true);
        if (sendCmdBtn) {
            sendCmdBtn.addEventListener("click", handleSendClick);
        }
        if (intervalSendBtn) {
            intervalSendBtn.addEventListener("click", handleIntervalSendClick);
        }
        if (atCommandInput) {
            atCommandInput.addEventListener("keydown", handleAtCommandKeydown);
            atCommandInput.addEventListener("input", handleAtCommandInput);
        }
    }

    function writeSystem(text) {
        logService.publish({
            source: "terminal",
            stream: "terminal",
            kind: "system",
            mode: "text",
            text,
            timestamp: false,
        });
    }

    function writeError(text) {
        logService.publish({
            source: "terminal",
            stream: "terminal",
            kind: "error",
            mode: "text",
            text,
            timestamp: false,
        });
    }

    function writeTxEcho(text, { hex = false } = {}) {
        const line = `${text}\n`;
        logService.publish({
            source: "terminal",
            stream: "terminal",
            kind: "tx",
            mode: hex ? "hex" : "text",
            text: line,
        });
    }

    function renderLogEntry(entry) {
        if (disposed || !entry || !entry.text) return;
        const classNames = {
            tx: "terminal-tx",
            rx: "terminal-rx",
            system: "terminal-system",
            error: "terminal-error",
        };
        if (!entry.timestampText) {
            consoleView.appendText(entry.text, classNames[entry.kind] || "terminal-system");
            return;
        }

        const span = document.createElement("span");
        span.className = "terminal-time";
        span.appendChild(document.createTextNode(entry.timestampText));
        const textSpan = document.createElement("span");
        textSpan.className = classNames[entry.kind] || "terminal-system";
        textSpan.appendChild(document.createTextNode(entry.text));
        const fragment = document.createDocumentFragment();
        fragment.appendChild(span);
        fragment.appendChild(textSpan);
        consoleView.appendFragment(fragment);
    }

    function scrollTerminalOnShow() {
        requestAnimationFrame(() => {
            if (!disposed) consoleView.scrollToBottom();
        });
    }

    async function refreshExportSessions() {
        if (!terminalExportScope || !logService || typeof logService.listExportSessions !== "function") return;
        const selected = terminalExportScope.value;
        const currentId = logService.getSelectedConnectionId();
        terminalExportScope.replaceChildren();
        if (currentId) {
            const option = document.createElement("option");
            option.value = currentId;
            option.textContent = "Current / most recent connection";
            terminalExportScope.appendChild(option);
        }
        const sessions = await logService.listExportSessions("terminal");
        sessions.forEach(session => {
            if (session.connectionId === currentId) return;
            const option = document.createElement("option");
            option.value = session.connectionId;
            option.textContent = `History: ${formatExportSessionTime(session.startedAt)}`;
            terminalExportScope.appendChild(option);
        });
        if (selected && Array.from(terminalExportScope.options).some(option => option.value === selected)) {
            terminalExportScope.value = selected;
        }
    }

    function getSelectedExportConnectionId() {
        return terminalExportScope?.value || logService.getSelectedConnectionId();
    }

    async function clear() {
        await consoleView.clear();
    }

    function writeUartData(data) {
        if (!isUartTimeEnabled()) {
            logService.publish({
                source: "uart",
                stream: "terminal",
                kind: "rx",
                mode: "text",
                text: data,
                timestamp: false,
            });
            uartAtLineStart = /(\r|\n)$/.test(data);
            return;
        }

        const timestamp = Date.now();
        let rxText = "";
        let rxTextHasTimestamp = false;

        function flushRxText() {
            if (!rxText) return;
            logService.publish({
                source: "uart",
                stream: "terminal",
                kind: "rx",
                mode: "text",
                text: rxText,
                ts: timestamp,
                timestamp: rxTextHasTimestamp,
            });
            rxText = "";
            rxTextHasTimestamp = false;
        }

        for (const char of data) {
            if (uartAtLineStart && char !== "\r" && char !== "\n") {
                flushRxText();
                rxTextHasTimestamp = true;
                uartAtLineStart = false;
            }

            rxText += char;
            if (char === "\r" || char === "\n") {
                uartAtLineStart = true;
            }
        }

        flushRxText();
    }

    function writeUartHexData(bytes) {
        hexRxBuffer.push(...bytes);
        restartUartRxFlushTimer();
    }

    function writeUartTextBuffered(data) {
        textRxBuffer += data;
        restartUartRxFlushTimer();
    }

    function getRxIdleMs() {
        const value = Number(rxIdleInput ? rxIdleInput.value : RX_IDLE_DEFAULT_MS);
        if (!Number.isFinite(value) || value < 1) {
            return RX_IDLE_DEFAULT_MS;
        }
        return Math.min(1000, Math.floor(value));
    }

    function restartUartRxFlushTimer() {
        if (rxFlushTimer) {
            clearTimeout(rxFlushTimer);
        }
        rxFlushTimer = setTimeout(flushUartRxBuffer, getRxIdleMs());
    }

    function clearUartRxBuffer() {
        if (rxFlushTimer) {
            clearTimeout(rxFlushTimer);
            rxFlushTimer = null;
        }
        textRxBuffer = "";
        hexRxBuffer = [];
    }

    function flushUartRxBuffer() {
        if (rxFlushTimer) {
            clearTimeout(rxFlushTimer);
            rxFlushTimer = null;
        }

        if (hexRxBuffer.length > 0) {
            flushUartHexBuffer();
        }

        if (textRxBuffer.length > 0) {
            const output = textRxBuffer;
            textRxBuffer = "";
            writeUartData(output);
        }
    }

    function flushUartHexBuffer() {
        const output = appModules.bytesToHexText(new Uint8Array(hexRxBuffer));
        hexRxBuffer = [];
        if (!output) return;

        const line = `${output}\n`;
        logService.publish({
            source: "uart",
            stream: "terminal",
            kind: "rx",
            mode: "hex",
            text: line,
        });
        uartAtLineStart = true;
    }

    function handleSerialData({ text = "", bytes = null } = {}) {
        if (disposed) {
            return;
        }
        if (hexSendToggle.checked) {
            if (!bytes) {
                return;
            }
            writeUartHexData(bytes);
            return;
        }

        if (hexRxBuffer.length > 0) {
            flushUartRxBuffer();
        }
        if (text) {
            writeUartTextBuffered(text);
        }
    }

    function buildTerminalPayload(text) {
        return appendNewlineToggle && appendNewlineToggle.checked ? `${text}\r\n` : text;
    }

    async function sendCommand({ clearInput = true } = {}) {
        if (disposed) {
            return;
        }
        const cmd = atCommandInput ? atCommandInput.value : "";
        if (!cmd) return;

        try {
            if (hexSendToggle.checked) {
                await serialSession.writeBytes("terminal", appModules.hexToBytes(cmd));
                writeTxEcho(cmd, { hex: true });
            } else {
                await serialSession.writeText("terminal", buildTerminalPayload(cmd));
                writeTxEcho(cmd);
            }
            addCommandHistory(cmd);
            if (clearInput) {
                atCommandInput.value = "";
            }
        } catch (error) {
            writeError(`Error: ${error.message}\n`);
        }
    }

    function handleTerminalHexToggle() {
        if (disposed) {
            return;
        }
        const enabled = hexSendToggle.checked;
        const value = atCommandInput.value;

        if (!enabled) {
            flushUartRxBuffer();
        }
        updateCommandPlaceholder();

        if (!value) return;

        try {
            atCommandInput.value = enabled ? appModules.textToHexText(value) : appModules.hexTextToText(value);
            commandHistoryIndex = commandHistory.length;
            commandHistoryDraft = atCommandInput.value;
        } catch (error) {
            hexSendToggle.checked = !enabled;
            consoleView.showNotice("HEX convert failed");
            writeError(`Error: ${error.message}\n`);
        }
    }

    function updateCommandPlaceholder() {
        if (!atCommandInput) return;

        atCommandInput.placeholder = hexSendToggle && hexSendToggle.checked
            ? HEX_COMMAND_PLACEHOLDER
            : TEXT_COMMAND_PLACEHOLDER;
    }

    function normalizeRxIdleInput() {
        if (rxIdleInput) {
            rxIdleInput.value = String(getRxIdleMs());
        }
    }

    function isUartTimeEnabled() {
        return Boolean(showLineTimeToggle && showLineTimeToggle.checked);
    }

    function loadCommandHistory() {
        try {
            const value = JSON.parse(localStorage.getItem(COMMAND_HISTORY_KEY) || "[]");
            return Array.isArray(value) ? value.filter(item => typeof item === "string" && item.length > 0) : [];
        } catch (error) {
            return [];
        }
    }

    function saveCommandHistory() {
        localStorage.setItem(COMMAND_HISTORY_KEY, JSON.stringify(commandHistory));
    }

    function addCommandHistory(command) {
        const value = String(command || "");
        if (!value) return;

        if (commandHistory[commandHistory.length - 1] !== value) {
            commandHistory.push(value);
            if (commandHistory.length > COMMAND_HISTORY_MAX) {
                commandHistory = commandHistory.slice(commandHistory.length - COMMAND_HISTORY_MAX);
            }
            saveCommandHistory();
        }
        commandHistoryIndex = commandHistory.length;
        commandHistoryDraft = "";
    }

    function browseCommandHistory(direction) {
        if (commandHistory.length === 0 || !atCommandInput) return;

        if (commandHistoryIndex === commandHistory.length) {
            commandHistoryDraft = atCommandInput.value;
        }

        if (direction < 0) {
            commandHistoryIndex = Math.max(0, commandHistoryIndex - 1);
            atCommandInput.value = commandHistory[commandHistoryIndex];
        } else if (commandHistoryIndex < commandHistory.length - 1) {
            commandHistoryIndex += 1;
            atCommandInput.value = commandHistory[commandHistoryIndex];
        } else {
            commandHistoryIndex = commandHistory.length;
            atCommandInput.value = commandHistoryDraft;
        }

        atCommandInput.setSelectionRange(atCommandInput.value.length, atCommandInput.value.length);
    }

    function isTerminalControlKey(event) {
        return ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Escape", "Delete"].includes(event.key);
    }

    function logTerminalKeyEvent(stage, event) {
        const activeElement = document.activeElement;
        debugLog(`terminal key ${stage}`, {
            key: event.key,
            target: describeKeyboardTarget(event.target),
            activeElement: describeKeyboardTarget(activeElement),
            outputFocused: activeElement === terminalOutput,
            defaultPrevented: event.defaultPrevented,
        });
    }

    function describeKeyboardTarget(element) {
        if (!element) return null;
        return `${element.tagName || "unknown"}${element.id ? `#${element.id}` : ""}${element.className ? `.${String(element.className).trim().replace(/\s+/g, ".")}` : ""}`;
    }

    async function sendTerminalKey(event) {
        if (disposed) {
            return;
        }
        const text = appModules.encodeUartKey(event, {
            enterSequence: appendNewlineToggle && appendNewlineToggle.checked ? "\r\n" : "\r",
            allowBackspace: true,
            allowTab: true,
        });
        if (text === null) return;

        event.preventDefault();
        if (!serialSession.canWrite("terminal")) {
            writeError(`${serialSession.getStatusText() || "Error: serial is not connected"}\n`);
            return;
        }

        try {
            await serialSession.writeText("terminal", text);
        } catch (error) {
            writeError(`Error: ${error.message}\n`);
        }
    }

    function startIntervalSend() {
        if (disposed) {
            return;
        }
        if (intervalSendTimer) {
            stopIntervalSend();
            return;
        }

        const intervalMs = Number(sendIntervalInput ? sendIntervalInput.value : NaN);
        if (!Number.isFinite(intervalMs) || intervalMs < 10) {
            writeError("Error: send interval must be at least 10 ms\n");
            return;
        }
        if (!atCommandInput || !atCommandInput.value) {
            writeError("Error: enter data before starting interval send\n");
            return;
        }

        intervalSendBtn.textContent = "Stop Interval";
        intervalSendBtn.classList.add("active");
        sendCommand({ clearInput: false });
        intervalSendTimer = setInterval(async () => {
            if (intervalSendBusy) return;
            intervalSendBusy = true;
            try {
                await sendCommand({ clearInput: false });
            } finally {
                intervalSendBusy = false;
            }
        }, intervalMs);
    }

    function stopIntervalSend() {
        if (intervalSendTimer) {
            clearInterval(intervalSendTimer);
            intervalSendTimer = null;
        }
        intervalSendBusy = false;
        if (intervalSendBtn) {
            intervalSendBtn.textContent = "Start Interval";
            intervalSendBtn.classList.remove("active");
        }
    }

    function handleConnected() {
        if (disposed) {
            return;
        }
        consoleView.resetDisplay();
        refreshExportSessions();
        handleSessionChanged();
        if (quickSendPanel) {
            quickSendPanel.handleConnected();
        }
    }

    function handleDisconnected() {
        if (disposed) {
            return;
        }
        stopIntervalSend();
        clearUartRxBuffer();
        setTerminalReady(false);
        if (quickSendPanel) {
            quickSendPanel.handleDisconnected();
        }
    }

    function handleSessionChanged() {
        if (disposed) {
            return;
        }
        const terminalReady = serialSession ? serialSession.canWrite("terminal") : true;

        setTerminalReady(terminalReady);
        if (!terminalReady) {
            stopIntervalSend();
        }
        if (quickSendPanel && quickSendPanel.handleSessionChanged) {
            quickSendPanel.handleSessionChanged();
        }
    }

    function handleShown() {
        if (disposed) {
            return;
        }
        if (quickSendPanel && quickSendPanel.handleShown) {
            quickSendPanel.handleShown();
        }
        scrollTerminalOnShow();
    }

    function dispose() {
        if (disposed) {
            return;
        }
        disposed = true;
        if (typeof unsubscribeTerminalLog === "function") {
            unsubscribeTerminalLog();
            unsubscribeTerminalLog = null;
        }
        stopIntervalSend();
        clearUartRxBuffer();
        if (showLineTimeToggle) showLineTimeToggle.removeEventListener("change", handleShowLineTimeChange);
        if (hexSendToggle) hexSendToggle.removeEventListener("change", handleHexToggleChange);
        if (rxIdleInput) rxIdleInput.removeEventListener("change", handleRxIdleChange);
        if (terminalOutput) {
            terminalOutput.removeEventListener("click", handleTerminalOutputClick);
            terminalOutput.removeEventListener("keydown", handleTerminalOutputKeydown);
        }
        document.removeEventListener("keydown", handleTerminalKeyCapture, true);
        if (sendCmdBtn) sendCmdBtn.removeEventListener("click", handleSendClick);
        if (intervalSendBtn) intervalSendBtn.removeEventListener("click", handleIntervalSendClick);
        if (atCommandInput) {
            atCommandInput.removeEventListener("keydown", handleAtCommandKeydown);
            atCommandInput.removeEventListener("input", handleAtCommandInput);
        }
        if (quickSendPanel && typeof quickSendPanel.dispose === "function") {
            quickSendPanel.dispose();
        }
        consoleView.dispose();
        if (ownsTerminalLog) {
            logService.dispose();
        }
    }

    function setTerminalReady(ready) {
        if (atCommandInput) atCommandInput.disabled = !ready;
        if (sendCmdBtn) sendCmdBtn.disabled = !ready;
        if (sendIntervalInput) sendIntervalInput.disabled = !ready;
        if (intervalSendBtn) intervalSendBtn.disabled = !ready;
    }

    // Keep this object as the stable lifecycle interface consumed by the page runtime.
    return Object.freeze({
        handleConnected,
        handleDisconnected,
        handleSessionChanged,
        handleShown,
        handleSerialData,
        clear,
        stopIntervalSend,
        dispose,
    });
}

function formatExportSessionTime(timestamp) {
    return new Date(timestamp).toLocaleString();
}

function createTerminalQuickSendPanel(options) {
    if (typeof appModules.createQuickSendPanel !== "function") {
        return {
            handleConnected() {},
            handleDisconnected() {},
            handleSessionChanged() {},
            handleShown() {},
            dispose() {},
        };
    }

    return appModules.createQuickSendPanel(options);
}

window.TermPWA = window.TermPWA || {};
window.TermPWA.createTerminalPage = createTerminalPage;
})();
