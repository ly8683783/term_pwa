(function () {
const appModules = window.TermPWA || {};

const COPY_WARN_LENGTH = 2000000;
const DEFAULT_FLUSH_INTERVAL_MS = 10;
const DEFAULT_TRIM_TARGET_RATIO = 0.8;
const TEXT_NODE_CHUNK_SIZE = 16384;
const BUTTON_ICONS = {
    copy: {
        idle: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 7A2 2 0 0 1 10 5H19A2 2 0 0 1 21 7V16A2 2 0 0 1 19 18H17V20A2 2 0 0 1 15 22H6A2 2 0 0 1 4 20V11A2 2 0 0 1 6 9H8V7ZM10 7V16H19V7H10ZM6 11V20H15V18H10A2 2 0 0 1 8 16V11H6Z"></path></svg>',
        success: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3.75 8.75 6.5 11.5 12.25 4.5"></path></svg>',
        empty: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.8"></circle><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8" d="M8 4.4v4.1"></path><circle cx="8" cy="11.4" r="0.8" fill="currentColor"></circle></svg>',
        failed: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2" d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"></path></svg>',
    },
    export: {
        idle: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3L17 8H14V14H10V8H7L12 3ZM5 16H7V19H17V16H19V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V16Z"></path></svg>',
        success: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3.75 8.75 6.5 11.5 12.25 4.5"></path></svg>',
        empty: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.8"></circle><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8" d="M8 4.4v4.1"></path><circle cx="8" cy="11.4" r="0.8" fill="currentColor"></circle></svg>',
        failed: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2" d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"></path></svg>',
    },
};

function createUartConsole({
    outputElement,
    copyButton,
    exportButton,
    clearButton,
    noticeElement,
    themeApi,
    themeSelect = null,
    followThemeChanges = true,
    autoScrollToggle,
    maxNodes = Infinity,
    maxChars = Infinity,
    flushIntervalMs = DEFAULT_FLUSH_INTERVAL_MS,
    trimTargetRatio = DEFAULT_TRIM_TARGET_RATIO,
    getExportFileName = () => "uart-log.txt",
    getExportText = () => outputElement ? outputElement.textContent : "",
    beforeExport = async () => {},
    onClear = () => {},
    clearNotice = "",
    debugLog = () => {},
} = {}) {
    let disposed = false;
    let noticeTimer = null;
    let flushTimer = null;
    let renderedChars = outputElement ? outputElement.textContent.length : 0;
    let pendingEntries = [];
    const buttonTimers = new Map();

    const handleCopyClick = () => copyText().catch(error => debugLog("UART output copy failed", error));
    const handleExportClick = () => exportText().catch(error => debugLog("UART output export failed", error));
    const handleClearClick = () => clear().catch(error => debugLog("UART output clear failed", error));
    const handleThemeSelectChange = () => {
        if (!themeSelect) return;
        const nextTheme = themeApi && typeof themeApi.save === "function"
            ? themeApi.save(themeSelect.value)
            : themeSelect.value;
        setTheme(nextTheme);
    };
    const handleThemeStorageChange = event => {
        if (themeApi && event.key === themeApi.key) setTheme();
    };
    const handleThemeChange = event => setTheme(event.detail && event.detail.theme);

    if (copyButton) copyButton.addEventListener("click", handleCopyClick);
    if (exportButton) exportButton.addEventListener("click", handleExportClick);
    if (clearButton) clearButton.addEventListener("click", handleClearClick);
    if (themeSelect) themeSelect.addEventListener("change", handleThemeSelectChange);
    if (followThemeChanges && themeApi) {
        window.addEventListener("storage", handleThemeStorageChange);
        if (themeApi.changeEvent) window.addEventListener(themeApi.changeEvent, handleThemeChange);
    }
    setTheme();

    function appendText(text, className = "") {
        if (disposed || !outputElement || !text) return;
        enqueueText("text", String(text), className);
    }

    function appendFragment(fragment) {
        if (disposed || !outputElement || !fragment) return;
        pendingEntries.push({ type: "fragment", fragment });
        scheduleFlush();
    }

    function appendRawText(text) {
        if (disposed || !outputElement || !text) return;
        enqueueText("raw", String(text));
    }

    function enqueueText(type, text, className = "") {
        const previous = pendingEntries[pendingEntries.length - 1];
        if (previous && previous.type === type && previous.className === className) {
            previous.text += text;
        } else {
            pendingEntries.push({ type, text, className });
        }
        scheduleFlush();
    }

    function scheduleFlush() {
        if (flushTimer || disposed) return;
        const delay = Number.isFinite(flushIntervalMs) ? Math.max(0, flushIntervalMs) : DEFAULT_FLUSH_INTERVAL_MS;
        flushTimer = setTimeout(flush, delay);
    }

    function flush() {
        if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }
        if (!outputElement || pendingEntries.length === 0) return;

        const entries = pendingEntries;
        pendingEntries = [];
        const batch = document.createDocumentFragment();

        entries.forEach(entry => {
            if (entry.type === "fragment") {
                renderedChars += entry.fragment.textContent.length;
                batch.appendChild(entry.fragment);
                return;
            }
            for (let offset = 0; offset < entry.text.length; offset += TEXT_NODE_CHUNK_SIZE) {
                const chunk = entry.text.slice(offset, offset + TEXT_NODE_CHUNK_SIZE);
                renderedChars += chunk.length;
                if (entry.type === "raw") {
                    batch.appendChild(document.createTextNode(chunk));
                } else {
                    const span = document.createElement("span");
                    span.className = entry.className;
                    span.appendChild(document.createTextNode(chunk));
                    batch.appendChild(span);
                }
            }
        });

        outputElement.appendChild(batch);
        trimNodes();
        scrollToBottom();
    }

    function scrollToBottom({ force = false } = {}) {
        if (!outputElement || (!force && autoScrollToggle && !autoScrollToggle.checked)) return;
        outputElement.scrollTop = outputElement.scrollHeight;
    }

    function setTheme(theme) {
        if (!outputElement) return theme || "bright-dark";
        const requestedTheme = theme || (themeApi && typeof themeApi.load === "function" ? themeApi.load() : null);
        let nextTheme;
        if (themeApi && typeof themeApi.apply === "function") {
            nextTheme = themeApi.apply(outputElement, requestedTheme);
        } else {
            nextTheme = requestedTheme || "bright-dark";
            outputElement.dataset.theme = nextTheme;
        }
        if (themeApi && typeof themeApi.syncSelect === "function") {
            themeApi.syncSelect(themeSelect, nextTheme);
        } else if (themeSelect) {
            themeSelect.value = nextTheme;
        }
        return nextTheme;
    }

    async function copyText() {
        flush();
        const text = outputElement ? outputElement.textContent : "";
        if (!text) {
            setButtonState(copyButton, "copy", "empty");
            return;
        }
        if (text.length > COPY_WARN_LENGTH && !confirm("UART output is large. Copying may freeze the page. Continue?")) return;
        try {
            await navigator.clipboard.writeText(text);
            setButtonState(copyButton, "copy", "success");
        } catch (error) {
            setButtonState(copyButton, "copy", "failed");
            throw error;
        }
    }

    async function exportText() {
        try {
            await beforeExport();
            flush();
            const text = await getExportText();
            if (!text) {
                setButtonState(exportButton, "export", "empty");
                return;
            }
            const filename = getExportFileName();
            const picker = appModules.filePicker;
            if (picker) {
                picker.downloadTextFile({ suggestedName: filename, text, type: "text/plain" });
            } else {
                const link = document.createElement("a");
                link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
                link.download = filename;
                link.click();
                URL.revokeObjectURL(link.href);
            }
            setButtonState(exportButton, "export", "success");
        } catch (error) {
            setButtonState(exportButton, "export", "failed");
            throw error;
        }
    }

    async function clear() {
        if (disposed) return;
        cancelPendingFlush();
        if (outputElement) {
            outputElement.replaceChildren();
            outputElement.scrollTop = 0;
        }
        renderedChars = 0;
        await onClear();
        if (clearNotice) showNotice(clearNotice);
    }

    function resetDisplay() {
        cancelPendingFlush();
        if (outputElement) {
            outputElement.replaceChildren();
            outputElement.scrollTop = 0;
        }
        renderedChars = 0;
    }

    function cancelPendingFlush() {
        if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }
        pendingEntries = [];
    }

    function trimNodes() {
        if (!outputElement) return;
        const exceedsNodeLimit = Number.isFinite(maxNodes) && outputElement.childNodes.length > maxNodes;
        const exceedsCharLimit = Number.isFinite(maxChars) && renderedChars > maxChars;
        if (!exceedsNodeLimit && !exceedsCharLimit) return;

        const ratio = Number.isFinite(trimTargetRatio)
            ? Math.min(1, Math.max(0.1, trimTargetRatio))
            : DEFAULT_TRIM_TARGET_RATIO;
        const targetNodes = Number.isFinite(maxNodes) ? Math.floor(maxNodes * ratio) : Infinity;
        const targetChars = Number.isFinite(maxChars) ? Math.floor(maxChars * ratio) : Infinity;

        while (outputElement.firstChild &&
               (outputElement.childNodes.length > targetNodes || renderedChars > targetChars)) {
            const first = outputElement.firstChild;
            renderedChars = Math.max(0, renderedChars - (first.textContent || "").length);
            outputElement.removeChild(first);
        }
    }

    function showNotice(message) {
        if (!noticeElement || !message) return;
        noticeElement.textContent = message;
        noticeElement.classList.add("visible");
        if (noticeTimer) clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => noticeElement.classList.remove("visible"), 2000);
    }

    function setButtonState(button, type, state) {
        if (!button) return;
        const labels = type === "copy"
            ? { success: "Copied", empty: "Nothing to copy", failed: "Copy failed", idle: "Copy UART output" }
            : { success: "Exported", empty: "No log to export", failed: "Export failed", idle: "Export UART log" };
        button.classList.remove("copy-state-success", "copy-state-empty", "copy-state-failed");
        if (state !== "idle") button.classList.add(`copy-state-${state}`);
        button.innerHTML = BUTTON_ICONS[type][state] || BUTTON_ICONS[type].idle;
        button.title = labels[state];
        button.setAttribute("aria-label", labels[state]);
        const timer = buttonTimers.get(button);
        if (timer) clearTimeout(timer);
        if (state !== "idle") {
            buttonTimers.set(button, setTimeout(() => setButtonState(button, type, "idle"), 900));
        }
    }

    function dispose() {
        if (disposed) return;
        flush();
        disposed = true;
        if (copyButton) copyButton.removeEventListener("click", handleCopyClick);
        if (exportButton) exportButton.removeEventListener("click", handleExportClick);
        if (clearButton) clearButton.removeEventListener("click", handleClearClick);
        if (themeSelect) themeSelect.removeEventListener("change", handleThemeSelectChange);
        if (followThemeChanges && themeApi) {
            window.removeEventListener("storage", handleThemeStorageChange);
            if (themeApi.changeEvent) window.removeEventListener(themeApi.changeEvent, handleThemeChange);
        }
        if (flushTimer) clearTimeout(flushTimer);
        if (noticeTimer) clearTimeout(noticeTimer);
        buttonTimers.forEach(timer => clearTimeout(timer));
        buttonTimers.clear();
    }

    return { appendText, appendFragment, appendRawText, flush, scrollToBottom, clear, resetDisplay, setTheme, exportText, showNotice, dispose };
}

window.TermPWA = { ...appModules, createUartConsole };
})();
