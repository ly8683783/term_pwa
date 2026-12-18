const debugLog = (message, detail) => window.appDebugLog && window.appDebugLog(message, detail);
debugLog("main script start");
const appModules = window.TermPWA || {};
const APP_CACHE_NAME = appModules.APP_VERSION || "unknown";

if (!appModules.SerialPortManager || !appModules.createSerialEventBus || !appModules.createSerialSession || !appModules.createPageRuntime || !appModules.buildPageDefinitions || !appModules.createUiState || !appModules.createTerminalLogStore || !appModules.createTerminalLogService) {
    debugLog("core globals missing", {
        SerialPortManager: Boolean(appModules.SerialPortManager),
        createSerialEventBus: Boolean(appModules.createSerialEventBus),
        createSerialSession: Boolean(appModules.createSerialSession),
        createPageRuntime: Boolean(appModules.createPageRuntime),
        buildPageDefinitions: Boolean(appModules.buildPageDefinitions),
        createUiState: Boolean(appModules.createUiState),
        createTerminalLogStore: Boolean(appModules.createTerminalLogStore),
        createTerminalLogService: Boolean(appModules.createTerminalLogService),
    });
    throw new Error("Required core scripts failed to load.");
}
debugLog("classic scripts loaded");
debugLog("browser security context", {
    isSecureContext: window.isSecureContext,
    hasNavigatorSerial: Boolean(navigator.serial),
    protocol: window.location.protocol,
    hostname: window.location.hostname,
    origin: window.location.origin,
});

if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        registerServiceWorker();
    });
}

const portSelect = document.getElementById('portSelect');
const appVersionInfo = document.getElementById('appVersionInfo');
const pwaUpdatePrompt = document.getElementById('pwaUpdatePrompt');
const pwaUpdateBtn = document.getElementById('pwaUpdateBtn');
const connectBtn = document.getElementById('connectBtn');
const connectText = document.getElementById('connectText');
const autoConnectToggle = document.getElementById('autoConnectToggle');
const autoDetectToggle = document.getElementById('autoDetectToggle');
const statusMessage = document.getElementById('statusMessage');
const welcomeDetectDeviceBtn = document.getElementById('welcomeDetectDeviceBtn');
const welcomeDeviceName = document.getElementById('welcomeDeviceName');
const welcomeDeviceStatus = document.getElementById('welcomeDeviceStatus');
debugLog("dom refs resolved", {
    connectBtn: Boolean(connectBtn),
    portSelect: Boolean(portSelect),
    autoDetectToggle: Boolean(autoDetectToggle),
});

let uiState = null;
let waitingServiceWorker = null;
let serviceWorkerRefreshing = false;
let appDisposed = false;
let deviceProfilePromise = null;
let manualDeviceSelector = null;
let connectionLifecycleState = "disconnected";
const pageRegistry = new Map();
const serviceRegistry = new Map();
const terminalLog = appModules.createTerminalLogService({
    store: appModules.createTerminalLogStore({ debugLog }),
    debugLog,
});
serviceRegistry.set("terminalLog", terminalLog);
const pageRuntime = appModules.createPageRuntime({
    pageRegistry,
    hasCapability: hasActiveCapability,
    debugLog,
});
const switchView = pageRuntime.switchView;
const dispatchPageLifecycle = pageRuntime.dispatchPageLifecycle;
const updateFeatureVisibility = pageRuntime.updateFeatureVisibility;

if (appVersionInfo) {
    appVersionInfo.textContent = `Application Version: ${APP_CACHE_NAME}`;
}
const welcomeVersionInfo = document.getElementById('welcomeVersionInfo');
if (welcomeVersionInfo) {
    welcomeVersionInfo.textContent = `Application Version: ${APP_CACHE_NAME}`;
}

function registerServiceWorker() {
    navigator.serviceWorker.register("./service_worker.js", { updateViaCache: "none" })
        .then(registration => {
            debugLog("service worker registered", { scope: registration.scope });
            watchServiceWorkerUpdate(registration);
            return registration.update();
        })
        .catch(error => {
            debugLog("service worker registration failed", error);
        });

    navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (serviceWorkerRefreshing) return;
        serviceWorkerRefreshing = true;
        window.location.reload();
    });
}

function watchServiceWorkerUpdate(registration) {
    if (registration.waiting && navigator.serviceWorker.controller) {
        showPwaUpdatePrompt(registration.waiting);
    }

    registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        if (!worker) return;

        debugLog("service worker update found");
        worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
                showPwaUpdatePrompt(worker);
            }
        });
    });
}

