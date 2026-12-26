const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const repositoryRoot = path.join(__dirname, "..");
const contentScriptSource = fs.readFileSync(
    path.join(repositoryRoot, "src", "js", "scripts.js"),
    "utf8"
);
const backgroundScriptSource = fs.readFileSync(
    path.join(repositoryRoot, "src", "js", "background.js"),
    "utf8"
);
const popupScriptSource = fs.readFileSync(
    path.join(repositoryRoot, "src", "popup", "js", "popup.js"),
    "utf8"
);
const popupCssSource = fs.readFileSync(
    path.join(repositoryRoot, "src", "popup", "popup.css"),
    "utf8"
);
const manifest = JSON.parse(
    fs.readFileSync(path.join(repositoryRoot, "src", "manifest.json"), "utf8")
);

function createTimerHarness() {
    let nextId = 1;
    const timeouts = new Map();
    const intervals = new Map();

    return {
        setTimeout(callback) {
            const id = nextId++;
            timeouts.set(id, callback);
            return id;
        },
        clearTimeout(id) {
            timeouts.delete(id);
        },
        setInterval(callback) {
            const id = nextId++;
            intervals.set(id, callback);
            return id;
        },
        runTimeouts() {
            let passes = 0;
            while (timeouts.size && passes++ < 20) {
                const callbacks = Array.from(timeouts.values());
                timeouts.clear();
                callbacks.forEach((callback) => callback());
            }
            assert.ok(passes < 20, "fake timer queue should settle");
        },
        intervalCallbacks() {
            return Array.from(intervals.values());
        },
        intervalCount() {
            return intervals.size;
        }
    };
}

function createContentHarness() {
    const timers = createTimerHarness();
    const mediaElements = [];
    const documentListeners = new Map();
    const runtimeListeners = [];
    const observers = [];
    const contexts = [];

    class FakeGainNode {
        constructor() {
            this.gain = { value: 1 };
            this.connectCount = 0;
            this.disconnectCount = 0;
            this.connected = false;
        }

        connect() {
            this.connectCount++;
            this.connected = true;
        }

        disconnect() {
            this.disconnectCount++;
            this.connected = false;
        }
    }

    class FakeSourceNode {
        constructor() {
            this.connectCount = 0;
        }

        connect() {
            this.connectCount++;
        }
    }

    class FakeAudioContext {
        constructor() {
            this.state = "running";
            this.destination = {};
            this.resumeCount = 0;
            this.closeCount = 0;
            contexts.push(this);
        }

        createGain() {
            return new FakeGainNode();
        }

        createMediaElementSource(media) {
            if (media.failSourceCreation) {
                throw new Error("forced source creation failure");
            }
            if (media.sourceCreateCount) {
                throw new Error("media element already has a source");
            }
            media.sourceCreateCount++;
            return new FakeSourceNode();
        }

        resume() {
            this.resumeCount++;
            this.state = "running";
            return Promise.resolve();
        }

        close() {
            this.closeCount++;
            this.state = "closed";
            return Promise.resolve();
        }
    }

    const document = {
        readyState: "complete",
        hidden: false,
        documentElement: {
            contains(element) {
                return element.isConnected;
            }
        },
        querySelectorAll(selector) {
            assert.equal(selector, "video, audio");
            return mediaElements.filter((element) => element.isConnected);
        },
        addEventListener(type, listener) {
            if (!documentListeners.has(type)) documentListeners.set(type, []);
            documentListeners.get(type).push(listener);
        },
        hasFocus() {
            return true;
        },
        createElement(tag) {
            assert.equal(tag, "a");
            return new URL("https://www.youtube.com/");
        }
    };

    class FakeMediaElement {
        constructor(options = {}) {
            this.nodeType = 1;
            this.ownerDocument = document;
            this.isConnected = options.isConnected !== false;
            this.paused = !!options.paused;
            this.ended = false;
            this.readyState = options.readyState ?? 4;
            this.src = options.src || `blob:fixture-${mediaElements.length + 1}`;
            this.currentSrc = this.src;
            this.crossOrigin = Object.hasOwn(options, "crossOrigin") ? options.crossOrigin : "anonymous";
            this.volume = options.volume ?? 1;
            this.muted = !!options.muted;
            this.currentTime = 1;
            this.duration = 60;
            this.sourceCreateCount = 0;
            this.failSourceCreation = !!options.failSourceCreation;
            this.listeners = new Map();
            mediaElements.push(this);
        }

        addEventListener(type, listener) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(listener);
        }

        emit(type) {
            (this.listeners.get(type) || []).forEach((listener) => listener.call(this));
        }

        matches(selector) {
            return selector === "video, audio";
        }

        querySelectorAll() {
            return [];
        }

        setAttribute(name, value) {
            if (name === "crossorigin") this.crossOrigin = value;
        }

        play() {
            this.paused = false;
            return Promise.resolve();
        }
    }

    class FakeMutationObserver {
        constructor(callback) {
            this.callback = callback;
            observers.push(this);
        }

        observe() {}
    }

    const chrome = {
        runtime: {
            lastError: null,
            onMessage: {
                addListener(listener) {
                    runtimeListeners.push(listener);
                }
            },
            sendMessage(request, callback) {
                assert.equal(request.action, "getVolumeForTab");
                callback({ soundVolume: 100 });
            }
        }
    };

    const window = {
        AudioContext: FakeAudioContext,
        performance: { getEntriesByName: () => [] },
        document
    };
    window.window = window;

    const context = vm.createContext({
        Array,
        console: { log() {}, warn() {} },
        chrome,
        document,
        location: { href: "https://www.youtube.com/watch?v=fixture" },
        MutationObserver: FakeMutationObserver,
        Number,
        setInterval: timers.setInterval,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        window
    });

    function install() {
        vm.runInContext(contentScriptSource, context, { filename: "scripts.js" });
    }

    function dispatchVolume(volume) {
        const listeners = documentListeners.get("sv-volume-set") || [];
        assert.equal(listeners.length, 1);
        listeners[0]({ detail: { volume } });
    }

    return {
        context,
        contexts,
        createMedia(options) {
            return new FakeMediaElement(options);
        },
        dispatchVolume,
        boostBlocked() {
            let blocked;
            runtimeListeners[0]({ action: "checkBoostAvailability" }, {}, (result) => {
                blocked = result.blocked;
            });
            return blocked;
        },
        documentListenerCount(type) {
            return (documentListeners.get(type) || []).length;
        },
        install,
        mutationCallback() {
            assert.equal(observers.length, 1);
            return observers[0].callback;
        },
        observerCount() {
            return observers.length;
        },
        runtimeListenerCount() {
            return runtimeListeners.length;
        },
        timers
    };
}

