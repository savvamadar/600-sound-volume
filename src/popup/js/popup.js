(function () {
    "use strict";

    var MAX_VOLUME_PERCENT = 1000;

    // This popup uses callback-style MV2 APIs. Firefox exposes the compatible
    // chrome namespace as well, so prefer it when available.
    var api = typeof chrome !== "undefined" ? chrome : browser;
    var locale = navigator.language && navigator.language.startsWith("ru") ? "ru" : "en";

    var messages = {
        en: {
            headerTitle: "600% Sound Volume",
            headerDescription: "Boost this tab's audio up to 10×. Set it back to 100% for normal volume.",
            volumeLabel: "Volume:",
            sliderHint: "Scroll or use the arrow keys to adjust volume in 1% steps.",
            volumeDown: "Decrease volume by 1%",
            volumeUp: "Increase volume by 1%",
            tabsLabel: "Tabs playing audio right now",
            noTabsLabel: "No tabs playing audio right now",
            boostBlockedLabel: "This player only supports 0–100% volume.",
            boostBlockedHelp: "A page can load audio from another site, even in a single tab. Firefox may block boosting that audio. Some players also restrict access to sound.",
            if_you_like_message: "If you like the addon we'd appreciate a 5 star rating!",
            if_you_like_before: "If you like the addon we'd appreciate a ",
            if_you_like_link_text: "5 star rating",
            if_you_like_after: "!",
            if_you_like_link_url: "https://addons.mozilla.org/en-US/firefox/addon/600-sound-volume-fixed/"
        },
        ru: {
            headerTitle: "600% Громкость звука",
            headerDescription: "Звук на этой вкладке можно усилить до 10 раз. Чтобы вернуть обычную громкость, выберите 100%.",
            volumeLabel: "Громкость:",
            sliderHint: "Меняйте громкость с шагом 1% колёсиком мыши или клавишами со стрелками.",
            volumeDown: "Уменьшить громкость на 1%",
            volumeUp: "Увеличить громкость на 1%",
            tabsLabel: "Вкладки со звуком",
            noTabsLabel: "Вкладок со звуком нет",
            boostBlockedLabel: "В этом проигрывателе доступна громкость от 0 до 100%.",
            boostBlockedHelp: "Даже если открыта одна вкладка, страница может загружать звук с другого сайта. В этом случае Firefox может запретить усиление. Иногда доступ к звуку ограничивает сам проигрыватель.",
            if_you_like_message: "Если нравится расширение — будем благодарны за оценку в 5 звёзд!",
            if_you_like_before: "Если нравится расширение — будем благодарны за оценку в ",
            if_you_like_link_text: "5 звёзд",
            if_you_like_after: "!",
            if_you_like_link_url: "https://addons.mozilla.org/en-US/firefox/addon/600-sound-volume-fixed/"
        }
    };

    var t = function (key) {
        return (messages[locale] && messages[locale][key]) || messages.en[key] || key;
    };

    var state = {
        soundVolume: 100,
        volumeRevision: 0,
        volumeWritePending: false,
        savedVolumePreset: 100,
        darkMode: false,
        audibleTabs: [],
        boostBlocked: false,
        boostHelpOpen: false,
        refreshTimerId: null,
        tabActivatedListener: null,
        tabUpdatedListener: null,
        tabRemovedListener: null,
        windowFocusChangedListener: null
    };

    var notifications = [
        { id: "v3za9vcy6rji3kx3t32wzjdqi7ztqmxw", priority: 1, title: "", message: "if_you_like_message", minUsages: 15 }
    ];

    function setDarkMode(enabled) {
        state.darkMode = !!enabled;
        document.body.classList.toggle("theme-dark", state.darkMode);
        var button = document.getElementById("theme-toggle");
        if (!button) return;
        button.textContent = state.darkMode ? "Dark mode: On" : "Dark mode: Off";
        button.setAttribute("aria-pressed", state.darkMode ? "true" : "false");
        button.classList.toggle("is-active", state.darkMode);
    }

    function updateSavedPresetButton() {
        var btn = document.getElementById("btn-saved-preset");
        if (btn) btn.textContent = "🔄 " + state.savedVolumePreset + "%";
    }

    function persistSavedVolumePreset(val) {
        var n = Math.max(0, Math.min(MAX_VOLUME_PERCENT, Number(val)));
        if (!Number.isFinite(n)) return;
        state.savedVolumePreset = n;
        updateSavedPresetButton();
        api.storage.local.set({ savedVolumePreset: n }, function () {
            void api.runtime.lastError;
        });
    }

    function loadPreferences(done) {
        api.storage.local.get({ darkMode: false, savedVolumePreset: 100 }, function (data) {
            if (api.runtime.lastError) {
                setDarkMode(false);
                state.savedVolumePreset = 100;
                updateSavedPresetButton();
                if (done) done();
                return;
            }
            setDarkMode(!!data.darkMode);
            var preset = Number(data.savedVolumePreset);
            state.savedVolumePreset = Number.isFinite(preset) ? Math.max(0, Math.min(MAX_VOLUME_PERCENT, preset)) : 100;
            updateSavedPresetButton();
            if (done) done();
        });
    }

    function persistDarkModePreference() {
        api.storage.local.set({ darkMode: state.darkMode }, function () {
            void api.runtime.lastError;
        });
    }

    function setSoundVolume(val) {
        state.soundVolume = val;
        if (state.boostBlocked && val > 100) val = 100;
        var slider = document.getElementById("volume-slider");
        slider.value = val;
        slider.setAttribute("aria-valuetext", val + "%");
        var cur = document.getElementById("volume-current");
        if (cur) cur.textContent = t("volumeLabel") + " " + val + " %";
    }

    function applyVolumeFromControls(val, persistPreset) {
        val = Math.max(0, Math.min(MAX_VOLUME_PERCENT, Number(val)));
        if (state.boostBlocked && val > 100) val = 100;
        setSoundVolume(val);
        if (persistPreset) persistSavedVolumePreset(val);
        sendToActiveTab(val);
    }

    function sendToActiveTab(volume) {
        var revision = ++state.volumeRevision;
        state.volumeWritePending = true;
        api.tabs.query({ currentWindow: true, active: true }, function (tabs) {
            if (revision !== state.volumeRevision) return;
            if (!tabs || !tabs.length || !tabs[0] || tabs[0].id === undefined) {
                state.volumeWritePending = false;
                return;
            }
            api.runtime.sendMessage({ action: "setVolumeForTab", data: {
                tabId: tabs[0].id,
                soundVolume: volume,
                url: tabs[0].url || ""
            } }, function () {
                void api.runtime.lastError;
                if (revision === state.volumeRevision) state.volumeWritePending = false;
            });
        });
    }

    function updateSoundVolume(tab, revision) {
        api.runtime.sendMessage({ action: "getVolumeForTab", data: {
            tabId: tab.id,
            url: tab.url || ""
        } }, function (resp) {
            var error = api.runtime.lastError;
            if (revision !== state.volumeRevision) return;
            setSoundVolume(!error && resp && resp.soundVolume >= 0 ? resp.soundVolume : 100);
        });
    }

    function listAudible() {
        if (!api.windows || !api.windows.getCurrent || !api.windows.update) {
            queryAudibleTabs();
            return;
        }
        api.windows.getCurrent(function (current) {
            if (api.runtime.lastError || !current || typeof current.incognito !== "boolean") current = null;
            queryAudibleTabs(current);
        });
    }

    function queryAudibleTabs(current, retry) {
        var query = { audible: true };
        if (!current) query.currentWindow = true;
        api.tabs.query(query, function (tabs) {
            if (api.runtime.lastError || !Array.isArray(tabs)) tabs = [];
            if (current) {
                tabs = tabs.filter(function (tab) {
                    return tab.incognito === current.incognito;
                });
            }
            if (!retry && !tabs.length && state.audibleTabs.length) {
                setTimeout(function () { queryAudibleTabs(current, true); }, 150);
                return;
            }
            tabs.sort(function (a, b) {
                return (a.title && b.title) ? a.title.localeCompare(b.title) : 0;
            });
            state.audibleTabs = tabs;
            renderTabs(current);
        });
    }

    function setBoostBlocked(blocked) {
        if (state.boostBlocked === blocked) return;
        state.boostBlocked = blocked;
        var max = blocked ? 100 : MAX_VOLUME_PERCENT;
        document.getElementById("volume-slider").max = max;
        document.getElementById("volume-max").textContent = max + " %";
        setSoundVolume(state.soundVolume);
        renderBoostMsg();
    }

    function checkBoostAvailability(tabId, revision, allowRetry) {
        api.tabs.sendMessage(tabId, { action: "checkBoostAvailability" }, function (resp) {
            var error = api.runtime.lastError;
            if (revision !== state.volumeRevision) return;
            if (!error) {
                setBoostBlocked(!!(resp && resp.blocked));
                return;
            }
            if (!allowRetry || !api.tabs.executeScript || !/Receiving end does not exist/i.test(error.message)) {
                setBoostBlocked(false);
                return;
            }
            api.tabs.executeScript(tabId, { file: "/js/scripts.js", allFrames: true }, function () {
                var injectionError = api.runtime.lastError;
                if (revision !== state.volumeRevision) return;
                if (injectionError) setBoostBlocked(false);
                else checkBoostAvailability(tabId, revision, false);
            });
        });
    }

    function refreshPopupState() {
        listAudible();
        if (state.volumeWritePending) return;
        var revision = ++state.volumeRevision;
        api.tabs.query({ currentWindow: true, active: true }, function (tabs) {
            if (revision !== state.volumeRevision) return;
            if (tabs && tabs.length > 0 && tabs[0] && tabs[0].id !== undefined) {
                updateSoundVolume(tabs[0], revision);
                checkBoostAvailability(tabs[0].id, revision, true);
            } else {
                setSoundVolume(100);
                setBoostBlocked(false);
            }
        });
    }

    function audibleTabsSignature(tabs) {
        if (!tabs || !tabs.length) return "";
        return JSON.stringify(tabs.map(function (tab) {
            return { id: tab.id, windowId: tab.windowId, title: tab.title || "", favIconUrl: tab.favIconUrl || "" };
        }));
    }

    function renderTabs(current) {
        var list = document.getElementById("tabs-list");
        var title = document.getElementById("tabs-title");
        if (!list || !title) return;
        var titleText = state.audibleTabs.length ? t("tabsLabel") : t("noTabsLabel");
        var sig = audibleTabsSignature(state.audibleTabs);
        if (sig === state._audibleTabsDomSignature) {
            if (title.textContent !== titleText) title.textContent = titleText;
            return;
        }
        state._audibleTabsDomSignature = sig;
        title.textContent = titleText;
        while (list.firstChild) list.removeChild(list.firstChild);
        state.audibleTabs.forEach(function (tab) {
            var a = document.createElement("a");
            a.href = "#";
            a.className = "tab";
            a.onclick = function (e) {
                e.preventDefault();
                api.tabs.update(tab.id, { active: true }, function (updated) {
                    if (api.runtime.lastError) {
                        listAudible();
                        return;
                    }
                    var windowId = updated && updated.windowId !== undefined ? updated.windowId : tab.windowId;
                    if (current && windowId !== undefined && windowId !== current.id) {
                        api.windows.update(windowId, { focused: true }, function () {
                            if (api.runtime.lastError) listAudible();
                        });
                    } else {
                        refreshPopupState();
                    }
                });
            };
            var icon = document.createElement("div");
            icon.className = "tab__item tab__icon";
            var img = document.createElement("img");
            img.className = "tab__icon-image";
            img.src = tab.favIconUrl || "";
            img.alt = "";
            icon.appendChild(img);
            var titleDiv = document.createElement("div");
            titleDiv.className = "tab__item tab__title";
            titleDiv.textContent = tab.title || "";
            a.appendChild(icon);
            a.appendChild(titleDiv);
            list.appendChild(a);
        });
    }

    function renderBoostMsg() {
        var el = document.getElementById("boost-msg");
        if (!el) return;
        if (state.boostBlocked) {
            el.textContent = "";
            el.appendChild(document.createTextNode(t("boostBlockedLabel") + " "));
            var help = document.createElement("span");
            help.className = "volume-slider__boost-help";
            help.tabIndex = 0;
            help.title = t("boostBlockedHelp");
            help.setAttribute("role", "button");
            help.setAttribute("aria-label", t("boostBlockedHelp"));
            help.setAttribute("aria-expanded", state.boostHelpOpen ? "true" : "false");
            help.textContent = "?";
            el.appendChild(help);
            var details = document.createElement("div");
            details.className = "volume-slider__boost-help-text";
            details.textContent = t("boostBlockedHelp");
            details.style.display = state.boostHelpOpen ? "block" : "none";
            el.appendChild(details);
            var toggleHelp = function () {
                state.boostHelpOpen = !state.boostHelpOpen;
                details.style.display = state.boostHelpOpen ? "block" : "none";
                help.setAttribute("aria-expanded", state.boostHelpOpen ? "true" : "false");
            };
            help.onclick = toggleHelp;
            help.onkeydown = function (e) {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                toggleHelp();
            };
            el.style.display = "block";
        } else {
            state.boostHelpOpen = false;
            el.style.display = "none";
        }
    }

    function initNotification() {
        api.storage.local.get({ usageCounter: 0, used: [], permittedToShowBanner: -1 }, function (data) {
            data.usageCounter++;
            api.storage.local.set(data);
            var eligible = notifications.filter(function (n) {
                return n.minUsages < data.usageCounter && !data.used.includes(n.id);
            });
            eligible.sort(function (a, b) {
                return a.priority - b.priority;
            });
            var notif = eligible.length > 0 ? eligible[0] : null;
            var notifEl = document.getElementById("notification");
            var titleEl = document.getElementById("notification-title");
            var msgEl = document.getElementById("notification-message");
            if (notif && msgEl) {
                titleEl.textContent = notif.title ? t(notif.title) : "";
                if (notif.message === "if_you_like_message") {
                    msgEl.textContent = "";
                    msgEl.appendChild(document.createTextNode(t("if_you_like_before")));
                    var link = document.createElement("a");
                    link.href = t("if_you_like_link_url");
                    link.target = "_blank";
                    link.rel = "noopener";
                    link.textContent = t("if_you_like_link_text");
                    link.className = "link link--external";
                    msgEl.appendChild(link);
                    msgEl.appendChild(document.createTextNode(t("if_you_like_after")));
                } else {
                    msgEl.textContent = typeof notif.message === "string" && notif.message in messages.en ? t(notif.message) : notif.message;
                }
                notifEl.classList.add("is-active");
                notifEl.dataset.notificationId = notif.id;
            }
        });
    }

    function closeNotification() {
        var notifEl = document.getElementById("notification");
        var id = notifEl && notifEl.dataset.notificationId;
        notifEl.classList.remove("is-active");
        if (id) {
            api.storage.local.get({ used: [] }, function (data) {
                if (!data.used.includes(id)) {
                    data.used.push(id);
                    api.storage.local.set(data);
                }
            });
        }
    }

    function bindListeners() {
        state.tabActivatedListener = function () {
            refreshPopupState();
        };
        state.tabUpdatedListener = function (id, info) {
            if (info && (info.audible !== undefined || info.status !== undefined)) {
                listAudible();
            }
        };
        state.tabRemovedListener = function () {
            listAudible();
        };
        state.windowFocusChangedListener = function () {
            refreshPopupState();
        };
        if (api.tabs && api.tabs.onActivated) api.tabs.onActivated.addListener(state.tabActivatedListener);
        if (api.tabs && api.tabs.onUpdated) api.tabs.onUpdated.addListener(state.tabUpdatedListener);
        if (api.tabs && api.tabs.onRemoved) api.tabs.onRemoved.addListener(state.tabRemovedListener);
        if (api.windows && api.windows.onFocusChanged) api.windows.onFocusChanged.addListener(state.windowFocusChangedListener);
        state.refreshTimerId = setInterval(refreshPopupState, 1000);
    }

    function unbindListeners() {
        if (state.refreshTimerId) {
            clearInterval(state.refreshTimerId);
            state.refreshTimerId = null;
        }
        if (state.tabActivatedListener && api.tabs && api.tabs.onActivated) {
            api.tabs.onActivated.removeListener(state.tabActivatedListener);
            state.tabActivatedListener = null;
        }
        if (state.tabUpdatedListener && api.tabs && api.tabs.onUpdated) {
            api.tabs.onUpdated.removeListener(state.tabUpdatedListener);
            state.tabUpdatedListener = null;
        }
        if (state.tabRemovedListener && api.tabs && api.tabs.onRemoved) {
            api.tabs.onRemoved.removeListener(state.tabRemovedListener);
            state.tabRemovedListener = null;
        }
        if (state.windowFocusChangedListener && api.windows && api.windows.onFocusChanged) {
            api.windows.onFocusChanged.removeListener(state.windowFocusChangedListener);
            state.windowFocusChangedListener = null;
        }
    }

    function init() {
        document.getElementById("header-title").textContent = t("headerTitle");
        document.getElementById("header-description").textContent = t("headerDescription");
        setSoundVolume(state.soundVolume);
        setDarkMode(false);

        var slider = document.getElementById("volume-slider");
        slider.title = t("sliderHint");
        slider.setAttribute("aria-label", t("volumeLabel"));
        slider.addEventListener("input", function () {
            applyVolumeFromControls(slider.value, true);
        });

        function stepVolume(delta) {
            var next = Number(slider.value) + delta;
            if (next < 0 || next > (state.boostBlocked ? 100 : MAX_VOLUME_PERCENT)) return;
            applyVolumeFromControls(next, true);
        }

        slider.addEventListener("wheel", function (event) {
            if (event.ctrlKey || event.metaKey || !event.deltaY) return;
            event.preventDefault();
            stepVolume(event.deltaY < 0 ? 1 : -1);
        }, { passive: false });

        var down = document.getElementById("volume-down");
        var up = document.getElementById("volume-up");
        down.setAttribute("aria-label", t("volumeDown"));
        up.setAttribute("aria-label", t("volumeUp"));
        down.onclick = function () { stepVolume(-1); };
        up.onclick = function () { stepVolume(1); };

        document.getElementById("btn-mute").onclick = function () {
            applyVolumeFromControls(0, false);
        };
        document.getElementById("btn-100").onclick = function () {
            applyVolumeFromControls(100, false);
        };
        document.getElementById("btn-saved-preset").onclick = function () {
            applyVolumeFromControls(state.savedVolumePreset, false);
        };
        document.getElementById("theme-toggle").onclick = function () {
            setDarkMode(!state.darkMode);
            persistDarkModePreference();
        };
        document.getElementById("notification-close").onclick = closeNotification;

        document.addEventListener("keypress", function (e) {
            var n = parseInt(e.key, 10);
            if (isNaN(n) || n < 0 || n > 9) return;
            var val;
            if (state.boostBlocked) {
                val = n > 1 ? 100 : 100 * n;
            } else {
                val = 100 * n;
            }
            var persistPreset = n >= 2;
            applyVolumeFromControls(val, persistPreset);
        });

        loadPreferences(function () {
            refreshPopupState();
            bindListeners();
            initNotification();
            if (slider) slider.focus();
        });
    }

    window.addEventListener("unload", unbindListeners);
    init();
})();
