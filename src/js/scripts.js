(function initializeVolumeBooster() {
if (window.__svContentControllerInstalled) return;
window.__svContentControllerInstalled = true;

window.localSoundVolume = 100;
window.__svObservedMediaElements = window.__svObservedMediaElements || [];

const MAX_VOLUME_PERCENT = 1000;
const HOSTS_TO_IGNORE = [];

function _browser() {
    if (typeof chrome !== "undefined") return chrome;
    return browser;
}

function hostToIgnore(url) {
    if (!url || typeof url !== 'string') return false;
    for (let i = 0; i < HOSTS_TO_IGNORE.length; i++) {
        if (url.indexOf(HOSTS_TO_IGNORE[i]) > -1) return true;
    }
    return false;
}

function normalizeSoundVolume(value) {
    var n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(MAX_VOLUME_PERCENT, n)) : 100;
}

function getAddonMultiplier() {
    return normalizeSoundVolume(window.localSoundVolume) / 100;
}

function getOrigin(url) {
    try {
        var a = document.createElement('a');
        a.href = url;
        return a.origin || (a.protocol + '//' + a.host);
    } catch (e) { return ''; }
}

function mediaSource(el) {
    return el.srcObject || el.currentSrc || el.src;
}

function needsNativeVolume(el, src) {
    if (el.mediaKeys) return true;
    if (!src || typeof src !== 'string' || src.startsWith('blob:') || src.startsWith('data:')) return false;
    if (el.crossOrigin === 'anonymous' || el.crossOrigin === 'use-credentials') return false;
    var pageOrigin = getOrigin(location.href);
    var mediaOrigin = getOrigin(src);
    if (mediaOrigin && mediaOrigin !== pageOrigin) return true;

    // currentSrc keeps the original URL when a media request redirects to another site.
    var entries = window.performance.getEntriesByName(src, 'resource');
    for (var i = entries.length - 1; i >= 0; i--) {
        var entry = entries[i];
        if (entry.initiatorType !== 'audio' && entry.initiatorType !== 'video') continue;
        return entry.redirectEnd > entry.redirectStart && entry.nextHopProtocol === '';
    }
    return false;
}

function applyNativeVolume(target, multiplier, monitoring) {
    var previous = target.__svNativeVolume;
    multiplier = Math.min(1, multiplier);
    if (multiplier === 1 && !previous) return;
    if (monitoring && previous && previous.multiplier === multiplier) return;

    var base = previous && previous.applied === target.volume ? previous.base : target.volume;
    var volume = base * multiplier;
    var mutedByAddon = previous && previous.mutedByAddon && target.muted;
    try {
        if (multiplier === 0 && !target.muted) {
            target.muted = true;
            mutedByAddon = true;
        }
        if (target.volume !== volume) target.volume = volume;
        if (multiplier > 0 && mutedByAddon) {
            target.muted = false;
            mutedByAddon = false;
        }
        target.__svNativeVolume = multiplier === 1 ? null : {
            multiplier, base, applied: target.volume, mutedByAddon
        };
    } catch (e) {}
}

function isActiveMedia(target) {
    return !target.paused && !target.ended && target.readyState > 0;
}

function isMediaAttached(target) {
    if (!target || target.ownerDocument !== document) return false;
    if (typeof target.isConnected === "boolean") return target.isConnected;
    return !!(document.documentElement && document.documentElement.contains(target));
}

function getKnownMediaElements(doc) {
    var known = [];
    var domMedia = doc.querySelectorAll('video, audio');
    for (var i = 0; i < domMedia.length; i++) {
        if (known.indexOf(domMedia[i]) === -1) known.push(domMedia[i]);
    }
    for (var j = 0; j < window.__svObservedMediaElements.length; j++) {
        var el = window.__svObservedMediaElements[j];
        if (el && known.indexOf(el) === -1) known.push(el);
    }
    return known;
}

function pruneObservedMediaElements() {
    window.__svObservedMediaElements = window.__svObservedMediaElements.filter(function(el) {
        return isMediaAttached(el);
    });
}

function setGraphGain(target, value) {
    if (!target || !target.creategain || !target.creategain.gain) return;
    var gain = Number(value);
    if (!Number.isFinite(gain)) gain = 1;
    gain = Math.max(0, Math.min(MAX_VOLUME_PERCENT / 100, gain));
    var param = target.creategain.gain;
    if (param.value !== Math.fround(gain)) param.value = gain;
}

function adoptLegacyFallbackGraph(target) {
    if (target.audiocontext && target.creategain && target.source) return;
    if (!target.__svCtx || !target.__svGain || !target.__svSource) return;
    target.audiocontext = target.__svCtx;
    target.creategain = target.__svGain;
    target.source = target.__svSource;
    target.__svGraphConnected = true;
}

function reconnectMediaGraph(target) {
    if (!target.creategain || !target.audiocontext) return false;
    if (target.__svGraphConnected === false) {
        try {
            target.creategain.connect(target.audiocontext.destination);
            target.__svGraphConnected = true;
        } catch (e) {
            return false;
        }
    } else if (target.__svGraphConnected === undefined) {
        // Graphs made by an earlier version were connected when they were created.
        target.__svGraphConnected = true;
    }
    target.__svDetached = false;
    return true;
}

function disconnectMediaGraph(target) {
    if (!target) return;
    adoptLegacyFallbackGraph(target);
    target.__svDetached = true;
    if (!target.creategain) return;
    setGraphGain(target, 0);
    if (target.__svGraphConnected !== false) {
        try {
            target.creategain.disconnect();
        } catch (e) {}
    }
    target.__svGraphConnected = false;
}

function resumeAudioContext(target) {
    if (!target.audiocontext || target.audiocontext.state !== "suspended") return;
    try {
        var resumeResult = target.audiocontext.resume();
        if (resumeResult && typeof resumeResult.catch === "function") {
            resumeResult.catch(function() {});
        }
    } catch (e) {}
}

function ensureAudioContext(target, src) {
    if (target.audiocontext && target.creategain && target.source) {
        if (target.audiocontext.state === 'closed') {
            target.audiocontext = null;
            target.creategain = null;
            target.source = null;
            target.__svGraphConnected = false;
        } else {
            if (!reconnectMediaGraph(target)) return false;
            resumeAudioContext(target);
            return true;
        }
    }

    if (target.__svGraphFailedForKey === src) return false;

    // Never leave a half-created graph published on the media element.
    if (target.audiocontext || target.creategain || target.source) {
        try {
            if (target.creategain) target.creategain.disconnect();
        } catch (e) {}
        try {
            if (target.audiocontext && target.audiocontext.state !== "closed") {
                var closeResult = target.audiocontext.close();
                if (closeResult && typeof closeResult.catch === "function") {
                    closeResult.catch(function() {});
                }
            }
        } catch (e) {}
        target.audiocontext = null;
        target.creategain = null;
        target.source = null;
        target.__svGraphConnected = false;
    }

    var audioContext = null;
    var gainNode = null;
    var sourceNode = null;
    try {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
        gainNode = audioContext.createGain();
        gainNode.gain.value = 0;
        sourceNode = audioContext.createMediaElementSource(target);
        sourceNode.connect(gainNode);
        gainNode.connect(audioContext.destination);
        target.audiocontext = audioContext;
        target.creategain = gainNode;
        target.source = sourceNode;
        target.__svGraphConnected = true;
        target.__svDetached = false;
        target.__svGraphFailedForKey = null;
        resumeAudioContext(target);
        return true;
    } catch (e) {
        try {
            if (gainNode) gainNode.disconnect();
        } catch (disconnectError) {}
        try {
            if (audioContext && audioContext.state !== "closed") {
                var failedCloseResult = audioContext.close();
                if (failedCloseResult && typeof failedCloseResult.catch === "function") {
                    failedCloseResult.catch(function() {});
                }
            }
        } catch (closeError) {}
        target.__svGraphFailedForKey = src;
        return false;
    }
}

function applyMediaVolume(target, multiplier, monitoring) {
    if (!isMediaAttached(target)) {
        disconnectMediaGraph(target);
        return;
    }

    var src = mediaSource(target);
    if (!src || hostToIgnore(src) || !isActiveMedia(target)) {
        setGraphGain(target, 0);
        return;
    }

    var newSource = target.__svMediaKey !== src;
    if (newSource) {
        target.__svMediaKey = src;
        target.__svGraphFailedForKey = null;
    }
    adoptLegacyFallbackGraph(target);
    var useGraph = target.audiocontext || multiplier !== 1;
    if (useGraph && !needsNativeVolume(target, src) && ensureAudioContext(target, src)) {
        setGraphGain(target, multiplier);
        if (target.__svNativeVolume) applyNativeVolume(target, 1);
    } else {
        if (target.__svGraphConnected === false && reconnectMediaGraph(target)) {
            resumeAudioContext(target);
        }
        setGraphGain(target, 1);
        applyNativeVolume(target, multiplier, monitoring && !newSource);
    }
}

function changeSoundVolume(doc, monitoring) {
    var media = getKnownMediaElements(doc);
    var multiplier = getAddonMultiplier();
    for (var i = 0; i < media.length; i++) {
        applyMediaVolume(media[i], multiplier, monitoring);
    }
    pruneObservedMediaElements();
}

var scheduleApplyTimer = null;
var receivedVolumeCommand = false;

function scheduleApply() {
    if (scheduleApplyTimer) clearTimeout(scheduleApplyTimer);
    scheduleApplyTimer = setTimeout(function() {
        scheduleApplyTimer = null;
        changeSoundVolume(window.document);
    }, 150);
}

function applyVolume(vol) {
    receivedVolumeCommand = true;
    window.localSoundVolume = normalizeSoundVolume(vol);
    if (scheduleApplyTimer) clearTimeout(scheduleApplyTimer);
    scheduleApplyTimer = null;
    changeSoundVolume(window.document);
}

function checkBoostAvailability() {
    var media = document.querySelectorAll('video, audio');
    var blocked = false;
    for (var i = 0; i < media.length; i++) {
        var el = media[i];
        var src = mediaSource(el);
        if (!src || hostToIgnore(src) || !isActiveMedia(el)) continue;
        if (!needsNativeVolume(el, src) && el.__svGraphFailedForKey !== src) return { blocked: false };
        blocked = true;
    }
    return { blocked };
}

_browser().runtime.onMessage.addListener(function(request, sender, sendResponse) {
    if (request.action === 'changeSoundVolume') {
        if (request.data && request.data.soundVolume !== undefined) {
            applyVolume(request.data.soundVolume);
        }
        sendResponse({soundVolume: window.localSoundVolume});
    } else if (request.action === 'getSoundVolume') {
        sendResponse({soundVolume: window.localSoundVolume});
    } else if (request.action === 'checkBoostAvailability') {
        sendResponse(checkBoostAvailability());
    }
});

document.addEventListener('sv-volume-set', function(e) {
    if (e.detail && e.detail.volume !== undefined) {
        applyVolume(e.detail.volume);
    }
});

function silenceInactiveMedia() {
    if (!isActiveMedia(this)) setGraphGain(this, 0);
}

function observeMediaElement(el) {
    if (window.__svObservedMediaElements.indexOf(el) === -1) {
        window.__svObservedMediaElements.push(el);
    }
    if (el.__svObserved) {
        if (!el.__svDetached) return false;
        el.__svDetached = false;
        return true;
    }
    el.__svObserved = true;
    el.__svDetached = false;
    el.addEventListener('play', scheduleApply);
    el.addEventListener('playing', function() {
        applyMediaVolume(this, getAddonMultiplier(), true);
    });
    el.addEventListener('pause', silenceInactiveMedia);
    el.addEventListener('ended', silenceInactiveMedia);
    el.addEventListener('emptied', silenceInactiveMedia);
    return true;
}

function observeMedia(doc) {
    var media = doc.querySelectorAll('video, audio');
    var changed = false;
    for (var i = 0; i < media.length; i++) {
        if (observeMediaElement(media[i])) changed = true;
    }
    return changed;
}

function resumeBoostFromUserGesture() {
    var media = getKnownMediaElements(document);
    var needsGraph = false;
    var multiplier = getAddonMultiplier();

    for (var i = 0; i < media.length; i++) {
        var el = media[i];
        if (!isMediaAttached(el) || !isActiveMedia(el)) continue;
        if (el.audiocontext && el.audiocontext.state === "suspended") {
            resumeAudioContext(el);
        } else if (
            multiplier !== 1 &&
            !el.audiocontext &&
            !needsNativeVolume(el, mediaSource(el))
        ) {
            needsGraph = true;
        }
    }

    if (needsGraph) changeSoundVolume(document);
}

function forEachMediaInNode(node, callback) {
    if (!node || node.nodeType !== 1) return;
    if (node.matches && node.matches("video, audio")) callback(node);
    if (!node.querySelectorAll) return;
    var descendants = node.querySelectorAll("video, audio");
    for (var i = 0; i < descendants.length; i++) callback(descendants[i]);
}

function disconnectRemovedMedia(records) {
    for (var i = 0; i < records.length; i++) {
        var removedNodes = records[i].removedNodes || [];
        for (var j = 0; j < removedNodes.length; j++) {
            forEachMediaInNode(removedNodes[j], function(el) {
                // A node moved elsewhere in the same document is still safe to use.
                if (!isMediaAttached(el)) disconnectMediaGraph(el);
            });
        }
    }
}

function observeAddedMedia(records) {
    var changed = false;
    for (var i = 0; i < records.length; i++) {
        var addedNodes = records[i].addedNodes || [];
        for (var j = 0; j < addedNodes.length; j++) {
            forEachMediaInNode(addedNodes[j], function(el) {
                if (observeMediaElement(el)) changed = true;
            });
        }
    }
    return changed;
}

function loadSavedVolumeAndApply() {
    try {
        _browser().runtime.sendMessage({ action: "getVolumeForTab" }, function(resp) {
            if (_browser().runtime.lastError) {
                scheduleApply();
                return;
            }
            if (!receivedVolumeCommand && resp && resp.soundVolume !== undefined) {
                window.localSoundVolume = normalizeSoundVolume(resp.soundVolume);
            }
            scheduleApply();
        });
    } catch (e) {
        scheduleApply();
    }
}

function startMediaSafetyMonitor() {
    if (window.__svMediaSafetyTimer) return;
    window.__svMediaSafetyTimer = setInterval(function() {
        changeSoundVolume(document, true);
    }, 1000);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
        observeMedia(document);
        loadSavedVolumeAndApply();
        startMediaSafetyMonitor();
    });
} else {
    observeMedia(document);
    loadSavedVolumeAndApply();
    startMediaSafetyMonitor();
}

document.addEventListener("pointerdown", resumeBoostFromUserGesture, true);
document.addEventListener("touchstart", resumeBoostFromUserGesture, {
    capture: true,
    passive: true
});

var observer = new MutationObserver(function(records) {
    disconnectRemovedMedia(records || []);
    if (observeAddedMedia(records || [])) scheduleApply();
    pruneObservedMediaElements();
});
observer.observe(document.documentElement, {childList: true, subtree: true});
})();
