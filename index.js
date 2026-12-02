/* eslint-disable no-undef */
import { extension_settings, getContext } from "../../../extensions.js";
// saveChat is SillyTavern's saveChatConditional: its plain saveChat() throws on a group chat
// (Megumin Suite V11's 04/11 fix).
import {
    saveSettingsDebounced,
    generateQuietPrompt,
    event_types,
    eventSource,
    substituteParams,
    saveChatConditional as saveChat,
    reloadCurrentChat,
    addOneMessage,
    getRequestHeaders,
    appendMediaToMessage,
    updateMessageBlock,
} from "../../../../script.js";
import { saveBase64AsFile, cancelDebounce } from "../../../utils.js";
import { humanizedDateTime } from "../../../RossAscends-mods.js";
import { Popup, POPUP_TYPE } from "../../../popup.js";
import { hardcodedLogic } from "./data/database.js";

import { extensionName, extensionFolderPath } from "./src/core/constants.js";
import {
    localProfile,
    _loadedProfileKey,
    currentTab,
    setCurrentTab,
    isDevEngineDirty,
    setDevEngineDirty,
} from "./src/core/state.js";
import {
    activeStoryPlanRequest,
    activeBanListChat,
    activeNpcScanRequest,
    setActiveNpcScanRequest,
    activeGenerationOrder,
    activeNpcImages,
    pushActiveNpcImage,
    clearActiveNpcImages,
    isBackgroundGenerationActive,
} from "./src/core/activeRequests.js";


import { applyBlocksToMessage, clearBlocksFromMessage, buildBlocksCard, extractBlocks } from "./src/blocks/render.js";

import { DEFAULT_PROMPTS } from "./src/prompts/index.js";
import { meguminActiveDataIdentity, getCharacterKey, getRawAvatar, cleanGhostProfiles } from "./src/core/keys.js";
import {
    TAB_SYNC_KEYS, TABS_ALREADY_GLOBAL, meguminGlobalSyncMap, meguminIsTabSynced,
    applyTabKeysToAllProfiles, syncPromptsGlobally,
} from "./src/core/sync.js";
import { cleanLegacySettings, migrateRenamedTabs, migrateUtilityPrefillFlag } from "./src/core/migrations.js";
import { meguminCompactStoredPrompts } from "./src/prompts/storage.js";
import {
    normalizeBlockBody,
    meguminActiveBlocks,
    buildBlocksEnvelope,
    meguminRenderRegistry,
    meguminBlockById,
    BLOCK_VISIBILITY_CHOICES,
    blockTagFromName,
    validateCustomBlock,
    STAT_FIELD_PACKS,
    STAT_FIELD_TYPES,
} from "./src/features/blocks/registry.js";
import { meguminCleanChatHistoryText, getChatForNpcScan, escapeRegex } from "./src/engine/chatText.js";
import { useMeguminEngine } from "./src/engine/tasks.js";
import { npcFileDossier } from "./src/features/npc/data.js";
import { vcrpHelperBlocksOnReply } from "./src/vcrp/helper/blocks.js";
import { stopHelperJobsForOtherChats } from "./src/vcrp/helper/index.js";
import { initHelperIndicator, vcrpHelperSendGuard } from "./src/vcrp/helper/indicator.js";
import { vcrpChatForStoryDirector } from "./src/vcrp/backgroundCosts.js";
import { escapeHtmlAttr } from "./src/utils/html.js";
import { downloadJsonFile } from "./src/utils/download.js";
import { showKazumaProgress } from "./src/ui/progress.js";
import { renderPromptEditor } from "./src/ui/promptEditor.js";
import { registerRefreshHook, REFRESH } from "./src/core/refreshHooks.js";
import {
    initProfile,
    saveProfileToMemory,
    flushProfileSettingsToLoadedKey,
    saveProfileDebounced,
    _saveProfileDebouncedInner,
} from "./src/core/profile.js";
import { meguminSyncLegacyBlockIds } from "./src/features/blocks/registry.js";
import { buildConfigBlock } from "./src/features/storyconfig/config.js";
import { renderStoryConfig } from "./src/features/storyconfig/ui.js";
import { SD_GENRES, renderStoryPlanner, generateStoryPlanLogic } from "./src/features/storyplan/ui.js";
import { renderBanList } from "./src/features/banlist/ui.js";
import { memGetCachedKeywords } from "./src/core/keywords.js";
import { vcrpMemoryUpdateVisuals, vcrpMemoryOnMessageDeleted, vcrpMemoryCountReply } from "./src/vcrp/memory/index.js";
import { npcBuildTextFromData, meguminFindNpcDossiers } from "./src/features/npc/data.js";
import { npcParseUpdateBlocks, npcApplyUpdates, npcUndoHistoryEntry } from "./src/features/npc/updates.js";
import { renderNpcBank, renderNpcList } from "./src/features/npc/ui.js";
import {
    meguminDecorateMessageBody, meguminRefreshBlocksInChat, meguminScheduleBlocksRefresh,
} from "./src/features/blocks/chat.js";
import { buildBaseDict } from "./src/engine/buildBaseDict.js";
import { handlePromptInjection } from "./src/engine/injection.js";
import { vcrpSetGenerationType } from "./src/vcrp/generation.js";
import { vcrpRefreshHealthBadge } from "./src/vcrp/health.js";
import { vcrpMemoryAfterReply } from "./src/vcrp/memory/summarize.js";
import { vcrpFocusAfterReply } from "./src/vcrp/focus/index.js";
import { whatsNewToast } from "./src/vcrp/whatsNew.js";
import { puraApplyNpcChanges } from "./src/vcrp/pura/npc.js";
import { withoutThinking } from "./src/vcrp/storyReplies.js";
import { vcrpDialogueColorsOnReply } from "./src/vcrp/dialogueColors.js";
import { vcrpPuraTidyOnReply } from "./src/vcrp/pura/tidy.js";
import { vcrpPuraRollsOnReply, setPendingRolls } from "./src/vcrp/pura/rolls.js";
import { puraSettings } from "./src/vcrp/pura/index.js";
import { vcrpInstallSwipeGuard } from "./src/vcrp/swipeGuard.js";
import { vcrpInstallQuickPanel, refreshQuickPanel } from "./src/vcrp/quickPanel.js";
import { vcrpCostOnReply, drawCostBadge, drawAllCostBadges, forgetCostPending } from "./src/vcrp/replyCost.js";
import { drawFinishNote, drawAllFinishNotes } from "./src/vcrp/finishNote.js";
import { vcrpOneShotOnReply, forgetOneShotPending } from "./src/vcrp/oneShot.js";
import { vcrpCutOnReply } from "./src/vcrp/replyCut.js";
import { vcrpBlankOnReply } from "./src/vcrp/blankReply.js";
import { vcrpNotebookStampOnReply } from "./src/vcrp/notebook/index.js";
import { vcrpBlockRepairOnReply, onBlocksRepaired } from "./src/vcrp/blockRepair.js";
import { vcrpDedashOnReply } from "./src/vcrp/dedash.js";
import { vcrpCaretOnReply, vcrpCaretOnEdit } from "./src/vcrp/geminiJb.js";
import { vcrpApplyReplyCap, forgetReplyRoom } from "./src/vcrp/replyLength.js";
import { vcrpInstallGenerationTrace, vcrpFinishOnReply } from "./src/vcrp/generationTrace.js";
import { vcrpRescueOnReply } from "./src/vcrp/replyRescue.js";
import { vcrpContinuityOnReply, drawContinuityNote, drawAllContinuityNotes } from "./src/vcrp/continuity.js";
import { vcrpInstallSmartRecall, forgetRecallPick } from "./src/vcrp/memory/smartRecall.js";
import { forgetVoiceReading } from "./src/vcrp/voice.js";
import { forgetThreadReading } from "./src/vcrp/threads.js";
import { vcrpBeatsOnReply } from "./src/vcrp/beats.js";
import { onBlocksEdited } from "./src/vcrp/blocksEditor.js";
import { vcrpInstallStallNotice } from "./src/vcrp/streamStall.js";
import { vcrpCacheCheckReset } from "./src/vcrp/cacheCheck.js";
import { vcrpOn, setVcrpOn, whenOn, drawPowerState } from "./src/vcrp/power.js";
import { updateLiveTokenCount } from "./src/core/tokens.js";
import { initDraggableButton, updateCharacterDisplay, discoverDefaultImages } from "./src/ui/launcher.js";
import { tabsUI, switchTab, updateGlobalSyncButton, toggleTabGlobalSync } from "./src/ui/tabs.js";
import { renderDevMode } from "./src/ui/devmode.js";