test("the slider scales gain from 0 to 10 without changing the player volume", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ volume: 0.4 });
    harness.install();
    harness.timers.runTimeouts();
    assert.equal(harness.contexts.length, 0, "default playback should stay native");

    const monitor = harness.timers.intervalCallbacks()[0];
    const steps = Array.from({ length: 1001 }, (_, i) => i);
    for (const percent of [50, 1000, 0, 1000, ...steps, 1500, 100]) {
        harness.dispatchVolume(percent);
        monitor();
        harness.timers.runTimeouts();
        assert.equal(player.volume, 0.4);
        assert.equal(player.muted, false);
        assert.equal(player.creategain.gain.value, Math.min(percent / 100, 10), `${percent}%`);
    }
    assert.equal(player.sourceCreateCount, 1);
    assert.equal(player.source.connectCount, 1);
    assert.equal(player.creategain.connectCount, 1);
    assert.equal(harness.contexts.length, 1);
});

test("boosting respects the player's latest volume and mute settings", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ volume: 0.8, crossOrigin: null });
    harness.install();
    harness.timers.runTimeouts();

    const monitor = harness.timers.intervalCallbacks()[0];
    for (const [volume, muted] of [[0.2, true], [0.65, false], [0, false], [1, true]]) {
        player.volume = volume;
        player.muted = muted;
        player.emit("volumechange");
        harness.dispatchVolume(1000);
        harness.timers.runTimeouts();
        monitor();
        assert.equal(player.volume, volume);
        assert.equal(player.muted, muted);
        assert.equal(player.crossOrigin, null);
        assert.equal(player.creategain.gain.value, 10);
    }
});

test("a late startup response can't reset the gain", () => {
    const harness = createContentHarness();
    const player = harness.createMedia();
    let finishRead;
    harness.context.chrome.runtime.sendMessage = (_, callback) => { finishRead = callback; };
    harness.install();
    harness.dispatchVolume(1000);
    finishRead({ soundVolume: 100 });
    harness.timers.runTimeouts();
    assert.equal(player.creategain.gain.value, 10);
});

