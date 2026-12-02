// ────────────────────────────────────────────────────────────────────────────
// The prompt interceptor — the last thing to touch the messages before they go.
//
// Reads the in-flight request markers to decide which prompt shape to emit: the
// roleplay one, or one of the background tasks (planner, ban list, image prompt,
// NPC scan, memory summary). Everything it needs is already a module.
// ────────────────────────────────────────────────────────────────────────────

import { extension_settings, substituteParams, Popup, POPUP_TYPE } from "../st.js";
import { getContext } from "../st.js";
import { extensionName } from "../core/constants.js";
import { localProfile } from "../core/state.js";
import { activeHelperBlocks, asideFor, TASK_MARKERS } from "../core/activeRequests.js";
import {
    activeStoryPlanRequest, activeBanListChat,
    activeNpcScanRequest, activeNpcUpdateRequest,
    activeGenerationOrder, isBackgroundGenerationActive, activeFocusAudit,
    activeNpcImages, clearActiveNpcImages,
} from "../core/activeRequests.js";
import { DEFAULT_PROMPTS } from "../prompts/index.js";
import { sdGenreLabel } from "../features/storyplan/ui.js";
import { npcBuildDossierPrompt } from "../features/npc/fields.js";
import { escapeRegex } from "../utils/regex.js";
import { buildBaseDict } from "./buildBaseDict.js";
import { meguminAllSlotTriggers } from "../../data/slots.js";
import { vcrpApplyGenerationToDict, vcrpFinalizeMessages, vcrpRouteNeedsAlternation, vcrpJoinSameRole } from "../vcrp/generation.js";
import { buildFocusAuditMessages, plotFocusForDirector } from "../vcrp/focus/index.js";
import { arcForDirector } from "../vcrp/arc.js";
import { vcrpCostAfterPrompt, vcrpCostRequestCancelled } from "../vcrp/replyCost.js";
import { vcrpMemoryAfterPrompt, vcrpMemoryShapeTask, vcrpMemoryMarkCache, vcrpMemoryRequestCancelled, vcrpCountBackgroundPrompt, setMemoryPromptScope, memoryPromptIsStandalone, memoryState, vcrpMemoryEnabled } from "../vcrp/memory/index.js";
import { vcrpOn, blankVcrpTags } from "../vcrp/power.js";
import { loreForChat, loreForNames, loreBlock } from "../vcrp/lore.js";
import { vcrpCacheCheckRecord } from "../vcrp/cacheCheck.js";
import { stripHistoryBlocks } from "../vcrp/blockHistory.js";
import { vcrpNotePrompt, vcrpReplyRoom, ceilingBlockText } from "../vcrp/replyLength.js";
import { buildTokenBreakdown } from "../vcrp/tokenBreakdown.js";

// Throttles the prompt-preview popup so token counting and rapid ST background
// triggers can't stack popups. Read and written only by the injection handler.
export let lastPromptPreviewTime = 0;

/**
 * The numbered items at the start of `text`, renumbered on from `after` (pure): "4. a\n5. b"
 * after 2 reads "3. a\n4. b". Stops at the first line that is neither an item nor its
 * continuation (a blank line, a heading, a tag).
 */
export function renumberFrom(text, after) {
    let n = after;
    const lines = String(text).split("\n");
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^(\s*)(\d+)(\.\s)/);
        if (m) { lines[i] = `${m[1]}${++n}${m[3]}${lines[i].slice(m[0].length)}`; continue; }
        if (!lines[i].trim() || /^\s*(?:#|<|\[\[)/.test(lines[i]) || i === 0) break;
    }
    return lines.join("\n");
}

