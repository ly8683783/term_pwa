(function () {
    function formatFilenameTimestamp(date = new Date()) {
        const pad2 = value => String(value).padStart(2, "0");
        return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-` +
            `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
    }

    window.TermPWA = window.TermPWA || {};
    window.TermPWA.formatFilenameTimestamp = formatFilenameTimestamp;
})();