// Refresh hooks for the features still living in this file. Each registration
// moves into its own feature module as that feature is extracted (Story Memory
// registers its own in src/vcrp/memory/).

// -------------------------------------------------------------
// STATE MANAGEMENT
// -------------------------------------------------------------
// Cross-cutting state now lives in src/core/state.js and
// src/core/activeRequests.js (imported at the top of this file). Reads below are
// unchanged — ES module live bindings keep them current — but reassignment goes
// through the setters. What remains here is state used ONLY by this file.




// -------------------------------------------------------------
// MASTER BLOCK RENDERING (chat side)
// -------------------------------------------------------------


// -------------------------------------------------------------
// BLOCKS TAB
// -------------------------------------------------------------


// Renders the preview through the same code the chat uses, from the last real
// reply when there is one and from the templates when there is not. A preview
// drawn by different code from the chat is worse than none, because it is
// confidently wrong.

// The field list for a stat block, editable in place under its row.



// -------------------------------------------------------------
// UI TAB RENDERER (Toolbox System)
// -------------------------------------------------------------


// Flips the toggle for the tab on screen. Turning it on pushes what is already
// there — a switch that only affected the NEXT edit would leave the tab you just
// set up out of step with every other character.

// Called after every profile save. This is the one place every change funnels
// through, which is what makes "any change in this tab is global" true rather
// than "every change I remembered to hook".





$("body").on("input", "#ps_main_current_rule", function () {
    localProfile.aiRule = $(this).val(); saveProfileDebounced();
});


// -------------------------------------------------------------
// EVENT LISTENERS & INITS
// -------------------------------------------------------------


// -------------------------------------------------------------
// DEV MODE: VISUAL ENGINE BUILDER
// -------------------------------------------------------------
// UNIFIED DEV BUTTON CLICK LISTENER
$("body").off("click", "#ps_btn_dev_mode").on("click", "#ps_btn_dev_mode", function (e) {
    e.preventDefault();
    if ($(this).text().includes("Exit Dev")) {
        if (isDevEngineDirty) {
            if (!confirm("You have unsaved changes in your custom engine. Are you sure you want to exit? Changes will be lost.")) return;
        }
        setDevEngineDirty(false);
        switchTab(0);
    } else {
        renderDevMode("landing");
    }
});

