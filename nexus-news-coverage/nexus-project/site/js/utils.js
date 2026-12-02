/*
 * NEXUS shared helpers: HTML escaping, safe URLs, "time ago", fetch with timeout
 * Pure helper functions with no dependency on the page. Moved word for word from script.js.
 * Registered as window.Nexus.utils. Must load before storage.js, news-sources.js and script.js.
 */
(function () {

// FETCH WITH TIMEOUT
async function fetchWithTimeout(url, timeout = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response;
    } finally {
        clearTimeout(timer);
    }
}

// SAFE URL
function getSafeURL(url) {
    try {
        const parsed = new URL(url);

        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            return escapeHTML(parsed.href);
        }
    } catch {}

    return "";
}

// TIME
function getTimeAgo(timestamp) {
    if (!timestamp) return "Recently";

    const seconds = Math.floor(Date.now() / 1000) - timestamp;

    if (seconds < 60) return "Just now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;

    return `${Math.floor(seconds / 86400)}d ago`;
}

// HTML SAFETY
function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

window.Nexus = window.Nexus || {};
window.Nexus.utils = { escapeHTML, getSafeURL, getTimeAgo, fetchWithTimeout };

})();