test("boost stays available while any playing video supports it", () => {
    const harness = createContentHarness();
    const player = harness.createMedia();
    const preview = harness.createMedia({
        src: "https://cdn.example.com/preview.mp4", crossOrigin: null, paused: true
    });
    harness.install();
    harness.dispatchVolume(1000);
    assert.equal(harness.boostBlocked(), false);
    preview.paused = false;
    assert.equal(harness.boostBlocked(), false);
    player.paused = true;
    assert.equal(harness.boostBlocked(), true);

    player.paused = false;
    player.src = player.currentSrc = preview.src;
    player.crossOrigin = null;
    harness.dispatchVolume(1000);
    assert.equal(player.creategain.gain.value, 1);
    harness.timers.intervalCallbacks()[0]();
    assert.equal(player.creategain.gain.value, 1);
    assert.equal(preview.sourceCreateCount, 0);
});

test("switching to Web Audio restores the player volume and leaves it muted", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({
        src: "https://cdn.example.com/video.mp4", crossOrigin: null, volume: 0.8
    });
    harness.install();
    harness.dispatchVolume(50);
    assert.equal(player.volume, 0.4);
    player.muted = true;
    player.emit("volumechange");
    harness.timers.runTimeouts();
    harness.dispatchVolume(50);
    assert.equal(player.volume, 0.4);

    player.src = player.currentSrc = "blob:next";
    player.crossOrigin = "anonymous";
    harness.dispatchVolume(1000);
    assert.equal(player.volume, 0.8);
    assert.equal(player.muted, true);
    assert.equal(player.creategain.gain.value, 10);
});

test("the fallback keeps a volume change made by the player", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ volume: 0.8, failSourceCreation: true });
    harness.install();
    harness.dispatchVolume(50);
    assert.equal(player.volume, 0.4);
    player.volume = 0.25;
    player.emit("volumechange");
    harness.dispatchVolume(1000);
    harness.timers.runTimeouts();
    assert.equal(player.volume, 0.25);
    assert.equal(harness.boostBlocked(), true);
    assert.equal(harness.contexts.length, 1);
});

test("unmuting leaves an already muted player alone", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ volume: 0.6, failSourceCreation: true });
    const mutedPlayer = harness.createMedia({ volume: 0.8, muted: true, failSourceCreation: true });
    harness.install();
    harness.dispatchVolume(0);
    player.volume = 0.7;
    player.emit("volumechange");
    harness.timers.intervalCallbacks()[0]();
    assert.equal(player.muted, true);

    harness.dispatchVolume(100);
    assert.equal(player.muted, false);
    assert.equal(player.volume, 0.7);
    assert.equal(mutedPlayer.muted, true);
    assert.equal(mutedPlayer.volume, 0.8);
});

test("the fallback unmutes when a paused player finishes loading", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ volume: 0.6, failSourceCreation: true });
    harness.install();
    harness.dispatchVolume(0);
    player.paused = true;
    harness.dispatchVolume(100);
    player.paused = false;
    player.readyState = 0;
    player.emit("play");
    harness.timers.runTimeouts();
    player.readyState = 4;
    harness.timers.intervalCallbacks()[0]();
    assert.equal(player.volume, 0.6);
    assert.equal(player.muted, false);
});

test("switching from a URL to a live stream doesn't leave the player silent", () => {
    const harness = createContentHarness();
    const player = harness.createMedia();
    harness.install();
    harness.dispatchVolume(150);
    player.src = player.currentSrc = "";
    player.srcObject = {};
    player.emit("playing");
    assert.equal(player.creategain.gain.value, 1.5);
    harness.dispatchVolume(0);
    assert.equal(player.creategain.gain.value, 0);
    harness.dispatchVolume(100);
    harness.timers.intervalCallbacks()[0]();
    assert.equal(player.creategain.gain.value, 1);
    assert.equal(player.sourceCreateCount, 1);
});

test("a new live stream can recover from a failed audio connection", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ volume: 0.7, failSourceCreation: true });
    player.src = player.currentSrc = "";
    player.srcObject = {};
    harness.install();
    harness.dispatchVolume(0);
    assert.equal(player.muted, true);
    assert.equal(harness.boostBlocked(), true);
    player.failSourceCreation = false;
    player.srcObject = {};
    harness.dispatchVolume(101);
    assert.equal(harness.boostBlocked(), false);
    assert.equal(player.creategain.gain.value, 1.01);
    assert.equal(player.muted, false);
    assert.equal(player.volume, 0.7);
});