export async function handlePromptInjection(data, type) {
    const messages = data?.messages || data?.chat || (Array.isArray(data) ? data : null);
    if (!messages || !Array.isArray(messages)) return;
    // VCRP: not a VCRP prompt until its tags are filled below (the reply-length safety cap
    // only touches those). A dry run sends nothing, so it leaves the note alone.
    // VCRP: a prompt built for the helper model (vcrp/helper/index.js: data.helper) is sent to
    // its own connection, never counted on the story model's bill, and never the one the
    // reply-length cap waits for.
    const forHelper = data?.helper === true;
    // A parked job's payload is used only for that job's own prompt: the one that carries its
    // marker (SillyTavern adds the job's quiet prompt to the prompt it builds for it), or the
    // one the helper builds for it and names. A story prompt built meanwhile (a reply sent
    // while a job is still running, or after one hung) carries no marker and stays a story
    // prompt, whatever is parked.
    const carries = marker => (forHelper ? data.marker === marker : messages.some(m => typeof m?.content === "string" && m.content.includes(marker)));
    const countsHere = data?.dryRun !== true && !forHelper;
    if (countsHere) vcrpNotePrompt(false);
    // Opt IN, not opt out. The prefill breaks utility generations on Claude and
    // several other APIs, and the people it breaks for are the least likely to go
    // looking for a switch, so the safe state is the default. `!== true` also means
    // an install that has never seen the setting is off rather than on.
    const disablePrefill = extension_settings[extensionName]?.globalSettings?.enableUtilityPrefill !== true;

    // --- INJECT STORY PLANNER PROMPT ---
    if (activeStoryPlanRequest && carries(TASK_MARKERS.storyPlan)) {
        messages.length = 0;

        // SillyTavern macro substitutions to get Lore and Persona
        const charLore = typeof substituteParams === 'function' ? substituteParams('{{description}}') : "No character description found.";
        const userPersona = typeof substituteParams === 'function' ? substituteParams('{{persona}}') : "No user persona found.";
        // VCRP: the lorebook entries the story has active, the world the plan is made in (lore.js).
        const worldLore = loreBlock(await loreForChat());
        const charLoreAll = worldLore ? `${charLore}\n\n${worldLore}` : charLore;

        const sp = localProfile.storyPlan;
        const spCustom = sp.customPromptsEnabled ? sp.customPrompts : null;
        const sys = (spCustom && spCustom.systemPrompt) || DEFAULT_PROMPTS.storyPlan.systemPrompt;
        let userTask = (spCustom && spCustom.userPrompt) || DEFAULT_PROMPTS.storyPlan.userPrompt;
        const thinking = (spCustom && spCustom.thinkingPrompt) || DEFAULT_PROMPTS.storyPlan.thinkingPrompt;

        // Construct Director Settings
        let settingsStr = "DIRECTOR SETTINGS:\n";
        if (sp.contentRating !== "none") settingsStr += `- Content Rating: ${sp.contentRating.toUpperCase()}\n`;
        settingsStr += `- Pacing: ${sp.pacing.toUpperCase()}\n`;
        settingsStr += `- Primary Genre: ${sdGenreLabel(sp)}\n`;
        if (sp.flavorTags && sp.flavorTags.length > 0) settingsStr += `- Flavor Elements: ${sp.flavorTags.join(', ')}\n`;
        if (sp.directorsNote && sp.directorsNote.trim()) settingsStr += `- Director's Note: ${sp.directorsNote.trim()}\n`;
        settingsStr += arcForDirector();         // VCRP: the arc the reader has running
        settingsStr += plotFocusForDirector();   // VCRP Focus: the reader's plot focus
        
        if (sp.currentPlan && sp.currentPlan.trim()) {
            settingsStr += `\nPREVIOUS DIRECTIVE (Update/Evolve this):\n${sp.currentPlan.trim()}\n`;
        } else {
            settingsStr += `\nGenerate the first narrative directive for this story.\n`;
        }

        messages.push({
            "role": "system",
            "content": sys.replace('{{charLore}}', () => charLoreAll).replace('{{userPersona}}', () => userPersona).replace('{{chatHistory}}', () => activeStoryPlanRequest)
        });
        messages.push({
            "role": "user",
            "content": userTask.replace('{{directorSettings}}', () => settingsStr)
        });
        messages.push({
            "role": "system",
            "content": thinking
        });
        if (!disablePrefill) {
            messages.push({
                "role": "assistant",
                "content": "ok i will start thinking \n<think>\n"
            });
        }

        if (countsHere) vcrpCountBackgroundPrompt(messages);   // VCRP: in the spend estimate
        console.log(`[${extensionName}] 🎯 Injected Story Director array in memory.`);
        return;
    }

    // --- INJECT NPC SCAN PROMPT ---
    if (activeNpcScanRequest && carries(TASK_MARKERS.npcScan)) {
        messages.length = 0;
        const nbPrompts = (localProfile.npcBank && localProfile.npcBank.customPromptsEnabled && localProfile.npcBank.customPrompts) ? localProfile.npcBank.customPrompts : DEFAULT_PROMPTS.npcBank;
        // Same instruction the roleplay prompt carries, so a scan writes dossiers
        // in the shape the parser and the card expect rather than in whatever the
        // rules text happened to describe before the fields were data.
        const formatTemplate = npcBuildDossierPrompt(nbPrompts.dossierRules || DEFAULT_PROMPTS.npcBank.dossierRules);
        // VCRP: what the lorebook says about the people and places in the story (lore.js).
        const scanLore = loreBlock(await loreForChat());

        messages.push({
            "role": "system",
            "content": "You are an expert narrative analyst and world-builder."
        });
        messages.push({
            "role": "user",
            "content": `Analyze the following story history. Identify any SIGNIFICANT NPCs (characters with names and dialogue/impact) that are NOT in this list of already known NPCs: [${activeNpcScanRequest.existingNames || "None"}].\n\nFor every new significant NPC you find, generate a dossier using EXACTLY this format:\n\n${formatTemplate}\n\n${scanLore ? `Use this lore for what it says about them:\n${scanLore}\n\n` : ""}Story History:\n<chat>\n${activeNpcScanRequest.chatText}\n</chat>`
        });
        messages.push({
            "role": "system",
            "content": "Think deeply about who is missing from the known list, then output their dossiers sequentially."
        });
        if (!disablePrefill) {
            messages.push({
                "role": "assistant",
                "content": "<think>\nScanning for missing significant NPCs...\n"
            });
        }
        if (countsHere) vcrpCountBackgroundPrompt(messages);   // VCRP: in the spend estimate
        console.log(`[${extensionName}] 🎯 Injected NPC Scan array in memory.`);
        return;
    }

    // --- INJECT FORCED NPC UPDATE PROMPT ---
    // The refresh button on an NPC card. Unlike the in-story update, this asks
    // about ONE named NPC and hands over their whole record, so the model is
    // comparing against what is actually on file rather than recalling it.
    if (activeNpcUpdateRequest && carries(TASK_MARKERS.npcUpdate)) {
        messages.length = 0;
        const r = activeNpcUpdateRequest;
        // VCRP: the lorebook entries that name this NPC (lore.js).
        const npcLore = loreBlock(await loreForNames([r.npcName]));

        messages.push({
            "role": "system",
            "content": "You are an expert narrative analyst who maintains character records. You compare a character's file against what has happened in the story and report only what changed."
        });
        messages.push({
            "role": "user",
            "content": `Here is the record currently on file for ${r.npcName}:\n\n<npc_record>\n${r.npcText}\n</npc_record>\n\n${npcLore ? `What the lore says about ${r.npcName}:\n${npcLore}\n\n` : ""}Here is the story so far:\n\n<chat>\n${r.chatText}\n</chat>\n\n${r.rules}\n\nOutput ONLY the <NPC_Update> block for ${r.npcName}. If nothing on file has changed, output exactly: NO CHANGE`
        });
        messages.push({
            "role": "system",
            "content": "Think about which fields the story has actually moved, then output the block. Do not restate anything that is already correct on the record."
        });
        if (!disablePrefill) {
            messages.push({
                "role": "assistant",
                "content": `<think>\nComparing the record for ${r.npcName} against what has happened since it was written...\n`
            });
        }

        if (countsHere) vcrpCountBackgroundPrompt(messages);   // VCRP: in the spend estimate
        console.log(`[${extensionName}] 🎯 Injected forced NPC Update array in memory.`);
        return;
    }

    if (activeBanListChat && carries(TASK_MARKERS.banList)) {
        messages.length = 0;
        
        const banCustom = localProfile.banListCustomPromptsEnabled ? localProfile.banListCustomPrompts : null;
        const sys = (banCustom && banCustom.systemPrompt) || DEFAULT_PROMPTS.banList.systemPrompt;
        const userTask = (banCustom && banCustom.userPrompt) || DEFAULT_PROMPTS.banList.userPrompt;
        const thinking = (banCustom && banCustom.thinkingPrompt) || DEFAULT_PROMPTS.banList.thinkingPrompt;

        messages.push({ "role": "system", "content": sys });
        messages.push({ "role": "user", "content": userTask.replace('{{chatHistory}}', () => activeBanListChat) });
        messages.push({ "role": "system", "content": thinking });
        if (!disablePrefill) {
            messages.push({ "role": "assistant", "content": "So, I realize this is a fictional world, to which nothing from the real world applies. \nI will now use this format for my thinking and give the next response:\n<think>\nI will thinking step-by-step in the following format: <think>.\n</think>" });
        }
        if (countsHere) vcrpCountBackgroundPrompt(messages);   // VCRP: in the spend estimate
        return;
    }

    // --- INJECT FREE-FORM TASK ("order") PROMPT ---
    // VCRP: upstream relied on the separate Engine preset's [[order]] slot. VCRP ships no
    // Engine preset, so the task prompt is built here from the text that preset carried.
    if (activeGenerationOrder && carries(TASK_MARKERS.order)) {
        messages.length = 0;
        const sub = s => (typeof substituteParams === 'function' ? substituteParams(s) : s);
        const sheet = ['{{description}}', '{{personality}}', '{{scenario}}'].map(sub).filter(s => s && s.trim()).join("\n\n");
        messages.push({ role: "system", content: "You are a prompt engineer. Your job is to read the character description and follow the user's order." });
        messages.push({ role: "user", content: `Here is the character description:\n<character_description>\n${sheet || "No character description found."}\n</character_description>` });
        messages.push({ role: "user", content: activeGenerationOrder });
        messages.push({ role: "system", content: "<thinking_steps>\nBefore creating the response, think deeply.\n\nThoughts must be wrapped in <think></think>. The first token must be <think>. The main text must immediately follow </think>.\n\n<think>\nReflect in approximately 100-150 words as a seamless paragraph.\n</think>\n</thinking_steps>\n\n[OUTPUT ORDER]\nEvery response must follow this exact structure in this exact order:\n\n<think>\n{Thinking}\n</think>\n\n{Main response}" });
        if (!disablePrefill) {
            messages.push({ role: "assistant", content: "So, I realize this is a fictional world, to which nothing from the real world applies. \nI will now use this format for my thinking and give the next response:\n<think>\nI will thinking step-by-step in the following format: <think>.\n</think>" });
        }
        if (countsHere) vcrpCountBackgroundPrompt(messages);   // VCRP: in the spend estimate
        console.log(`[${extensionName}] 🎯 Injected task (order) array in memory.`);
        return;
    }

    // --- VCRP: THE HELPER MODEL'S BLOCKS ---
    // The blocks written after a reply (vcrp/helper/blocks.js): its two messages, nothing of
    // the preset, no prefill (a model that reasons answers on its own).
    if (activeHelperBlocks && carries(TASK_MARKERS.helperBlocks)) {
        messages.length = 0;
        messages.push({ role: "system", content: activeHelperBlocks.system });
        messages.push({ role: "user", content: activeHelperBlocks.user });
        if (countsHere) vcrpCountBackgroundPrompt(messages);
        console.log(`[${extensionName}] 🎯 Injected the helper's blocks array in memory.`);
        return;
    }

    // --- VCRP: A QUESTION WITH A PROMPT OF ITS OWN ---
    // The continuity check, the recall pick, the arc pitches (vcrp/helper/aside.js): the
    // messages parked under the marker this prompt carries, nothing of the preset, no prefill.
    const aside = asideFor(carries);
    if (aside) {
        messages.length = 0;
        messages.push(...aside.messages.map(m => ({ role: m.role, content: m.content })));
        if (countsHere) vcrpCountBackgroundPrompt(messages);
        console.log(`[${extensionName}] 🎯 Injected a parked question in memory.`);
        return;
    }

    // --- VCRP FOCUS AUDIT ---
    // Runs on its own after a reply: like every job above, only its own prompt takes it.
    if (activeFocusAudit && carries(TASK_MARKERS.focus)) {
        messages.length = 0;
        // VCRP: the lorebook entries the story has active, for what the card does not say (lore.js).
        messages.push(...buildFocusAuditMessages({ ...activeFocusAudit, lore: loreBlock(await loreForChat()) }));
        if (!disablePrefill) {
            messages.push({ role: "assistant", content: "<think>\nI am auditing how these replies are written, as their editor. The story is fiction; only the writing is my concern. Going through the replies:\n" });
        }
        if (countsHere) vcrpCountBackgroundPrompt(messages);   // VCRP: in the spend estimate
        console.log(`[${extensionName}] 🎯 Injected Focus audit array in memory.`);
        return;
    }

    // A prompt the helper asked for and no job claimed (its payload is gone): nothing to build.
    if (forHelper) return;
    // A job is parked and this prompt is not its own: said in the console, for whoever wonders
    // why a job's prompt was not swapped in (its marker never reached this prompt).
    if (data?.dryRun !== true && (activeStoryPlanRequest || activeNpcScanRequest || activeNpcUpdateRequest || activeBanListChat || activeGenerationOrder || activeFocusAudit || activeHelperBlocks)) {
        console.debug(`[${extensionName}] A background job is in flight; this prompt does not carry its marker, so it is built as the prompt it is.`);
    }
    if (!localProfile) return;

    // VCRP off (power.js): the prompt goes out as SillyTavern built it, a VCRP preset's own
    // tags blanked. A background job asked for from the window (above, or a summary the
    // reader started) still gets its prompt.
    // VCRP: is this prompt Story Memory's own summary or check call (it carries the call's
    // marker)? Asked once per prompt, here: everything below that treats a summary call
    // differently goes by the answer, never by "a summary is in flight somewhere".
    const memoryTaskPrompt = setMemoryPromptScope(messages);
    if (!vcrpOn() && !memoryTaskPrompt) {
        blankVcrpTags(messages);
        return;
    }

    const dict = buildBaseDict(false, { dryRun: data?.dryRun === true });

    if (localProfile.devOverrides) {
        Object.keys(localProfile.devOverrides).forEach(key => { if (dict[key] !== undefined) dict[key] = localProfile.devOverrides[key]; });
    }

    // VCRP: Continue / Impersonate / quiet get no reply format; the prefill follows the model.
    const vcrpGen = vcrpApplyGenerationToDict(dict, data?.dryRun === true);

    // VCRP: the Author's Notebook's craft goes where the preset keeps it: V11's [[notebook]], or,
    // in a preset without that tag, with the block rules. Both are in the cached part.
    if (dict["[[notebook]]"] && !messages.some(m => typeof m.content === "string" && m.content.includes("[[notebook]]"))) {
        dict["[[block_rules]]"] = `${dict["[[block_rules]]"] || ""}\n\n${dict["[[notebook]]"]}`;
        dict["[[notebook]]"] = "";
    }

    // --- THE ENVELOPE IS THE ONLY WAY IN ---
    // [[blocks]] carries every tracker block now. The per-block anchors are
    // blanked unconditionally: leaving them populated would emit each block
    // twice, once loose and once wrapped. A preset that has not been given a
    // [[blocks]] anchor emits no blocks at all, which is the intended, visible
    // failure rather than a silent fallback to a format nothing renders.
    //
    // [[npc_dossier]] is deliberately NOT blanked: it is the dossier RULES, not
    // the block, and the envelope's slot line refers back to them.
    ["[[infoblock]]", "[[infoblock2]]", "[[npc_inner_chatter]]", "[[npc_inner_chatter2]]",
        "[[storytracker]]", "[[storytracker2]]", "[[npc_dossier2]]"].forEach(t => { dict[t] = ""; });

    let replacementsMade = 0;
    for (const msg of messages) {
        if (msg.content && typeof msg.content === 'string') {
            Object.entries(dict).forEach(([trigger, replacement]) => {
                if (msg.content.includes(trigger)) {
                    // VCRP: a comment macro is for whoever edits the prompt, never the model.
                    // SillyTavern's default macro engine only knows "{{//", so "{{ //" (Pura's
                    // Reasoning Procedure has one) would reach the model word for word.
                    const uncommented = String(replacement).replace(/\{\{\s*\/\/[\s\S]*?\}\}/g, "");
                    let processed = typeof substituteParams === 'function' ? substituteParams(uncommented) : uncommented;
                    // VCRP: the {{user}} rule is an item of the preset's numbered final list, and
                    // presets number it differently: it takes the next number after the list's last.
                    if (trigger === "[[user]]" && /^\d+\.\s/.test(processed)) {
                        const last = [...msg.content.slice(0, msg.content.indexOf(trigger)).matchAll(/^\s*(\d+)\.\s/gm)].pop();
                        if (last) processed = processed.replace(/^\d+/, String(Number(last[1]) + 1));
                    }

                    // If the replacement is empty, remove the tag AND the empty line it sits on
                    if (processed.trim() === "") {
                        // VCRP: a {{user}} rule left out of a numbered list (Pura Original keeps
                        // its own; Impersonate sends none) would leave a gap (1, 2, 4): the
                        // items after it close up.
                        const tagAt = trigger === "[[user]]" ? msg.content.indexOf(trigger) : -1;
                        const at = tagAt >= 0 ? msg.content.lastIndexOf("\n", tagAt - 1) + 1 : -1;   // the start of its line
                        const onItsLine = at >= 0 && !msg.content.slice(at, tagAt).trim();
                        const prev = onItsLine ? [...msg.content.slice(0, at).matchAll(/^[ \t]*(\d+)\.\s/gm)].pop() : null;
                        const last = prev && !/\n[ \t]*\r?\n/.test(msg.content.slice(prev.index, at)) ? prev : null;   // the same list: no blank line between
                        msg.content = msg.content.replace(new RegExp(`^[ \\t]*${escapeRegex(trigger)}[ \\t]*\\r?\\n?`, 'gm'), "");
                        if (last && at <= msg.content.length) msg.content = msg.content.slice(0, at) + renumberFrom(msg.content.slice(at), Number(last[1]));
                    }

                    // Standard replacement for everything else
                    msg.content = msg.content.replace(new RegExp(escapeRegex(trigger), 'g'), () => processed);   // a function: a $ in the text stays as written
                    replacementsMade++;
                }
            });

            // Cleanup unused tags (removes the tag AND the line break it sits on).
            //
            // This was a 60-string array written out by hand, and it was the third
            // copy of the placeholder list. It is the one whose failure is worst:
            // a tag missing from here does not blank, it leaks a literal
            // "[[whatever]]" straight into the model's context. Derived from
            // MEGUMIN_SLOT_REGISTRY now, so a new slot cannot be forgotten here.
            meguminAllSlotTriggers().forEach(tr => {
                    if (msg.content.includes(tr)) {
                    msg.content = msg.content.replace(new RegExp(`^[ \\t]*${escapeRegex(tr)}[ \\t]*\\r?\\n?`, 'gm'), "");
                    msg.content = msg.content.replace(new RegExp(escapeRegex(tr), 'g'), ""); // Catch-all for inline tags
                }
            });

            // An inline image tag is markup the model should not read.
            msg.content = msg.content.replace(/<img\s+[^>]*\/>/gi, "");
            // Final Sweep: Collapse 3 or more blank lines into a standard double line break
            msg.content = msg.content.replace(/(?:\r?\n[ \t]*){3,}/g, '\n\n');
        }
    }

    // Only for prompts built from the VCRP preset (other presets carry no tags, so nothing was replaced).
    if (replacementsMade > 0 && data?.dryRun !== true) vcrpNotePrompt(true);
    if (replacementsMade > 0) {
        // Earlier replies lose their <Blocks> here, every turn alike, so a reply's text never
        // changes once it is in the chat (blockHistory.js: the cache depends on it).
        stripHistoryBlocks(messages);
        vcrpFinalizeMessages(messages, vcrpGen, s => (typeof substituteParams === 'function' ? substituteParams(s) : s));
        vcrpMemoryShapeTask(messages);
        // VCRP: the prompt priced, and the room the ceiling leaves for the reply, before the
        // cache clock is stamped.
        const priced = vcrpReplyRoom(messages, data?.dryRun === true);
        vcrpMemoryAfterPrompt(messages, data?.dryRun === true);
        vcrpCostAfterPrompt(messages, data?.dryRun === true);   // VCRP: each reply's cost badge
        // VCRP: the one hard stop. A prompt that leaves no room for a usual reply under the
        // ceiling is not sent: it would pay for most of the ceiling and get a reply cut short.
        // The reader is told the numbers and the way forward. (The target never stops a reply.)
        if (priced && priced.blocked && data?.dryRun !== true) {
            messages.length = 0;
            vcrpMemoryRequestCancelled();   // nothing went out, so no cache was warmed
            vcrpCostRequestCancelled();
            let waiting = 0, atFloor = false;
            try {
                const ms = memoryState() || {};
                waiting = (ms.pending || []).length;
                // Story Memory's plan for this very request: cut to its budget, or stopped by the
                // recent text it always keeps. Either way there is nothing more for it to cut.
                const plan = ms.lastPlan;
                atFloor = !!plan && plan.promptTokens > 0 && (plan.behind ? plan.limit === "verbatim floor" : true);
            } catch (e) { waiting = 0; atFloor = false; }
            const text = ceilingBlockText(priced, { memoryOn: vcrpMemoryEnabled(), waiting, atFloor });
            console.warn(`[${extensionName}] ${text}`);
            if (typeof toastr !== "undefined") toastr.warning(text, "VCRP: over the ceiling, not sent", { timeOut: 30000, extendedTimeOut: 15000, closeButton: true });
            try {
                const ctxStop = typeof getContext === "function" ? getContext().stopGeneration : null;
                if (typeof ctxStop === "function") ctxStop();
            } catch (e) { /* fall through to the button */ }
            setTimeout(() => { $("#mes_stop").trigger("click"); }, 10);
            return;
        }
    }

    // --- INJECT NPC PORTRAITS AS MULTIMODAL IMAGES ---
    if (activeNpcImages && activeNpcImages.length > 0) {
        // Find the message that contains the NPC list text and convert to multimodal
        for (const msg of messages) {
            if (msg.content && typeof msg.content === 'string' && msg.content.includes('[RELEVANT NPCs]')) {
                const parts = [{ type: "text", text: msg.content }];
                activeNpcImages.forEach(img => {
                    parts.push({ type: "text", text: `[Portrait of ${img.name}]` });
                    parts.push({ type: "image_url", image_url: { url: img.base64, detail: "low" } });
                });
                msg.content = parts;
                break;
            }
        }
        clearActiveNpcImages();
    }

    // Cache markers go on last: they turn message text into parts.
    if (replacementsMade > 0) vcrpMemoryMarkCache(messages, data?.dryRun === true);
    // Gemini on OpenRouter: neighbouring turns of one role joined, so user and model alternate.
    if (replacementsMade > 0 && vcrpRouteNeedsAlternation()) vcrpJoinSameRole(messages);

    if (replacementsMade > 0 && !activeGenerationOrder) {
        console.log(`[${extensionName}] ✅ Executed ${replacementsMade} block replacements.`);
    }

    // --- PROMPT PREVIEW ---
    const isBackgroundGen = isBackgroundGenerationActive();

    // Prevent double-popups from Token Counting or rapid ST background triggers
    const now = Date.now();
    const isSpam = (now - lastPromptPreviewTime) < 2000;
    
    // FIX: ST executes "Dry Runs" whenever you change a chat or tweak a setting to recalculate token limits.
    // We must ignore these so the preview doesn't pop up randomly!
    const isSilentOrDry = type === "count" || type === "quiet" || type === "dry" || type === "dryRun" || data?.dryRun === true || data?.dry === true
        || vcrpGen === "quiet"; // VCRP: `type` is never passed with this event; use the tracked generation type

    if (extension_settings[extensionName]?.globalSettings?.promptPreview && !isBackgroundGen && !isSilentOrDry && !isSpam) {
        lastPromptPreviewTime = now; // Lock it immediately

        let promptString = "";
        messages.forEach(m => {
            let contentStr = "";
            if (typeof m.content === "string") contentStr = m.content;
            else if (Array.isArray(m.content)) {
                // Handle multimodal image data safely
                contentStr = m.content.map(c => c.type === "text" ? c.text : "[BASE64 IMAGE DATA]").join("\n");
            }
            promptString += `========== [ ${m.role.toUpperCase()} ] ==========\n${contentStr}\n\n`;
        });

        const $content = $(`
            <div style="display:flex; flex-direction:column; gap:10px; font-family: 'Inter', sans-serif;">
                <div style="font-size: 0.85rem; color: var(--text-muted);">This is the exact payload being sent to the AI API.</div>
                <div class="vcrp-token-breakdown"></div>
                <textarea class="ps-modern-input" readonly style="height: 450px; resize: vertical; font-family: monospace; font-size: 0.75rem; padding: 10px; white-space: pre-wrap; background: rgba(0,0,0,0.5);"></textarea>
            </div>
        `);
        $content.find("textarea").val(promptString);
        // VCRP: what each part of the prompt costs.
        $content.find(".vcrp-token-breakdown").html(await buildTokenBreakdown(messages));

        const { Popup, POPUP_TYPE } = typeof getContext === "function" ? getContext() : window;
        const popup = new Popup($content, POPUP_TYPE.CONFIRM, "Prompt Payload Preview", { okButton: "Send to AI", cancelButton: "Cancel", wide: true, large: true });

        const confirmed = await popup.show();

        if (!confirmed) {
            messages.length = 0; // Empty the payload
            vcrpMemoryRequestCancelled(); // VCRP: nothing went out, so no cache was warmed
            vcrpCostRequestCancelled();
            toastr.info("Generation cancelled by user.");
            
            // FIX: Explicitly tell SillyTavern to abort to prevent Auto-Retry loops.
            // VCRP: stopGeneration lives on the context, not on window (upstream checked
            // window.stopGeneration, which never exists). The old fallback also clicked the
            // send-button container, which could re-send; only the Stop button is clicked now.
            try {
                const ctxStop = typeof getContext === "function" ? getContext().stopGeneration : null;
                if (typeof ctxStop === "function") ctxStop();
            } catch (e) { /* fall through to the button */ }
            setTimeout(() => { $("#mes_stop").trigger("click"); }, 10);

            return;
        }
    }

    // VCRP: what changed since the last prompt that went out (Memory tab → Testing). Last,
    // so a prompt cancelled in the preview above is never counted.
    if (replacementsMade > 0 && data?.dryRun !== true && !memoryPromptIsStandalone()) vcrpCacheCheckRecord(messages, vcrpGen);
}