function showPwaUpdatePrompt(worker) {
    waitingServiceWorker = worker;
    if (pwaUpdatePrompt) {
        pwaUpdatePrompt.hidden = false;
    }
    debugLog("service worker update ready");
}

if (pwaUpdateBtn) {
    pwaUpdateBtn.addEventListener("click", () => {
        if (!waitingServiceWorker) return;

        pwaUpdateBtn.disabled = true;
        pwaUpdateBtn.textContent = "Updating...";
        waitingServiceWorker.postMessage({ type: "SKIP_WAITING" });
    });
}

pageRuntime.bindMenuNavigation();

function onDataReceived(data, bytes) {
    const byteLength = bytes ? bytes.length : data.length;
    debugLog("serial data received", { length: byteLength });
    serialBus.emitData({ text: data, bytes });
}

const serialManager = new appModules.SerialPortManager(onDataReceived);
debugLog("serial manager created", { supported: serialManager.isSupported() });
const serialBus = appModules.createSerialEventBus();
debugLog("serial event bus created");
const serialSession = appModules.createSerialSession({
    serialManager,
    serialBus,
    onStatusChange: updateSessionUI,
});
debugLog("serial session created");
uiState = appModules.createUiState({
    appModules,
    serialManager,
    serialSession,
    statusMessage,
    welcomeDeviceName,
    welcomeDeviceStatus,
    welcomeDetectDeviceBtn,
    onDeviceProfileChanged: (profileName, selection) => {
        updateFeatureVisibility();
        manualDeviceSelector?.render();
        dispatchPageLifecycle("onDeviceProfileChanged", {
            profileName,
            selection,
            activeViewId: pageRuntime.getActiveViewId(),
            reason: selection && selection.reason ? selection.reason : "profile-change",
        });
    },
    onWelcomeRender: () => manualDeviceSelector?.render(),
});
debugLog("ui state created");
manualDeviceSelector = appModules.createManualDeviceSelector({
    select: document.getElementById("welcomeManualDeviceSelect"),
    button: document.getElementById("welcomeManualDeviceBtn"),
    appModules,
    getProfiles: appModules.getManualDeviceProfiles,
    getSelection: () => uiState.getActiveDeviceSelection(),
    isBusy: () => serialManager.isBusy(),
    onApply: selectedProfile => {
        const statusText = serialManager.isConnected()
            ? `${selectedProfile.name} selected manually.`
            : `${selectedProfile.name} selected manually. Connect a device to continue.`;
        uiState.setActiveDeviceProfile(
            selectedProfile.profileName,
            statusText,
            { source: "manual", reason: "manual-selection" }
        );
        debugLog("manual device profile selected", { profileName: selectedProfile.profileName });
    },
});
updateFeatureVisibility();
initializePages();
serviceRegistry.set("documentationNavigation", createDocumentationNavigationSafely());
serviceRegistry.set("deviceDetector", createDeviceDetectorSafely());
registerPageSubscriptions();
updateFeatureVisibility();
uiState.renderWelcomeDevice();
window.addEventListener("beforeunload", disposeApp);

async function init() {
    debugLog("init start");
    const autoConnect = localStorage.getItem('autoConnect') === 'true';
    const storedAutoDetect = localStorage.getItem('autoDetect');
    const autoDetect = storedAutoDetect === null ? true : storedAutoDetect === 'true';
    autoConnectToggle.checked = autoConnect;
    autoDetectToggle.checked = autoDetect;
    debugLog("auto connect setting", { autoConnect, autoDetect });

    await updatePortList();

    if (autoConnect && serialManager.isSupported() && !serialManager.isBusy()) {
        const entries = await serialManager.getPortEntries();
        debugLog("auto connect ports", { count: entries.length });
        if (entries.length > 0) {
            tryConnect(entries[0].port);
        }
    }
}

function initializePages() {
    appModules.buildPageDefinitions({
        appModules,
        serialManager,
        serialSession,
        terminalLog,
        debugLog,
        getService,
        switchView,
        isPageActive: viewId => pageRuntime.getActiveViewId() === viewId,
        ensureDeviceConfigProfile,
        documentationHelp: appModules.DOCUMENTATION_HELP || null,
        documentationGroups: appModules.DOCUMENTATION_GROUPS || [],
    }).forEach(definition => {
        const page = createPageSafely(definition);
        definition.page = page;
        definition.unsubscribers = [];
        pageRegistry.set(definition.viewId, definition);
    });
}

