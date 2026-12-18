(function () {
    function buildPageDefinitions({
        appModules = window.TermPWA || {},
        serialManager,
        serialSession,
        terminalLog,
        debugLog = () => {},
        getService = () => null,
        switchView = () => {},
        isPageActive = () => false,
        ensureDeviceConfigProfile = async () => ({
            profileName: "UNKNOWN",
            name: "Unknown",
            configProfile: null,
        }),
        documentationHelp = null,
        documentationGroups = [],
    } = {}) {
        return [
            {
                key: "documentation",
                viewId: "view-api-guide",
                create: () => appModules.createDocumentationPage({
                    rootSelector: "#view-api-guide",
                    groups: documentationHelp
                        ? [{ id: "help", title: "Help", documents: [documentationHelp] }, ...documentationGroups]
                        : documentationGroups,
                    debugLog,
                    createResizeController: appModules.createHorizontalResizeController,
                    cacheVersion: appModules.APP_VERSION || "",
                }),
                fallback: () => createNoopPage([
                    "handleShown",
                    "handleHidden",
                    "selectDocument",
                    "getCurrentDocumentId",
                    "isAvailable",
                ], {
                    selectDocument: () => false,
                    getCurrentDocumentId: () => null,
                    isAvailable: () => false,
                }),
                onShow: page => {
                    getService("documentationNavigation")?.setSelection(page.getCurrentDocumentId(), true);
                    page.handleShown();
                },
                onHide: page => {
                    getService("documentationNavigation")?.setSelection(page.getCurrentDocumentId(), false);
                    page.handleHidden();
                },
            },
            {
                key: "terminal",
                viewId: "view-terminal",
                create: () => appModules.createTerminalPage({
                    rootSelector: "#view-terminal",
                    serialSession,
                    terminalLog,
                    debugLog,
                    createResizeController: appModules.createHorizontalResizeController,
                }),
                fallback: () => createNoopPage([
                    "handleConnected",
                    "handleDisconnected",
                    "handleSessionChanged",
                    "handleShown",
                    "handleSerialData",
                    "clear",
                    "stopIntervalSend",
                ]),
                onShow: page => page.handleShown(),
                onConnected: page => page.handleConnected(),
                onDisconnected: page => page.handleDisconnected(),
                onSessionChanged: page => page.handleSessionChanged(),
                beforeDisconnect: page => page.stopIntervalSend(),
                subscriptions: [
                    { type: "data", owner: "terminal", handler: page => data => page.handleSerialData(data) },
                ],
            },
            {
                key: "netview",
                viewId: "view-netview",
                create: () => appModules.createNetViewPage({
                    serialManager,
                    serialSession,
                    terminalLog,
                }),
                fallback: () => createNoopPage([
                    "handleSerialData",
                    "handleConnected",
                    "handleDisconnected",
                    "handleUnavailable",
                    "handleSessionChanged",
                    "redraw",
                    "stop",
                    "clear",
                    "isCollecting",
                ], {
                    isCollecting: () => false,
                }),
                onShow: page => page.redraw(),
                onHide: (page, toViewId, options = {}) => {
                    const message = options.reason === "unavailable"
                        ? "Status: stopped because NetView is unavailable for this device."
                        : "Status: stopped because NetView page was left.";
                    page.stop(message);
                },
                onConnected: page => page.handleConnected(),
                onDisconnected: page => page.handleDisconnected(),
                onUnavailable: (page, message) => page.handleUnavailable(message),
                onSessionChanged: page => page.handleSessionChanged(),
                subscriptions: [
                    { type: "text", owner: "netview", handler: page => text => page.handleSerialData(text) },
                ],
            },
            {
                key: "netview-wf88",
                viewId: "view-netview-wf88",
                create: () => appModules.createNetViewWF88Page(),
                fallback: () => createNoopPage(["redraw", "stop"]),
                onShow: page => page.redraw(),
                onHide: (page, toViewId, options = {}) => {
                    if (typeof page.stop !== "function") {
                        return;
                    }
                    const message = options.reason === "unavailable"
                        ? "Status: stopped because NetView is unavailable for this device."
                        : "Status: stopped because NetView page was left.";
                    page.stop(message);
                },
            },
            {
                key: "firmware",
                viewId: "view-firmware",
                create: () => appModules.createFirmwareUpdateDialog({
                    serialManager,
                    serialSession,
                    terminalLog,
                    debugLog,
                    showPage: () => switchView("view-firmware"),
                    isPageActive: () => isPageActive("view-firmware"),
                }),
                fallback: () => createNoopPage(["open", "handleShown", "handleConnected", "handleSerialText"]),
                onShow: page => page.handleShown(),
                onConnected: page => page.handleConnected(),
                subscriptions: [
                    { type: "text", owner: "firmware", handler: page => text => page.handleSerialText(text) },
                ],
            },
            {
                key: "config",
                viewId: "view-config",
                create: () => appModules.createConfigPage({
                    serialManager,
                    serialSession,
                    ensureDeviceConfigProfile,
                    terminalLog,
                    debugLog,
                }),
                fallback: () => createNoopPage([
                    "handleSerialData",
                    "handleConnected",
                    "handleDisconnected",
                    "handleUnavailable",
                    "handleShown",
                    "handleDeviceChanged",
                    "handleSessionChanged",
                ]),
                onShow: page => page.handleShown(),
                onConnected: page => page.handleConnected(),
                onDisconnected: page => page.handleDisconnected(),
                onUnavailable: (page, message) => page.handleUnavailable(message),
                onSessionChanged: page => page.handleSessionChanged(),
                onDeviceProfileChanged: (page, context = {}) => {
                    const deviceProfile = appModules.getDeviceProfile(context.profileName);
                    const connected = serialManager.isConnected();
                    const readImmediately = connected && context.activeViewId === "view-config" &&
                        (context.reason === "user-detect" || context.reason === "manual-selection");
                    page.handleDeviceChanged({
                        profileName: context.profileName || "UNKNOWN",
                        deviceName: deviceProfile.name || context.profileName || "Unknown",
                        configProfile: deviceProfile.configProfile || null,
                        connected,
                        readImmediately,
                    });
                },
                subscriptions: [
                    { type: "text", owner: "config", handler: page => text => page.handleSerialData(text) },
                ],
            },
            {
                key: "system-monitor",
                viewId: "view-system-monitor",
                create: () => appModules.createSystemMonitorPage({
                    rootSelector: "#view-system-monitor",
                    debugLog,
                }),
                fallback: () => createNoopPage(["handleShown", "handleHidden", "start", "stop", "clear"]),
                onShow: page => page.handleShown(),
                onHide: page => page.handleHidden(),
            },
        ];
    }

    function createNoopPage(methodNames, methods = {}) {
        const page = { ...methods };
        methodNames.forEach(name => {
            if (typeof page[name] !== "function") {
                page[name] = () => {};
            }
        });
        if (typeof page.dispose !== "function") {
            page.dispose = () => {};
        }
        return page;
    }

    window.TermPWA = window.TermPWA || {};
    window.TermPWA.buildPageDefinitions = buildPageDefinitions;
})();