test("a redirect with hidden timing details keeps native audio unless the player uses CORS", () => {
    const harness = createContentHarness();
    const src = "https://www.youtube.com/stream";
    const player = harness.createMedia({ src, crossOrigin: null, volume: 0.8 });
    const entry = { initiatorType: "audio", redirectStart: 1, redirectEnd: 12, nextHopProtocol: "" };
    harness.context.window.performance.getEntriesByName = url => url === src ? [entry] : [];
    harness.install();
    harness.dispatchVolume(200);
    assert.equal(harness.boostBlocked(), true);
    assert.equal(player.volume, 0.8);
    assert.equal(player.sourceCreateCount, 0);
    harness.dispatchVolume(50);
    assert.equal(player.volume, 0.4);

    player.crossOrigin = "anonymous";
    harness.dispatchVolume(200);
    assert.equal(player.volume, 0.8);
    assert.equal(player.creategain.gain.value, 2);
    assert.equal(harness.boostBlocked(), false);

    player.crossOrigin = null;
    entry.nextHopProtocol = "h2";
    assert.equal(harness.boostBlocked(), false);
});

test("players with media keys stay on native volume without reloading", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ volume: 0.8, crossOrigin: null });
    player.mediaKeys = {};
    player.load = player.play = () => assert.fail("the player controls playback");
    harness.install();
    harness.timers.runTimeouts();
    assert.equal(harness.boostBlocked(), true);
    harness.dispatchVolume(50);
    assert.equal(player.volume, 0.4);
    harness.dispatchVolume(1000);
    assert.equal(player.volume, 0.8);
    assert.equal(player.src, player.currentSrc);
    assert.equal(player.crossOrigin, null);
    assert.equal(harness.contexts.length, 0);
});

test("a reattached player reconnects even when the new source limits boost", () => {
    const harness = createContentHarness();
    const player = harness.createMedia();
    harness.install();
    harness.dispatchVolume(200);
    player.isConnected = false;
    harness.mutationCallback()([{ removedNodes: [player] }]);
    player.isConnected = true;
    player.mediaKeys = {};
    harness.mutationCallback()([{ addedNodes: [player] }]);
    harness.timers.runTimeouts();
    assert.equal(player.creategain.connected, true);
    assert.equal(player.creategain.gain.value, 1);
    assert.equal(player.sourceCreateCount, 1);
});

test("switching tracks reuses the gain node", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ crossOrigin: null });
    harness.install();
    harness.dispatchVolume(1000);
    const gain = player.creategain;
    for (const volume of [0.94, 1, 0.2, 0.94]) {
        player.readyState = 0;
        player.emit("emptied");
        assert.equal(gain.gain.value, 0);
        player.src = player.currentSrc = "blob:track-" + volume;
        player.volume = volume;
        player.emit("volumechange");
        player.readyState = 4;
        player.emit("playing");
        assert.equal(player.creategain, gain);
        assert.equal(gain.gain.value, 10);
        assert.equal(player.volume, volume);
    }
    assert.equal(gain.connectCount, 1);
    assert.equal(player.sourceCreateCount, 1);
});

test("detached boosted media stays silent after the safety monitor runs", () => {
    const harness = createContentHarness();
    const oldPlayer = harness.createMedia({ volume: 0.2 });

    harness.install();
    harness.timers.runTimeouts();
    harness.dispatchVolume(600);

    assert.equal(oldPlayer.creategain.gain.value, 6);
    assert.equal(oldPlayer.volume, 0.2, "page volume must not be multiplied into graph gain");
    assert.equal(oldPlayer.sourceCreateCount, 1);
    assert.equal(oldPlayer.creategain.connectCount, 1);

    oldPlayer.isConnected = false;
    harness.mutationCallback()([{ removedNodes: [oldPlayer] }]);

    assert.equal(oldPlayer.creategain.gain.value, 0);
    assert.equal(oldPlayer.creategain.connected, false);
    assert.equal(oldPlayer.__svGraphConnected, false);

    const safetyMonitor = harness.timers.intervalCallbacks()[0];
    assert.equal(typeof safetyMonitor, "function");
    safetyMonitor();

    assert.equal(oldPlayer.creategain.gain.value, 0);
    assert.equal(oldPlayer.creategain.connected, false);
    assert.equal(oldPlayer.creategain.connectCount, 1);
});

test("a detached media element reuses its graph when reattached", () => {
    const harness = createContentHarness();
    const oldPlayer = harness.createMedia({ volume: 0.5 });

    harness.install();
    harness.timers.runTimeouts();
    harness.dispatchVolume(1000);

    oldPlayer.isConnected = false;
    harness.mutationCallback()([{ removedNodes: [oldPlayer] }]);

    const replacement = harness.createMedia({ volume: 0.5 });
    harness.mutationCallback()([{ removedNodes: [], addedNodes: [replacement] }]);
    harness.timers.runTimeouts();

    assert.equal(replacement.creategain.gain.value, 10);
    assert.equal(oldPlayer.creategain.gain.value, 0);
    assert.equal(harness.contexts.length, 2);

    oldPlayer.isConnected = true;
    harness.mutationCallback()([{ removedNodes: [], addedNodes: [oldPlayer] }]);
    harness.timers.runTimeouts();

    assert.equal(oldPlayer.creategain.gain.value, 10);
    assert.equal(oldPlayer.creategain.connected, true);
    assert.equal(oldPlayer.creategain.connectCount, 2);
    assert.equal(oldPlayer.sourceCreateCount, 1);
    assert.equal(harness.contexts.length, 2, "reattachment must not allocate another context");
});