function createPageSafely(definition) {
    try {
        const page = definition.create();
        debugLog(`${definition.key} page created`);
        return page || definition.fallback();
    } catch (error) {
        debugLog(`${definition.key} page creation failed`, error);
        console.error(`${definition.key} page creation failed:`, error);
        return definition.fallback();
    }
}

function registerPageSubscriptions() {
    const subscribeMethods = {
        data: serialBus.subscribeData,
        text: serialBus.subscribeText,
        bytes: serialBus.subscribeBytes,
    };

    pageRegistry.forEach(definition => {
        (definition.subscriptions || []).forEach(subscription => {
            try {
                const type = subscription.type || "text";
                const subscribe = subscribeMethods[type];
                if (typeof subscribe !== "function") {
                    throw new Error(`unsupported serial subscription type: ${type}`);
                }
                const unsubscribe = subscribe(
                    subscription.owner,
                    subscription.handler(definition.page),
                    subscription.options || {}
                );
                if (typeof unsubscribe === "function") {
                    definition.unsubscribers.push(unsubscribe);
                }
            } catch (error) {
                debugLog(`${definition.key} subscription failed`, error);
                console.error(`${definition.key} subscription failed:`, error);
            }
        });
    });
}

function getPageDefinition(viewId) {
    return pageRegistry.get(viewId) || null;
}

function getPage(viewId) {
    const definition = getPageDefinition(viewId);
    return definition ? definition.page : null;
}

function getService(key) {
    return serviceRegistry.get(key) || null;
}

function disposePage(viewId) {
    const definition = getPageDefinition(viewId);
    if (!definition) {
        return;
    }

    const unsubscribers = Array.isArray(definition.unsubscribers) ? definition.unsubscribers : [];
    while (unsubscribers.length) {
        const unsubscribe = unsubscribers.pop();
        try {
            unsubscribe();
        } catch (error) {
            debugLog(`${definition.key} unsubscribe failed`, error);
            console.error(`${definition.key} unsubscribe failed:`, error);
        }
    }

    if (definition.page && typeof definition.page.dispose === "function") {
        try {
            definition.page.dispose();
        } catch (error) {
            debugLog(`${definition.key} dispose failed`, error);
            console.error(`${definition.key} dispose failed:`, error);
        }
    }

    definition.page = definition.fallback();
    definition.unsubscribers = [];
}

function disposeAllPages() {
    pageRegistry.forEach((definition, viewId) => {
        disposePage(viewId);
    });
}

function disposeService(key) {
    const service = getService(key);
    if (!service) {
        return;
    }

    if (typeof service.dispose === "function") {
        try {
            service.dispose();
        } catch (error) {
            debugLog(`${key} service dispose failed`, error);
            console.error(`${key} service dispose failed:`, error);
        }
    }

    serviceRegistry.delete(key);
}

function disposeAllServices() {
    Array.from(serviceRegistry.keys()).forEach(key => {
        disposeService(key);
    });
}

function createDocumentationNavigationSafely() {
    const fallback = {
        setSelection() {},
        dispose() {},
    };
    const page = getPage("view-api-guide");
    if (!page || typeof page.isAvailable !== "function" || !page.isAvailable()) {
        debugLog("documentation navigation skipped because the page is unavailable");
        return fallback;
    }

    try {
        const navigation = appModules.createDocumentationNavigation({
            rootSelector: "#documentationGroups",
            helpDocument: appModules.DOCUMENTATION_HELP || null,
            groups: appModules.DOCUMENTATION_GROUPS || [],
            debugLog,
            onSelect: documentId => {
                const documentationPage = getPage("view-api-guide");
                if (!documentationPage || !documentationPage.selectDocument(documentId)) return;
                switchView("view-api-guide");
                getService("documentationNavigation")?.setSelection(
                    documentationPage.getCurrentDocumentId(),
                    pageRuntime.getActiveViewId() === "view-api-guide"
                );
            },
        });
        if (!navigation) throw new Error("createDocumentationNavigation returned falsy value");
        debugLog("documentation navigation created");
        return navigation;
    } catch (error) {
        debugLog("documentation navigation creation failed", error);
        console.error("Documentation navigation creation failed:", error);
        return fallback;
    }
}