// -------------------------------------------------------------
// DRAGGABLE FIXED BUTTON WITH SNAP-TO-VIEWPORT & PERSISTENCE
// -------------------------------------------------------------

jQuery(async () => {
    try {
        cleanLegacySettings();
        migrateRenamedTabs();
        migrateUtilityPrefillFlag();
        const h = await $.get(`${extensionFolderPath}/example.html`);
        $("body").append(h);
        initDraggableButton();
        drawPowerState();
        $("body").append('<div id="ps-global-tooltip"></div>');
        // Profile level badge styles
        $("head").append(`<style>
            .ps-level-badge {
                display: inline-block;
                padding: 2px 8px;
                border-radius: 12px;
                font-size: 11px;
                font-weight: 600;
                color: #fff;
                margin-left: 8px;
                vertical-align: middle;
                letter-spacing: 0.3px;
                white-space: nowrap;
            }
            .ps-profile-badge {
                font-size: 11px;
                color: #9ca3af;
                margin-left: 6px;
            }
        </style>`);
        // Modify DOM to transition from Wizard -> Tabs
        $(".ps-breadcrumbs").hide();
        $("#ps_btn_prev, #ps_btn_next").hide();

        $("body").off("click", "#btn_apply_tab_all").on("click", "#btn_apply_tab_all", toggleTabGlobalSync);

        $("body").on("mouseenter", ".ps-modern-tag", function () { const hint = $(this).attr("data-hint"); if (!hint) return; const title = $(this).text().trim(); $("#ps-global-tooltip").html(`<span class="ps-tooltip-title">${title}:</span> ${hint}`).addClass("visible"); });
        $("body").on("mouseenter", "#ps_live_token_count", function (e) {
            const hint = $(this).attr("data-breakdown");
            if (!hint) return;
            $("#ps-global-tooltip").html(hint).addClass("visible");
        });
        $("body").on("mousemove", "#ps_live_token_count", function (e) {
            const tooltip = $("#ps-global-tooltip");
            // Position to the left of the mouse so it doesn't go off the screen!
            let x = e.clientX - tooltip.outerWidth() - 15;
            let y = e.clientY + 15;
            tooltip.css({ left: x + 'px', top: y + 'px' });
        });
        $("body").on("mouseleave", "#ps_live_token_count", function () {
            $("#ps-global-tooltip").removeClass("visible");
        });
        $("body").on("mousemove", ".ps-modern-tag", function (e) { if (!$(this).attr("data-hint")) return; const tooltip = $("#ps-global-tooltip"); let x = e.clientX + 15; let y = e.clientY + 15; if (x + tooltip.outerWidth() > window.innerWidth) x = e.clientX - tooltip.outerWidth() - 15; if (y + tooltip.outerHeight() > window.innerHeight) y = e.clientY - tooltip.outerHeight() - 15; tooltip.css({ left: x + 'px', top: y + 'px' }); });
        $("body").on("mouseleave", ".ps-modern-tag", function () { $("#ps-global-tooltip").removeClass("visible"); });

                // ── Mobile Sidebar Drawer System ──
        function closeMobileDrawer() {
            $(".dock").removeClass("mobile-open");
            $(".mobile-drawer-overlay").removeClass("open");
            // Small delay then hide overlay to allow transition
            setTimeout(() => {
                if (!$(".dock").hasClass("mobile-open")) {
                    $(".mobile-drawer-overlay").css("display", "none");
                }
            }, 350);
        }

        function openMobileDrawer() {
            $(".mobile-drawer-overlay").css("display", "block");
            // Force reflow before adding class so transition fires
            $(".mobile-drawer-overlay")[0]?.offsetHeight;
            $(".dock").addClass("mobile-open");
            $(".mobile-drawer-overlay").addClass("open");
        }

        function toggleMobileDrawer() {
            if ($(".dock").hasClass("mobile-open")) {
                closeMobileDrawer();
            } else {
                openMobileDrawer();
            }
        }

        function initMobileDrawer() {
            const container = $(".ps-modern-modal.app-container");
            if (!container.length) return;

            // Only inject once
            if (container.find(".mobile-drawer-overlay").length) return;

            // 1. Inject the dark backdrop overlay into the modal container
            container.append('<div class="mobile-drawer-overlay"></div>');

            // 2. Inject the hamburger button into the top-app-bar (before .app-actions)
            const topBar = container.find(".top-app-bar");
            if (topBar.length && !topBar.find(".mobile-hamburger").length) {
                topBar.prepend('<button class="mobile-hamburger" title="Menu"><i class="fa-solid fa-bars"></i></button>');
            }

            // 3. Inject a drawer header at top of dock (navigation label)
            const dock = container.find(".dock");
            if (dock.length && !dock.find(".mobile-drawer-header").length) {
                dock.prepend('<div class="mobile-drawer-header"><h3><i class="fa-solid fa-wand-magic-sparkles" style="margin-right:8px;color:var(--gold)"></i>Navigation</h3></div>');
            }

            // 4. Inject drawer footer with Sync Global + Reset at bottom of dock
            if (dock.length && !dock.find(".mobile-drawer-footer").length) {
                dock.append(`
                    <div class="mobile-drawer-footer">
                        <button class="mobile-drawer-footer-btn sync-global" id="mobile_sync_global">
                            <i class="fa-solid fa-earth-americas"></i> Global: ${meguminIsTabSynced((tabsUI[currentTab] || {}).title) ? "On" : "Off"}
                        </button>
                        <button class="mobile-drawer-footer-btn danger" id="mobile_reset">
                            <i class="fa-solid fa-rotate-left"></i> Reset Profile
                        </button>
                    </div>
                `);
            }

            // 5. Bind events
            // Hamburger toggle
            container.off("click.mobileHamburger").on("click.mobileHamburger", ".mobile-hamburger", function (e) {
                e.stopPropagation();
                toggleMobileDrawer();
            });

            // Backdrop click to close
            container.off("click.mobileOverlay").on("click.mobileOverlay", ".mobile-drawer-overlay", function () {
                closeMobileDrawer();
            });

            // Drawer footer buttons → trigger original buttons then close drawer
            container.off("click.mobileSync").on("click.mobileSync", "#mobile_sync_global", function () {
                closeMobileDrawer();
                $("#btn_apply_tab_all").trigger("click");
            });
            container.off("click.mobileReset").on("click.mobileReset", "#mobile_reset", function () {
                closeMobileDrawer();
                $("#ps_btn_reset").trigger("click");
            });
        }

        // Tab click → switch tab AND close drawer on mobile
        $("body").on("click", ".sidebar-step", function () {
            const index = parseInt($(this).attr("id").replace("dot_", ""));
            if (!isNaN(index)) switchTab(index);
            // Close drawer on mobile after switching tab
            closeMobileDrawer();
        });

        // Initialize drawer elements when modal opens
        $("body").on("click", "#prompt-slot-fixed-btn", function () {
            // Slight delay to let the modal render
            setTimeout(initMobileDrawer, 100);
        });

        // Also init if already open (for reload scenarios)
        setTimeout(initMobileDrawer, 500);

        $("body").on("click", "#ps_btn_reset", function () {
            if (confirm("Are you sure you want to completely reset this character's profile to the default template?")) {
                // A save debounced by an edit made just before the click would fire ~500ms
                // from now, after the delete, and write the old profile straight back under
                // the same live key. Drop it first, the same way the chat switch does.
                cancelDebounce(_saveProfileDebouncedInner);
                const key = getCharacterKey() || "default"; delete extension_settings[extensionName].profiles[key]; saveSettingsDebounced();
                initProfile(); switchTab(0); toastr.info("Profile has been reset to defaults.");
            }
        });

        // VCRP: the master switch on the top bar.
        $("body").on("click", "#ps_btn_power", function () {
            setVcrpOn(!vcrpOn());
            vcrpRefreshHealthBadge();   // Setup Check warns while it is off
            vcrpMemoryUpdateVisuals();  // off, Story Memory cuts nothing, so nothing is dimmed
            if (typeof toastr !== "undefined") toastr.info(vcrpOn() ? "VCRP is on again." : "VCRP is off: the prompt goes out as SillyTavern builds it, and nothing runs after a reply.", "VCRP");
        });
        $("body").on("click", "#ps_btn_save_close", function () { saveProfileToMemory(); $("#prompt-slot-modal-overlay").fadeOut(200); toastr.success("Workflow Configured & Applied Successfully!"); });

        if (typeof eventSource !== 'undefined' && typeof event_types !== 'undefined') {
            eventSource.on(event_types.APP_READY, () => {
                cleanGhostProfiles();
                meguminCompactStoredPrompts();
                discoverDefaultImages();
                whatsNewToast();   // VCRP: once after an update that needs the preset re-imported
            });
            // VCRP: remember whether this is a reply, Continue, Impersonate or a quiet call.
            eventSource.on(event_types.GENERATION_STARTED, vcrpSetGenerationType);
            // VCRP: the helper model (a second connection for the blocks and the background jobs):
            // its working pill, and a reply that waits for the last reply's blocks to be written.
            initHelperIndicator();
            eventSource.on(event_types.GENERATION_STARTED, vcrpHelperSendGuard);
            // VCRP: a sideways scroll inside wide content in a message is not a swipe.
            vcrpInstallSwipeGuard();
            [event_types.APP_READY, event_types.CHAT_CHANGED].forEach(evt => { if (evt) eventSource.on(evt, () => vcrpInstallSwipeGuard()); });
            // VCRP Quick: Tone Rules, the plot focus and Pura's randomisers from the wand menu.
            vcrpInstallQuickPanel(undefined, { fallback: false });
            // VCRP: each reply's cost badge, drawn with the message and kept up as it changes.
            [event_types.CHARACTER_MESSAGE_RENDERED, event_types.MESSAGE_SWIPED, event_types.MESSAGE_UPDATED, event_types.MESSAGE_EDITED]
                .forEach(evt => { if (evt) eventSource.on(evt, id => { drawCostBadge(id); drawFinishNote(id); drawContinuityNote(id); }); });
            [event_types.CHAT_CHANGED, event_types.MORE_MESSAGES_LOADED]
                .forEach(evt => { if (evt) eventSource.on(evt, () => setTimeout(() => { drawAllCostBadges(); drawAllFinishNotes(); drawAllContinuityNotes(); }, 300)); });
            if (event_types.APP_READY) eventSource.on(event_types.APP_READY, () => vcrpInstallQuickPanel());
            if (event_types.CHAT_CHANGED) eventSource.on(event_types.CHAT_CHANGED, () => setTimeout(() => { vcrpInstallQuickPanel(); refreshQuickPanel(); }, 250));
            // VCRP: keep the setup-problem dot on the VCRP button current.
            [event_types.APP_READY, event_types.CHAT_CHANGED, event_types.OAI_PRESET_CHANGED_AFTER, event_types.MAIN_API_CHANGED,
                event_types.CHATCOMPLETION_SOURCE_CHANGED, event_types.CHATCOMPLETION_MODEL_CHANGED, event_types.SETTINGS_UPDATED]
                .forEach(evt => { if (evt) eventSource.on(evt, vcrpRefreshHealthBadge); });
            eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, handlePromptInjection);
            eventSource.on(event_types.CHAT_CHANGED, () => {
                // VCRP: what the last chat's requests left in memory is not this chat's. The
                // cache check would compare this chat's first prompt with the last chat's and
                // report the cache broken; a reply's rolls, direction or price waiting for it
                // belong to a request made there.
                vcrpCacheCheckReset();
                forgetReplyRoom();
                stopHelperJobsForOtherChats();   // the helper's jobs for the chat you left: stopped, not run for nothing
                forgetOneShotPending();
                setPendingRolls(null);
                forgetCostPending();
                forgetRecallPick();   // the helper's recall pick was for the last chat's turn
                forgetVoiceReading(); // and the voices' reading of the chat was the last chat's
                forgetThreadReading(); // so was the thread ledger's
                // A save debounced at 500ms would die when initProfile swaps localProfile
                // below. Flush it under the OLD key first — settings only, because
                // chat_metadata already belongs to the chat we are switching TO.
                cancelDebounce(_saveProfileDebouncedInner);
                flushProfileSettingsToLoadedKey();
                // Defer profile loading — wait for ST context to fully initialize
                setTimeout(() => {
                    const ctx = getContext();
                    if (ctx.chatId || getRawAvatar()) {
                        initProfile(); updateCharacterDisplay();
                        if ($("#prompt-slot-modal-overlay").is(":visible")) switchTab(currentTab);
                    }
                }, 200);
                vcrpMemoryUpdateVisuals();
            });
            // Story Memory dims what the prompt no longer carries; redraw when more messages load.
            eventSource.on(event_types.MORE_MESSAGES_LOADED, vcrpMemoryUpdateVisuals);
            // A deleted message may be one a chapter was anchored to: repair, then redraw.
            eventSource.on(event_types.MESSAGE_DELETED, vcrpMemoryOnMessageDeleted);
            // VCRP: how each generation ended, read from the API's own answer as it passes (the
            // stop reason, the output as billed, the limit the request went out with), and
            // stamped on the reply before the handlers below read it.
            vcrpInstallGenerationTrace();
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpFinishOnReply));
            // VCRP: a stream that has gone quiet (a provider connection that dropped: SillyTavern
            // does not notice, and waits for good) is said, with a tap to stop and send again.
            vcrpInstallStallNotice();
            // VCRP: a reply SillyTavern's Reasoning Auto-Parse moved whole into the Thinking box
            // (its thinking closed another way than the template's suffix, or never) comes back
            // into the message, before anything below reads it.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpRescueOnReply));
            // VCRP: each reply's cost, measured on the reply as the model wrote it (before
            // anything below adds to it), and the one-shot direction used up by its reply.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpCostOnReply));
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpOneShotOnReply));
            // The beat queue, once the one-shot direction has settled its own account: a beat
            // the reply used is spent, and the next one whose time has come goes into the box.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpBeatsOnReply));
            // Story Memory's spend estimate: the reply's output, added to its request. Measured
            // here, before the rolls' notes are added to the reply: its size plans the budget.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpMemoryCountReply));
            // VCRP: the Gemini JB add-on (Megumin Suite V11) asks for a ^ before every word of the
            // reply. They come out here, after the reply's size is measured as the model wrote it
            // and before every handler that reads its text (the cut, the blocks, the dash cleaner,
            // the captures, Story Memory). An edited reply loses them too.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpCaretOnReply));
            eventSource.on(event_types.MESSAGE_EDITED, whenOn(vcrpCaretOnEdit));
            // VCRP: a reply the length limit cut off mid-sentence ends on its last full sentence.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpCutOnReply));
            // VCRP: a reply that came back blank (Gemini's filter, a cut, all reasoning) is said, with why.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpBlankOnReply));
            // VCRP: a reply that writes to the Author's Notebook is stamped with the truths cap in force.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpNotebookStampOnReply));
            // Pura: a tracker written in the story (or a ((OOC)) note) moves into <Blocks>
            // first, so the dash cleaner (which leaves blocks alone) never rewrites one: its
            // "| — |" placeholders and dashed fields stay as the model wrote them.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpPuraTidyOnReply));
            // Pura: what this reply's randomisers rolled, in its Notes tab (after the tidy,
            // which may have made that tab already).
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn((id, type) => vcrpPuraRollsOnReply(id, type, { show: puraSettings().showRolls })));
            // Dash cleaner next, so every handler after it (the tracker capture,
            // Story Memory) sees the reply as it will stay in the history.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpDedashOnReply));
            // Dialogue Colors: each character keeps the color they first spoke in.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpDialogueColorsOnReply));
            // VCRP: a reply without its blocks gets them asked for in a second call, once the
            // handlers above have had it (it waits for the reply to be saved and drawn).
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpBlockRepairOnReply));
            // VCRP: the helper model writes the reply's blocks (vcrp/helper/blocks.js), after the
            // handlers above have had the reply.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpHelperBlocksOnReply));
            // Reply length: the safety cap on the request itself (where SillyTavern has the event).
            if (event_types.CHAT_COMPLETION_SETTINGS_READY) eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, whenOn(vcrpApplyReplyCap));
            // VCRP budgeted memory: summarize the next stretch after a reply, when due.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpMemoryAfterReply));
            // VCRP Focus: audit the recent replies for drift every N replies (after Story Memory).
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpFocusAfterReply));
            // VCRP: the continuity check. The helper reads the reply against the Canon sheet and
            // the scene before it, a moment after it lands; a contradiction gets a line under it.
            eventSource.on(event_types.MESSAGE_RECEIVED, whenOn(vcrpContinuityOnReply));
            // VCRP: before a reply, the helper picks which old chapters Story Memory brings back.
            vcrpInstallSmartRecall();
            // IMAGE GEN AUTO-GEN & SWIPE TRIGGERS
            // VCRP: what a reply is read for once it is in (the Story Director's tracker, the NPC
            // sheets and updates). Run on every reply, and again on one whose missing blocks were
            // asked for and added (vcrp/blockRepair.js): the sheets and the tracker are in them.
            const replyAt = (messageId, chat) => (Number.isInteger(Number(messageId)) && Number(messageId) >= 0 && Number(messageId) < chat.length ? Number(messageId) : chat.length - 1);
            const vcrpCaptureReply = async (messageId) => {
                vcrpMemoryUpdateVisuals();
                // VCRP off: nothing runs after a reply (the Story Director, the NPC capture).
                if (!vcrpOn()) return;

                // --- STORY DIRECTOR FEEDBACK & AUTO-EVOLVE ---
                const sp = localProfile?.storyPlan;
                // Stamped next to the capture of `sp` itself: the auto-evolve below waits
                // 2 seconds and then awaits a full generation, so `sp` can easily belong to
                // a chat the user has left by the time the directive comes back.
                const spIdentity = meguminActiveDataIdentity();
                if (sp && sp.enabled) {
                    const chat = getContext().chat;
                    if (chat && chat.length > 0) {
                        const lastIndex = replyAt(messageId, chat);
                        const lastMsg = chat[lastIndex];
                        if (!lastMsg.is_user && !lastMsg.is_system) {
                            
                            // 1. Extract the Tracker
                            const trackerRegex = /<Story_Tracker[^>]*>([\s\S]*?)<\/Story_Tracker\s*>/i;
                            const match = lastMsg.mes.match(trackerRegex);
                            let needsEvolve = false;

                            if (match) {
                                sp.lastTrackerState = match[1].trim();
                                saveProfileToMemory();
                                
                                console.log(`[${extensionName}] 🎬 Story Tracker captured (kept visible).`);

                                // Check if we need to auto-evolve based on status (ONLY if not set to manual)
                                if (sp.triggerMode !== 'manual') {
                                    // Looks for either arc_status or directive_status
                                    const statusMatch = sp.lastTrackerState.match(/(?:directive_status|arc_status):\s*\[?(completed|pivoted|progressing|nearing_completion|nearing_climax)\]?/i);
                                    if (statusMatch) {
                                        const status = statusMatch[1].toLowerCase();
                                        if (status === 'completed' || status === 'pivoted') {
                                            needsEvolve = true;
                                            console.log(`[${extensionName}] 🎬 Directive ${status}. Triggering smart auto-evolve.`);
                                        }
                                    }
                                }
                            } else if (/<Story_Tracker/i.test(lastMsg.mes || "")) {
                                // Slice from the opening tag, not from character 0 — the tracker
                                // sits after the prose, so the first 200 characters of the message
                                // would show narration and none of the block that failed to parse.
                                const trackerMes = lastMsg.mes || "";
                                const trackerAt = Math.max(0, trackerMes.search(/<Story_Tracker/i));
                                console.debug(`[VCRP] <Story_Tracker> block present but unparseable in message ${lastIndex}`, trackerMes.slice(trackerAt, trackerAt + 200));
                            }

                            // 2. Frequency-based Trigger Fallback (ONLY if set to frequency)
                            if (!needsEvolve && sp.triggerMode === 'frequency') {
                                const aiMsgCount = chat.filter(m => !m.is_user && !m.is_system).length;
                                if (aiMsgCount > 0 && aiMsgCount % sp.autoFreq === 0) {
                                    needsEvolve = true;
                                    console.log(`[${extensionName}] 🎬 Frequency safety net reached. Triggering auto-evolve.`);
                                }
                            }

                            // 3. Execute Auto-Evolve
                            if (needsEvolve) {
                                toastr.info("Auto-Evolving Narrative Directive...", "Story Director");
                                setTimeout(async () => {
                                    // vcrpChatForStoryDirector() reads whatever chat is open
                                    // NOW, so once the chat has moved this would evolve the
                                    // new chat's story into the old chat's plan. Checked here
                                    // as well so a switch during the 2s wait costs no call.
                                    if (meguminActiveDataIdentity() !== spIdentity) {
                                        console.debug(`[VCRP] Story Director auto-evolve skipped: it was queued for "${spIdentity}" but "${meguminActiveDataIdentity()}" is active now.`);
                                        return;
                                    }
                                    const chatText = vcrpChatForStoryDirector();
                                    if (chatText.length < 100) return;
                                    try {
                                        let output = sp.backend === "direct" ? await generateStoryPlanLogic(chatText) : await new Promise(r => useMeguminEngine(async () => r(await generateStoryPlanLogic(chatText))));
                                        if (meguminActiveDataIdentity() !== spIdentity) {
                                            console.debug(`[VCRP] Story Director auto-evolve declined: the chat changed while the directive was generating ("${spIdentity}" to "${meguminActiveDataIdentity()}"). The new directive was discarded, not applied.`);
                                            return;
                                        }
                                        const directiveMatch = output?.match(/<directive>([\s\S]*?)<\/directive>/i) || output?.match(/<plot>([\s\S]*?)<\/plot>/i);
                                        if (directiveMatch) {
                                            sp.currentPlan = directiveMatch[1].trim();
                                            sp.planMessageIndex = (getContext().chat?.length || 1) - 1;
                                            saveProfileToMemory();
                                            if ($("#sd_current_plan").length) {
                                                $("#sd_current_plan").val(sp.currentPlan);
                                                $("#sd_btn_evolve").prop("disabled", false);
                                            }
                                            toastr.success("Narrative Directive Evolved silently!", "Story Director");
                                        }
                                    } catch (e) { console.error("[VCRP] Story Director auto-evolve failed", e); }
                                }, 2000); // Delay to let UI settle
                            }
                        }
                    }
                }

                // AUTO-EXTRACT NPCs
                const npcBank = localProfile?.npcBank;
                // Stamped next to the capture of `npcBank`, the same way `sp` is stamped
                // above. This block never awaits, so the risk is not a chat switch mid-run:
                // it is that localProfile is ALREADY behind. CHAT_CHANGED reloads it 200ms
                // late, so a message arriving inside that window would parse the new chat's
                // dossiers and push them into the previous chat's bank. saveProfileToMemory()
                // would refuse to write that to disk, but the objects would stay in memory
                // and ride along on the next legitimate save.
                const npcLiveKey = getCharacterKey() || "default";
                if (npcBank && npcBank.enabled && _loadedProfileKey && npcLiveKey !== _loadedProfileKey) {
                    console.debug(`[VCRP] NPC auto-extract declined: the NPC bank in memory belongs to "${_loadedProfileKey}" but this message arrived in "${npcLiveKey}". No NPCs were added, so none land in the wrong chat's bank.`);
                } else if (npcBank && npcBank.enabled) {
                    const chat = getContext().chat;
                    if (chat && chat.length) {
                        const lastIndex = replyAt(messageId, chat);
                        const lastMsg = chat[lastIndex];
                        if (!lastMsg.is_user && !lastMsg.is_system) {
                            // The reply, not its thinking: a sheet or an update drafted there is
                            // not filed (storyReplies.js).
                            const npcText = withoutThinking(lastMsg.mes);
                            const dossiers = meguminFindNpcDossiers(npcText);
                            let added = false;
                            let matched = dossiers.length > 0;
                            for (const dossier of dossiers) {
                                // VCRP: a dossier for someone already on file under a longer name, a
                                // nickname or a name in brackets fills that record's empty fields
                                // instead of making a second one (V11's name finder, npc/data.js).
                                const filed = npcFileDossier(npcBank, dossier, { messageIndex: lastIndex });
                                if (filed.added) {
                                    added = true;
                                    toastr.success(`NPC added to Bank: ${dossier.name}`, "VCRP");
                                    if ($("#npc_bank_list").length) renderNpcList();
                                } else if (filed.merged && filed.filled.length) {
                                    added = true;
                                    toastr.info(`${dossier.name} is ${filed.merged} on file: ${filed.filled.join(", ")} filled in.`, "VCRP — NPC Bank");
                                    if ($("#npc_bank_list").length) renderNpcList();
                                }
                            }
                            // --- APPLY DOSSIER UPDATES ---
                            // After the new-NPC pass, so a dossier and an update
                            // arriving in the same reply land in that order and
                            // the update has someone to apply to.
                            const parsedUpdates = npcParseUpdateBlocks(npcText);
                            if (parsedUpdates.length) {
                                const { applied, refused } = npcApplyUpdates(parsedUpdates, { messageIndex: lastIndex });
                                if (applied.length) {
                                    added = true;
                                    const who = [...new Set(applied.map(e => e.npc))].join(", ");
                                    toastr.info(
                                        applied.map(e => `${e.label}: ${e.op === "+" ? "added" : e.op === "-" ? "removed" : "replaced"}`).join(" · "),
                                        `VCRP — ${who} updated`
                                    );
                                }
                                // Refusals are the model going outside the field
                                // list it was given. Not worth a toast, but a
                                // silent drop is how a broken update block stays
                                // broken for weeks.
                                refused.forEach(r => console.debug(`[VCRP] NPC update declined for "${r.name}": ${r.reason}.`));
                            }

                            // VCRP: Pura's tier upgrades and relationship changes, for NPCs already on file.
                            const puraChanges = puraApplyNpcChanges(npcText, { messageIndex: lastIndex });
                            if (puraChanges.applied.length) {
                                added = true;
                                const who = [...new Set(puraChanges.applied.map(e => e.npc))].join(", ");
                                toastr.info(puraChanges.applied.map(e => `${e.label}: ${e.before ? "replaced" : "added"}`).join(" · "), `VCRP — ${who} updated`);
                            }
                            puraChanges.refused.forEach(r => console.debug(`[VCRP] Pura NPC change declined for "${r.name}": ${r.reason}.`));

                            if (added) saveProfileToMemory();
                            if (!matched && /New[ _]NPC/i.test(lastMsg.mes || "")) {
                                // Slice from the block opener, not from character 0, so the debug
                                // line shows the dossier that failed to parse rather than prose.
                                const npcMes = lastMsg.mes || "";
                                const npcAt = Math.max(0, npcMes.search(/New[ _]NPC/i));
                                console.debug(`[VCRP] New NPC block present but unparseable in message ${lastIndex}`, npcMes.slice(npcAt, npcAt + 200));
                            }
                        }
                    }
                }
            };
            eventSource.on(event_types.MESSAGE_RECEIVED, (messageId) => vcrpCaptureReply(messageId));
            onBlocksRepaired(id => vcrpCaptureReply(id));
        }

        $("body").on("click", "#prompt-slot-fixed-btn", function () { initProfile(); updateCharacterDisplay(); switchTab(0); $("#prompt-slot-modal-overlay").fadeIn(250).css("display", "flex"); });
        $("body").off("click", "#close-prompt-slot-modal, #prompt-slot-modal-overlay").on("click", "#close-prompt-slot-modal, #prompt-slot-modal-overlay", function (e) {
            if (e.target === this) {
                if (isDevEngineDirty) {
                    if (!confirm("You have unsaved changes in your custom engine. Are you sure you want to close? Changes will be lost.")) return;
                    setDevEngineDirty(false);
                }
                saveProfileToMemory();
                $("#prompt-slot-modal-overlay").fadeOut(200);
            }
        });
        // ── MASTER BLOCK CARD ──
        // Nothing is drawn mid-stream: a half-written envelope re-parsed on every
        // token is wasted work and visible flicker, and the pass on
        // CHARACTER_MESSAGE_RENDERED covers the finished reply anyway.
        [
            event_types.CHARACTER_MESSAGE_RENDERED,
            event_types.MESSAGE_SWIPED,
            event_types.MESSAGE_UPDATED,
            event_types.MESSAGE_EDITED,
            event_types.MORE_MESSAGES_LOADED,
            event_types.CHAT_CHANGED,
            event_types.GENERATION_ENDED
        ].forEach(evt => {
            if (evt) eventSource.on(evt, () => meguminScheduleBlocksRefresh(120));
        });
        // VCRP: blocks edited by hand (vcrp/blocksEditor.js) redraw their message, card and all.
        onBlocksEdited(() => meguminScheduleBlocksRefresh(60));

        // ── FLUSH PENDING SAVES ON TAB HIDE / PAGE CLOSE ──
        // visibilitychange fires reliably on tab switch AND on close (before pagehide).
        // pagehide is the last event before the page is truly gone.
        // A one-shot guard prevents the double-fire sequence from saving twice.
        let _meguminHideFlushed = false;
        function meguminFlushOnHide() {
            if (_meguminHideFlushed) return;
            _meguminHideFlushed = true;
            cancelDebounce(_saveProfileDebouncedInner);
            // With no chat open getCharacterKey() is null, and saveProfileToMemory()
            // falls back to the "default" key — so backgrounding the tab after closing
            // a chat used to overwrite the global default profile with whatever chat
            // was last loaded in memory. Only the full save may run while a chat is
            // genuinely open; otherwise hand off to the guarded settings-only flush,
            // which writes under the key the profile was loaded from and does nothing
            // at all unless the user actually has an edit pending.
            if (getCharacterKey()) {
                saveProfileToMemory();
            } else {
                flushProfileSettingsToLoadedKey();
            }
        }
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "hidden") {
                meguminFlushOnHide();
            } else {
                _meguminHideFlushed = false; // rearm on return to visible
            }
        });
        window.addEventListener("pagehide", meguminFlushOnHide);

        // ── DEFERRED PROFILE LOADER ──
        // Polls for context.chatId to become available after page load.
        // This ensures profiles load even when initProfile() runs before ST context is ready.
        (function deferredProfileLoader() {
            let attempts = 0;
            const maxAttempts = 30; // 30 * 500ms = 15 seconds max
            const loader = setInterval(() => {
                attempts++;
                const ctx = getContext();
                const chatId = ctx?.chatId;
                const avatar = getRawAvatar();
                if (chatId) {
                    clearInterval(loader);
                    initProfile();
                } else if (avatar && attempts >= 10) {
                    // Wait up to 5 seconds (10 attempts) for chatId to load before falling back to character level
                    clearInterval(loader);
                    initProfile();
                } else if (attempts >= maxAttempts) {
                    clearInterval(loader);
                    initProfile();
                }
            }, 500);
        })();
    } catch (e) { console.error(`[${extensionName}] Failed to load:`, e); }
});