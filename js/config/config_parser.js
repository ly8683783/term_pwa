(function () {
function normalizeValue(item, value) {
    if (item.control === "bool") {
        return value === true || value === "1" || value === "true" ? "true" : "false";
    }
    if (item.control === "hex") {
        return value.toUpperCase();
    }
    return value;
}

function normalizeForCommand(item, value) {
    if (item.control === "bool") {
        return value === true || value === "true" || value === "1" ? "true" : "false";
    }
    return value;
}

function validateImportShape(data) {
    if (!data || typeof data !== "object" || !data.format || !Array.isArray(data.items)) {
        throw new Error("Invalid config JSON");
    }
}

function buildImportSummary(data, { values, itemByVar, loaded, isReadonlyItem }) {
    const summary = {
        changed: 0,
        unchanged: 0,
        skippedReadonly: 0,
        skippedMissing: 0,
        skippedUnsupported: 0,
        skippedNameMismatch: 0,
        changes: [],
    };

    for (const imported of data.items) {
        const item = itemByVar.get(Number(imported.varNo));
        if (!item) {
            summary.skippedUnsupported++;
            continue;
        }
        if (imported.name && imported.name !== item.name) {
            summary.skippedNameMismatch++;
            continue;
        }
        if (isReadonlyItem(item)) {
            summary.skippedReadonly++;
            continue;
        }
        if (!loaded.has(item.varNo)) {
            summary.skippedMissing++;
            continue;
        }

        const currentValue = values.get(item.varNo) ?? "";
        const importedValue = normalizeValue(item, String(imported.value ?? ""));
        if (String(importedValue ?? "") === String(currentValue ?? "")) {
            summary.unchanged++;
            continue;
        }

        summary.changed++;
        summary.changes.push({
            item,
            value: importedValue,
            previousValue: currentValue,
        });
    }

    return summary;
}

function validateConfigValue(item, value) {
    const rules = item.readValidation || {};
    const type = rules.type || (item.control === "number" ? "integer" : item.control);
    // Validate before normalization: normalizeValue would turn any bad boolean
    // into false, hiding a damaged response. Allow Tab in free text.
    if (/[\x00-\x08\x0A-\x1F\x7F-\x9F]/.test(value)) {
        return { error: "Response contains a control character." };
    }
    if (type === "bool") {
        if (!/^(?:true|false|0|1)$/i.test(value)) {
            return { error: "Expected true, false, 1, or 0." };
        }
        return { value: normalizeValue(item, value.toLowerCase()) };
    }
    if (type === "integer") {
        if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
            return { error: "Expected a complete decimal integer." };
        }
        const number = Number(value);
        const min = rules.min ?? item.min;
        const max = rules.max ?? item.max;
        if ((min !== undefined && number < min) || (max !== undefined && number > max)) {
            return { error: "Value is outside the supported range." };
        }
        if (rules.ranges && !rules.ranges.some(([rangeMin, rangeMax]) => number >= rangeMin && number <= rangeMax)) {
            return { error: "Value is not in a supported range." };
        }
    } else if (type === "select") {
        const allowed = (item.options || []).map(option => String(Array.isArray(option) ? option[0] : option));
        if (!allowed.includes(value)) {
            return { error: "Value is not a supported option." };
        }
    } else if (type === "hex") {
        if (!/^[0-9a-f]+$/i.test(value) || (rules.length !== undefined && value.length !== rules.length)) {
            return { error: "Invalid hexadecimal value or length." };
        }
    } else if (type === "ipv4") {
        const parts = value.split(".");
        if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) {
            return { error: "Expected an IPv4 address with four octets from 0 to 255." };
        }
    }
    return { value: normalizeValue(item, value) };
}

function parseConfigList(readBuffer, itemByVar) {
    const accepted = new Map();
    const rejected = new Map();
    const lines = readBuffer.split(/\r\n|\r|\n/);
    const reject = (varNo, reason) => {
        accepted.delete(varNo);
        if (!rejected.has(varNo)) rejected.set(varNo, { varNo, reason });
    };

    lines.forEach((line, index) => {
        const candidate = /^var(\d+)/.exec(line);
        if (!candidate) return;
        const varNo = Number(candidate[1]);
        const item = itemByVar.get(varNo);
        if (!item || rejected.has(varNo)) return;
        // The final split segment has no line ending. Do not trust a truncated
        // value even when it happens to look valid (for example, 115 instead of 115200).
        if (index === lines.length - 1) {
            reject(varNo, "Incomplete response line. Read from the device again.");
            return;
        }
        const match = /^var\d+[ \t]+([^ \t=]+)[ \t]*=[ \t]*(.*)$/.exec(line);
        if (!match) {
            reject(varNo, "Malformed parameter response.");
            return;
        }
        const names = [item.name, ...(item.readAliases || [])];
        if (!names.some(name => name.toLowerCase() === match[1].toLowerCase())) {
            reject(varNo, "Parameter name does not match its variable number.");
            return;
        }
        const result = validateConfigValue(item, match[2].replace(/^[ \t]+|[ \t]+$/g, ""));
        if (result.error) {
            reject(varNo, result.error);
        } else if (accepted.has(varNo) && accepted.get(varNo).value !== result.value) {
            reject(varNo, "Conflicting values received for this parameter.");
        } else {
            accepted.set(varNo, { item, value: result.value });
        }
    });

    const updates = Array.from(accepted.values());
    return { count: updates.length, updates, errors: Array.from(rejected.values()) };
}

window.TermPWA = window.TermPWA || {};
window.TermPWA.normalizeValue = normalizeValue;
window.TermPWA.normalizeForCommand = normalizeForCommand;
window.TermPWA.validateImportShape = validateImportShape;
window.TermPWA.buildImportSummary = buildImportSummary;
window.TermPWA.validateConfigValue = validateConfigValue;
window.TermPWA.parseConfigList = parseConfigList;
})();