function disposeApp() {
    if (appDisposed) {
        return;
    }
    appDisposed = true;
    try {
        terminalLog.endConnection();
    } catch (error) {
        debugLog("terminal log session close failed", error);
    }
    manualDeviceSelector?.dispose();
    disposeAllPages();
    disposeAllServices();
}

function createDeviceDetectorSafely() {
    try {
        const detector = appModules.createDeviceDetector({
            serialSession,
            serialBus,
            debugLog,
        });
        if (detector) {
            debugLog("device detector created");
            return detector;
        }
        throw new Error("createDeviceDetector returned falsy value");
    } catch (error) {
        debugLog("device detector creation failed", error);
        console.error("device detector creation failed:", error);
        return {
            async detect() {
                return { profileName: "UNKNOWN", mode: "unknown" };
            },
            dispose() {},
        };
    }
}

async function updatePortList() {
    debugLog("updatePortList start", { supported: serialManager.isSupported() });
    if (!serialManager.isSupported()) {
        portSelect.innerHTML = '<option value="unsupported">Web Serial unavailable</option>';
        portSelect.disabled = true;
        autoConnectToggle.disabled = true;
        uiState.setStatusMessageText("Status: Web Serial unavailable");
        dispatchPageLifecycle("onUnavailable", "Status: Web Serial requires Chrome/Chromium over localhost or HTTPS.");
        return [];
    }

    const entries = await serialManager.getPortEntries();
    debugLog("authorized ports loaded", { count: entries.length });
    portSelect.innerHTML = '<option value="request">Select your device...</option>';

    entries.forEach((entry, index) => {
        const option = document.createElement('option');
        option.value = String(index);
        option.text = entry.displayName;
        portSelect.appendChild(option);
    });

    portSelect.appendChild(new Option("Add new device...", "request_new"));
    selectCurrentPort(entries);

    return entries;
}

function selectCurrentPort(entries) {
    const currentPortIndex = entries.findIndex(entry => entry.port === serialManager.port);
    portSelect.value = currentPortIndex >= 0 ? String(currentPortIndex) : "request";
    return currentPortIndex;
}

portSelect.addEventListener('change', async () => {
    if (serialManager.isBusy()) {
        await updatePortList();
        return;
    }

    const selectedValue = portSelect.value;
    if (selectedValue === 'request_new') {
        try {
            const requestedEntry = await serialManager.requestNewPortEntry();
            const entries = await updatePortList();
            if (requestedEntry) {
                const requestedIndex = entries.findIndex(entry => entry.port === requestedEntry.port);
                if (requestedIndex >= 0) {
                    portSelect.value = String(requestedIndex);
                    await tryConnect(requestedEntry.port);
                }
            }
        } catch (e) {
            console.error("Device selection cancelled", e);
            await updatePortList();
        }
        return;
    }

    if (selectedValue === "request") {
        await updatePortList();
        return;
    }

    const entries = await serialManager.getPortEntries();
    const targetPort = entries[selectedValue] && entries[selectedValue].port;
    if (!targetPort) {
        return;
    }

    if (serialManager.isConnected()) {
        if (targetPort === serialManager.port) {
            return;
        }
        await switchConnectedPort(selectedValue);
    } else {
        await tryConnect(targetPort);
    }
});

async function switchConnectedPort(selectedValue) {
    if (serialManager.isBusy()) {
        return;
    }

    try {
        const entries = await serialManager.getPortEntries();
        const nextPort = entries[selectedValue] && entries[selectedValue].port;
        if (!nextPort || nextPort === serialManager.port) {
            return;
        }

        debugLog("switch serial port start", { selectedValue });
        await disconnectCurrentDevice("port-switch");
        await performConnection(nextPort);
        debugLog("switch serial port success", { selectedValue });
    } catch (error) {
        debugLog("switch serial port failed", error);
        console.error("Switch port failed:", error);
        alert("Failed to switch device: " + error.message);
        updateUI();
        await updatePortList();
    }
}

autoConnectToggle.addEventListener('change', () => {
    localStorage.setItem('autoConnect', autoConnectToggle.checked);
});

autoDetectToggle.addEventListener('change', () => {
    localStorage.setItem('autoDetect', autoDetectToggle.checked);
});