test("content controller installation and volume bounds are idempotent", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ volume: 0.1 });

    harness.install();
    harness.timers.runTimeouts();
    harness.install();
    harness.dispatchVolume(5000);

    assert.equal(player.creategain.gain.value, 10);
    assert.equal(harness.runtimeListenerCount(), 1);
    assert.equal(harness.documentListenerCount("sv-volume-set"), 1);
    assert.equal(harness.observerCount(), 1);
    assert.equal(harness.timers.intervalCount(), 1);
});

test("failed graph creation is atomic and is not retried by the safety monitor", () => {
    const harness = createContentHarness();
    const player = harness.createMedia({ failSourceCreation: true });

    harness.install();
    harness.timers.runTimeouts();
    harness.dispatchVolume(600);

    assert.equal(player.audiocontext, undefined);
    assert.equal(player.creategain, undefined);
    assert.equal(player.source, undefined);
    assert.equal(harness.contexts.length, 1);
    assert.equal(harness.contexts[0].state, "closed");

    harness.timers.intervalCallbacks()[0]();
    harness.timers.runTimeouts();
    assert.equal(harness.contexts.length, 1);
});

test("background clamps to 1000 and supports callback-only Chrome MV2 injection", () => {
    let runtimeListener;
    let executeScriptCall;
    const window = {};
    const chrome = {
        browserAction: {
            setBadgeText() {}
        },
        runtime: {
            lastError: null,
            onMessage: {
                addListener(listener) {
                    runtimeListener = listener;
                }
            }
        },
        tabs: {
            executeScript(tabId, details, callback) {
                executeScriptCall = { tabId, details };
                callback();
                return undefined;
            },
            get(tabId, callback) {
                callback({ id: tabId, url: "https://example.com/watch" });
            },
            onRemoved: { addListener() {} },
            onUpdated: { addListener() {} },
            query(query, callback) {
                callback([{ id: 7 }]);
            }
        }
    };
    const document = {
        createElement() {
            let parsed = new URL("https://example.com");
            return {
                get href() {
                    return parsed.href;
                },
                set href(value) {
                    parsed = new URL(value);
                },
                get origin() {
                    return parsed.origin;
                },
                get protocol() {
                    return parsed.protocol;
                },
                get host() {
                    return parsed.host;
                }
            };
        }
    };

    vm.runInNewContext(backgroundScriptSource, {
        chrome,
        console: { log() {} },
        document,
        Number,
        setInterval() {},
        window
    });

    assert.equal(typeof runtimeListener, "function");
    assert.doesNotThrow(() => {
        runtimeListener(
            { action: "setVolumeForTab", data: { tabId: 7, soundVolume: 5000 } },
            {},
            () => {}
        );
    });
    assert.equal(window.latestVolumes[7], 1000);
    assert.equal(executeScriptCall.tabId, 7);
    assert.equal(executeScriptCall.details.allFrames, true);
    assert.match(executeScriptCall.details.code, /volume:1000/);
});

test("popup has no independent Web Audio fallback graph", () => {
    assert.doesNotMatch(popupScriptSource, /createMediaElementSource/);
    assert.doesNotMatch(popupScriptSource, /buildFallbackVolumeScript/);
    assert.doesNotMatch(popupScriptSource, /__sv(?:Ctx|Gain|Source)/);
});

test("popup keeps an intrinsic width before Firefox sizes its viewport", () => {
    assert.match(popupCssSource, /html\s*\{[^}]*min-width:\s*320px/s);
    assert.match(
        popupCssSource,
        /body\s*\{[^}]*width:\s*320px[^}]*min-width:\s*320px/s
    );
    assert.doesNotMatch(popupCssSource, /(?:width|max-width):\s*100vw/);
});

test("release metadata is current and production sources contain no console logging", () => {
    assert.equal(manifest.version, "1.0.16");
    for (const source of [contentScriptSource, backgroundScriptSource, popupScriptSource]) {
        assert.doesNotMatch(source, /console\./);
        assert.doesNotMatch(source, /debugLog/);
    }
});
