(function () {
    const ARROW_KEY_SEQUENCES = Object.freeze({
        ArrowUp: "\u001b[A",
        ArrowDown: "\u001b[B",
        ArrowRight: "\u001b[C",
        ArrowLeft: "\u001b[D",
    });

    function encodeUartKey(event, {
        enterSequence = "\r",
        allowBackspace = false,
        allowTab = false,
    } = {}) {
        if (!event || event.ctrlKey || event.altKey || event.metaKey) {
            return null;
        }
        if (ARROW_KEY_SEQUENCES[event.key]) {
            return ARROW_KEY_SEQUENCES[event.key];
        }
        if (event.key === "Enter") {
            return enterSequence;
        }
        if (event.key === "Backspace") {
            return allowBackspace ? "\b" : null;
        }
        if (event.key === "Delete") {
            return "\u007f";
        }
        if (event.key === "Tab") {
            return allowTab ? "\t" : null;
        }
        return event.key && event.key.length === 1 ? event.key : null;
    }

    function isEditableTarget(target) {
        if (!target) return false;
        return target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            Boolean(target.isContentEditable);
    }

    window.TermPWA = window.TermPWA || {};
    window.TermPWA.encodeUartKey = encodeUartKey;
    window.TermPWA.isEditableTarget = isEditableTarget;
})();