async function tryConnect(targetPort = null) {
    if (serialManager.isBusy()) {
        return;
    }

    debugLog("tryConnect start", { hasTargetPort: Boolean(targetPort), selectedValue: portSelect.value });
    try {
        let portObj = targetPort;
        if (!portObj) {
            const selectedValue = portSelect.value;
            const entries = await serialManager.getPortEntries();
            debugLog("tryConnect authorized ports", { count: entries.length, selectedValue });

            if (selectedValue === 'request') {
                portObj = null;
            } else if (entries[selectedValue]) {
                portObj = entries[selectedValue].port;
            }
        }

        await performConnection(portObj);
    } catch (error) {
        debugLog("serial connect failed", error);
        console.error("Connection failed:", error);
        alert("Failed to connect: " + error.message);
        updateUI();
        await updatePortList();
    }
}

async function performConnection(portObj) {
    debugLog("serial connect call", { hasPortObj: Boolean(portObj), baudRate: 115200 });
    const connectPromise = serialManager.connect(portObj, 115200);
    updateUI();
    const connectedPort = await connectPromise;
    debugLog("serial connect success");
    notifyConnected();
    updateSessionUI();
    updateUI();
    if (connectedPort) {
        await updatePortList();
    }
    
    const selection = uiState.getActiveDeviceSelection();
    if (selection.source === "manual" && selection.profileName !== "UNKNOWN") {
        const profile = appModules.getDeviceProfile(selection.profileName);
        uiState.setWelcomeStatus(`${profile.name} selected manually.`);
    } else if (autoDetectToggle.checked) {
        uiState.setActiveDeviceProfile("UNKNOWN", "Detecting device...", {
            source: "unknown",
            reason: "connection",
        });
        await detectDevice();
    } else {
        uiState.setActiveDeviceProfile("UNKNOWN", "Device connected. Click Detect Device.", {
            source: "unknown",
            reason: "connection",
        });
    }

}

async function disconnectCurrentDevice(reason) {
    const context = { reason };
    dispatchPageLifecycle("beforeDisconnect", context);

    const disconnectPromise = serialManager.disconnect({ notify: false });
    updateUI();

    let disconnectError = null;
    try {
        await disconnectPromise;
    } catch (error) {
        disconnectError = error;
    }

    if (!serialManager.isConnected()) {
        serialSession.reset();
        const selection = uiState.getActiveDeviceSelection();
        if (selection.source === "manual" && selection.profileName !== "UNKNOWN") {
            const profile = appModules.getDeviceProfile(selection.profileName);
            uiState.setWelcomeStatus(`${profile.name} selected manually. Connect a device to continue.`);
        } else {
            const statusText = reason === "physical-loss"
                ? "Serial disconnected."
                : reason === "port-switch"
                    ? "Switching serial device..."
                    : "Disconnected.";
            uiState.setActiveDeviceProfile("UNKNOWN", statusText, {
                source: "unknown",
                reason,
            });
        }
        notifyDisconnected(context);
    }

    try {
        await updatePortList();
    } finally {
        updateUI();
    }

    if (disconnectError) {
        throw disconnectError;
    }
}

async function tryDisconnect(reason = "user-request") {
    if (serialManager.isBusy()) {
        return;
    }

    debugLog("tryDisconnect start", { reason });
    try {
        await disconnectCurrentDevice(reason);
        debugLog("tryDisconnect success", { reason });
    } catch (error) {
        debugLog("tryDisconnect failed", error);
        console.error("Disconnect failed:", error);
        updateUI();
    }
}

function updateUI(connected = serialManager.isConnected()) {
    const state = serialManager.getState();
    const busy = serialManager.isBusy();

    debugLog("updateUI", { connected, state });
    portSelect.disabled = busy || !serialManager.isSupported();
    connectBtn.classList.toggle('disabled', busy);
    connectBtn.setAttribute('aria-disabled', busy ? 'true' : 'false');

    if (state === "connecting") {
        connectBtn.classList.remove('connected');
        connectText.innerText = "Connecting...";
        uiState.setStatusMessageText("Status: Connecting...");
        uiState.renderWelcomeDevice("Connecting...");
        return;
    }

    if (state === "disconnecting") {
        connectBtn.classList.add('connected');
        connectText.innerText = "Disconnecting...";
        uiState.setStatusMessageText("Status: Disconnecting...");
        uiState.renderWelcomeDevice("Disconnecting...");
        return;
    }

    if (connected) {
        connectBtn.classList.add('connected');
        connectText.innerText = "Disconnect";
        uiState.renderWelcomeDevice();
    } else {
        connectBtn.classList.remove('connected');
        connectText.innerText = "Connect";
        uiState.setStatusMessageValue("Disconnected", "disconnected");
        uiState.renderWelcomeDevice();
    }
}

function notifyConnected() {
    if (connectionLifecycleState === "connected") {
        return;
    }
    connectionLifecycleState = "connected";
    debugLog("serial lifecycle connected");
    terminalLog.beginConnection();
    dispatchPageLifecycle("onConnected");
}

function notifyDisconnected(context) {
    if (connectionLifecycleState === "disconnected") {
        return;
    }
    connectionLifecycleState = "disconnected";
    debugLog("serial lifecycle disconnected", context);
    dispatchPageLifecycle("onDisconnected", context);
    terminalLog.endConnection();
}

function updateSessionUI() {
    if (!serialManager || !serialManager.isConnected()) {
        return;
    }

    uiState.setStatusMessageValue("Connected", "connected");
    dispatchPageLifecycle("onSessionChanged");
    uiState.renderWelcomeDevice();
}

connectBtn.addEventListener('click', () => {
    if (serialManager.isBusy()) {
        return;
    }

    debugLog("connect button clicked", {
        connected: serialManager.isConnected(),
        state: serialManager.getState(),
    });
    if (serialManager.isConnected()) {
        tryDisconnect();
    } else {
        tryConnect();
    }
});

if (welcomeDetectDeviceBtn) {
    welcomeDetectDeviceBtn.addEventListener("click", () => {
        detectDevice().catch(error => {
            debugLog("device detect failed", error);
            uiState.setWelcomeStatus(`Detect failed: ${error.message}`);
        });
    });
}

async function detectDevice() {
    if (!serialManager.isConnected()) {
        uiState.setWelcomeStatus("Connect a device first.");
        return uiState.getActiveDeviceSelection();
    }
    if (serialManager.isBusy()) {
        uiState.setWelcomeStatus("Serial is busy. Try again later.");
        return uiState.getActiveDeviceSelection();
    }

    return ensureDeviceProfile({ force: true, reason: "user-detect" });
}

async function ensureDeviceProfile({ force = false, reason = "application" } = {}) {
    if (!serialManager.isConnected()) {
        throw new Error("Connect a device first.");
    }

    const currentSelection = uiState.getActiveDeviceSelection();
    if (!force && currentSelection.profileName && currentSelection.profileName !== "UNKNOWN") {
        return currentSelection;
    }
    if (deviceProfilePromise) {
        return deviceProfilePromise;
    }

    deviceProfilePromise = (async () => {
        uiState.setWelcomeStatus("Checking bootloader...");
        const detector = getService("deviceDetector");
        const result = await detector.detect();
        if (!serialManager.isConnected()) {
            throw new Error("Device disconnected during detection.");
        }

        const profileName = result.profileName || "UNKNOWN";
        const message = result.mode === "bootloader"
            ? "Flashloader detected."
            : result.mode === "application"
                ? `${profileName} application detected.`
                : "Device type is unknown.";
        const source = profileName === "UNKNOWN" ? "unknown" : "detected";
        uiState.setActiveDeviceProfile(profileName, message, { source, reason });
        debugLog("device detect result", { profileName, mode: result.mode, reason });
        return uiState.getActiveDeviceSelection();
    })().finally(() => {
        deviceProfilePromise = null;
    });

    return deviceProfilePromise;
}

async function ensureDeviceConfigProfile(options = {}) {
    const selection = await ensureDeviceProfile(options);
    const profile = appModules.getDeviceProfile(selection.profileName);
    return {
        profileName: selection.profileName,
        name: profile.name,
        configProfile: profile.configProfile || null,
    };
}

function hasActiveCapability(capability) {
    return uiState ? uiState.hasActiveCapability(capability) : false;
}

if (serialManager.isSupported()) {
    debugLog("register navigator.serial events");
    navigator.serial.addEventListener('connect', () => {
        debugLog("navigator serial connect event");
        updatePortList();
    });

    navigator.serial.addEventListener('disconnect', (e) => {
        debugLog("navigator serial disconnect event");
        if (serialManager.port === e.target) {
            tryDisconnect("physical-loss");
            return;
        }
        updatePortList();
    });
}

init().catch(error => {
    debugLog("init failed", error);
    console.error("Initialization failed:", error);
    uiState.setStatusMessageText(`Status: initialization failed - ${error.message}`);
});
