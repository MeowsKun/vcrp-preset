// ────────────────────────────────────────────────────────────────────────────
// Assembling the placeholder dictionary the preset is filled from.
//
// The top of the graph: it reads from every feature — blocks, story config,
// NPC, memory — and nothing reads from it except the injector and the token
// counter. That is why it moved last rather than first: extracting it early
// would have made it import from index.js instead of from the features.
// ────────────────────────────────────────────────────────────────────────────

import { getContext, extension_settings, substituteParams } from "../st.js";
import { extensionName } from "../core/constants.js";
import { localProfile } from "../core/state.js";
import { isModernEngine, isCoWriterEngine, isMeguminEngine, isPuraEngine, puraVariant, isV10Engine, isV11Engine } from "../core/engines.js";
import { meguminStyleRule, meguminAddonText, meguminPlanTemplate } from "./meguminOriginal.js";
import { MEGUMIN_ENHANCED_DIALOGUE, MEGUMIN_ONOMATO_STYLING, MEGUMIN_V11, MEGUMIN_V11_CONFIG } from "../../data/megumin.js";
import { v11Frame, applyMeguminV11Sections, applyMeguminV11Reminder, storySettingsSection, languageLine } from "./meguminV11.js";
import { usesCaretWords } from "./caretWords.js";
import { V11_ADAPTED_STYLE_LEADS } from "../../data/modes/v11Adapted.js";
import { previousBlocksNote } from "../vcrp/blockHistory.js";
import { helperRoutedIdSet } from "../vcrp/helper/routes.js";
import { helperStateNote } from "../vcrp/helper/blocks.js";
import { notebookCraft, worldHidesSecrets, stripWorldSecrets, notebookOn } from "../vcrp/notebook/index.js";
import { castMemoryNote } from "../vcrp/castMemory.js";
import { knownNamesBlock, npcsInScene } from "../vcrp/scene.js";
import { pushActiveNpcImage, clearActiveNpcImages, activeBlockRepair } from "../core/activeRequests.js";
import { DEFAULT_PROMPTS } from "../prompts/index.js";
import { hardcodedLogic } from "../../data/database.js";
import { isThinkingCap } from "../../data/cot/index.js";
import { applyEnhancedDialogue } from "../../data/modes/v10.js";
import { buildBlocksEnvelope, meguminActiveBlocks, puraSheetsInStack } from "../features/blocks/registry.js";
import { puraBlockRules } from "../features/blocks/puraBlocks.js";
import { buildConfigBlock, configLines } from "../features/storyconfig/config.js";
import { npcBuildTextFromData } from "../features/npc/data.js";
import { npcBuildDossierPrompt, npcBuildUpdatePrompt } from "../features/npc/fields.js";
import { memGetCachedKeywords } from "../core/keywords.js";
import { meguminOverridableSlots, meguminSlotIsLive, meguminModuleTrigger } from "../../data/slots.js";
import { resolveSlot } from "../core/sharedFragments.js";
import { buildKnowledgebase, presetCarriesAlwaysSlot } from "../vcrp/knowledgebase.js";
import { canonBlock } from "../vcrp/canon.js";
import { buildAnimeMode } from "../vcrp/anime.js";
import { vcrpMemoryEnabled, vcrpMemoryBlock, vcrpMemoryRecall, previewRecall } from "../vcrp/memory/index.js";
import { vcrpFocusBlock, vcrpPlotFocusBlock } from "../vcrp/focus/index.js";
import { applyPuraEngine, PURA_ADAPTED_CONFIG } from "../vcrp/pura/index.js";
import { colorLockNote } from "../vcrp/dialogueColors.js";
import { vcrpGenerationKind, vcrpIsDryRun } from "../vcrp/generation.js";
import { threadsNudge } from "../vcrp/threads.js";
import { arcBlock } from "../vcrp/arc.js";

// VCRP: one part of the prompt that is read from the chat (the Canon sheet, the voices, the open
// ends, the arc). Whatever goes wrong reading it, the reply goes out without that part: thrown
// from here, the error would stop the whole prompt being filled in, and the request would go
// out as raw tags.
function vcrpPart(what, build) {
    try { return String(build() || ""); } catch (e) {
        console.error(`[VCRP] ${what} could not be read for this prompt; the reply goes on without it.`, e);
        return "";
    }
}

// VCRP: whether the loaded preset has a place for a tag (one imported before the tag has none).
function presetCarries(tag) {
    try {
        const cc = ((typeof getContext === "function" && getContext()) || {}).chatCompletionSettings || {};
        return (cc.prompts || []).some(p => p && typeof p.content === "string" && p.content.includes(tag));
    } catch { return false; }
}

export function buildBaseDict(isTokenCount = false, { dryRun = false } = {}) {
    const dict = {};
    if (!localProfile) return dict;

    const allAvailableModes = [...hardcodedLogic.modes, ...(extension_settings[extensionName].customModes || [])];
    const activeEngine = allAvailableModes.find(m => m.id === localProfile.mode);
    const isModern = isModernEngine(activeEngine);
    // A Megumin Original engine takes Megumin's own wording of every shared text
    // below (styles, add-ons, Story Config, Enhanced Dialogue, Story Director).
    const megumin = isMeguminEngine(activeEngine);
    // Megumin Suite V11's engines take its own Story Config wording, and the V11 Тайна ones
    // its words around the turn (src/engine/meguminV11.js): "v11" or undefined.
    const meguminV11 = megumin && isV11Engine(activeEngine);
    const frame = v11Frame(activeEngine);

    // 1. GLOBAL DEFAULTS (Language, Pronouns)
    const targetLang = (localProfile.userLanguage && localProfile.userLanguage.trim() !== "")
        ? localProfile.userLanguage.toUpperCase()
        : "ENGLISH";
    // V11 Тайна: its own line, after a blank one (the preset has one newline there).
    dict["[[Language]]"] = frame
        ? "\n" + languageLine(targetLang)
        : `[LANGUAGE RULE]\nALL OUTPUT EXCEPT THINKING MUST BE IN ${targetLang} ONLY.`;

    if (localProfile.userPronouns === "male") dict["[[pronouns]]"] = `{{user}} is male. Always portray and address him as such.`;
    else if (localProfile.userPronouns === "female") dict["[[pronouns]]"] = `{{user}} is female. Always portray and address her as such.`;

    // Story Config (<config> block). Empty when the config is off or every field is on Default.
    // VCRP: Pura Director · Adapted hands its tense to Story Config; left on default, Pura's own.
    // Megumin Suite V11's engines: its wording; V11 Тайна's: its <story_settings>, then <repetition>.
    const configOpts = { original: meguminV11 ? MEGUMIN_V11_CONFIG : megumin, fallback: puraVariant(activeEngine) === "adapted" ? PURA_ADAPTED_CONFIG : null };
    dict["[[config]]"] = frame
        ? storySettingsSection(configLines(localProfile.storyConfig, configOpts), activeEngine.repetition)
        : buildConfigBlock(localProfile.storyConfig, configOpts);

    // 2. STANDARD STAGE SELECTIONS (Stage 2, 4, 5, 6)

    // The writing style (POV lives in the Story Config block): Megumin's own wording of a
    // shipped style while a Megumin Original engine is active.
    if (localProfile.aiRule) {
        dict["[[aiprompt]]"] = megumin ? meguminStyleRule(localProfile.activeStyleId, localProfile.aiRule) : localProfile.aiRule;
    }    localProfile.addons.forEach(aId => {
        const item = hardcodedLogic.addons.find(a => a.id === aId);
        if (item) dict[item.trigger] = megumin ? meguminAddonText(item.id, item.content) : item.content;
    });
    // VCRP: the colors each character already has, so they stay the same reply to reply (and
    // the speaker's name in each tag, which Megumin's own wording of the add-on leaves out).
    if (dict["[[COLOR]]"]) dict["[[COLOR]]"] += colorLockNote(dict["[[COLOR]]"]);


    // Stage 5 Defaults (Format Blocks)
    localProfile.blocks.forEach(bId => {
        if (bId === "summary") return;
        // The UI handles the warning, so we allow the injection anyway:
        // if (bId === "info" && localProfile.blocks.includes("mvu")) return;

        const item = hardcodedLogic.blocks.find(b => b.id === bId);
        if (item) dict[item.trigger] = item.content;
    });

    // Stage 6 Defaults (CoT Framework & Language)
    const modData = hardcodedLogic.models.find(m => m.id === localProfile.model);
    if (localProfile.cotEnabled !== false && modData) {
        dict["[[COT]]"] = modData.content;
        if (modData.prefill) dict["[[prefill]]"] = modData.prefill;
    } else {
        dict["[[COT]]"] = "";
        dict["[[prefill]]"] = "";
    }

    if (localProfile.dnRatio && localProfile.dnRatio.enabled) {
        const d = localProfile.dnRatio.dialogue;
        const n = 100 - d;
        dict["[[DNRATIO]]"] = `- Ratio: Maintain a balance of ${d}% Dialogue and ${n}% Narration.`;
    } else {
        dict["[[DNRATIO]]"] = "";
    }

    // The onomatopoeia rule as shipped: V11's preset words it its own way unless it was edited.
    let onomatoShipped = "";
    if (localProfile.onomatopoeia && localProfile.onomatopoeia.enabled) {
        let onoRule = `- Narration must utilize onomatopoeia. Use precise, context-specific phonetic representations for physical interactions (e.g., the click of a latch, the thud of a heavy object, the soughing of wind) rather than abstract descriptions of sound.`;
        if (localProfile.onomatopoeia.useStyling && megumin) {
            onoRule += MEGUMIN_ONOMATO_STYLING;
        } else if (localProfile.onomatopoeia.useStyling) {
            onoRule += `\nAll onomatopoeic words must be animated and colored using HTML tags and inline CSS. The selected style tag and color must objectively correspond to the physical nature or movement of the sound produced; for example, a repetitive friction sound such as "shush-shush" must utilize a sliding animation tag to represent the physical action.`;
        }
        onomatoShipped = onoRule;
        dict["[[onomato]]"] = onoRule;
    } else {
        dict["[[onomato]]"] = "";
    }

    // 3. ENGINE OVERRIDES (The "Superior" Layer)
    // This part runs last so it can overwrite standard Stage choices

    if (activeEngine) {
        // Map p1-p6
        //
        // Enhanced Dialogue is applied here rather than at the engine definition,
        // because this is the one place the engine's prompt text is read — the
        // token counter comes through the same function, so the count and the
        // prompt can never disagree about which dialogue section is in play.
        //
        // The swap is keyed on the engine's own id, so a clone gets its own
        // setting rather than inheriting the original's, and it is a no-op on any
        // engine whose prompts carry no <dialogue> tag.
        // VCRP: V10's engines only, as the cards offer it. Megumin Suite V11's engines carry a
        // <dialogue> section of their own (the Writers' Room's is its dialogue writer's whole
        // part), and the flag would swap it for V10's rules.
        const enhanced = Boolean(isV10Engine(activeEngine) && localProfile.enhancedDialogue
            && localProfile.enhancedDialogue[activeEngine.id]);
        for (let i = 1; i <= 6; i++) {
            let val = activeEngine[`p${i}`] || "";
            if (enhanced) val = applyEnhancedDialogue(val, megumin ? MEGUMIN_ENHANCED_DIALOGUE : undefined);
            dict[`[[prompt${i}]]`] = val;
            dict[`[prompt${i}]`] = val;
        }

        // [[user]] -- the rule telling the model to keep its hands off {{user}}.
        //
        // Written here rather than by the add-on loop because it is not an add-on:
        // there is no switch for it, it applies to every engine except the
        // Co-writer variants, and those are precisely the engines built to write
        // {{user}}. Sending it to a Co-writer would have one prompt argue with
        // itself, so the slot is blanked instead of skipped -- an unwritten tag
        // would survive as a literal "[[user]]" if the leak guard ever missed it.
        //
        // It sits immediately above the override pass so a Dev Mode edit of the
        // shared fragment still wins, exactly like every other shared slot.
        //
        // VCRP: V11's wording (Megumin Suite V11), which also asks the reply to show what
        // {{user}} reached for, on VCRP's engines and V11. The V10 Megumin Originals keep
        // the line they shipped with. Its number is the list's next (injection.js), so the
        // same line fits VCRP's preset ("3."), Megumin's ("3.") and V11's ("5.").
        dict["[[user]]"] = isCoWriterEngine(activeEngine)
            ? ""
            : isMeguminEngine(activeEngine) && !isV11Engine(activeEngine)
                ? "3. NEVER write {{user}}'s actions, speech, thoughts, or feelings."
                : MEGUMIN_V11.userRule;

        // Slot overrides, driven by MEGUMIN_SLOT_REGISTRY.
        //
        // This used to be a hand-written overrides[] array duplicating the list
        // of editor boxes in devmode.js. Every placeholder now declares itself
        // once in data/slots.js, including the condition that gates it, so the
        // editor and the engine cannot disagree about which slots exist or when
        // they apply.
        //
        // Resolution is engine → shared → built-in (see core/sharedFragments).
        // "built-in" is deliberately NOT written back: the code above already
        // put the shipped default in the dictionary, and rewriting it here
        // would change nothing except add a second place for it to go wrong.
        meguminOverridableSlots().forEach(slot => {
            if (!meguminSlotIsLive(slot, localProfile)) return;
            const { value, source } = resolveSlot(slot, activeEngine);
            if (source === "builtin") return;
            dict[slot.trigger] = value;
        });


        // Custom Toggles Appender
        //
        // The target used to be rebuilt here as "[[prompt" + n + "]]", which is
        // why modules could only ever attach to p3/p5/p6. meguminModuleTrigger
        // owns that spelling now and accepts a full trigger, so a module can
        // hang off any slot in the document while old engines storing "p3"
        // keep resolving exactly as before.
        if (activeEngine.customToggles) {
            activeEngine.customToggles.forEach(ct => {
                if (!localProfile.toggles[ct.id]) return;
                const targetKey = meguminModuleTrigger(ct.attachPoint);
                if (targetKey && dict[targetKey] !== undefined) {
                    dict[targetKey] += `\n\n${ct.content}`;
                }
            });
        }

        // V10 and V11: the writing style goes into the engine's own text.
        if (isModern) {
            // 1. Inject [[aiprompt]] directly into the engine prompts (like p6) where the tag exists
            // V11 Тайна's text always names its narrator ("You narrate as"): V11 Default when no style is picked.
            const aiPromptVal = dict["[[aiprompt]]"] || (frame ? MEGUMIN_V11.styleRule : "") || "";
            // V11's Adapted engines: a style other than V11's own gets a lead-in of its own, and
            // wins over V11's narration section (data/modes/v11Adapted.js).
            const v11Style = [MEGUMIN_V11.styleRule, MEGUMIN_V11.insideRule].some(r => String(r || "").replace(/\s+/g, " ").trim() === aiPromptVal.replace(/\s+/g, " ").trim());
            if (activeEngine.adapted && !v11Style) {
                for (let i = 1; i <= 6; i++) {
                    for (const [lead, own] of V11_ADAPTED_STYLE_LEADS) {
                        if (dict[`[[prompt${i}]]`]) dict[`[[prompt${i}]]`] = dict[`[[prompt${i}]]`].split(lead).join(own);
                    }
                }
            }
            for (let i = 1; i <= 6; i++) {
                if (dict[`[[prompt${i}]]`] && dict[`[[prompt${i}]]`].includes("[[aiprompt]]")) {
                    dict[`[[prompt${i}]]`] = dict[`[[prompt${i}]]`].split("[[aiprompt]]").join(aiPromptVal);
                }
            }
            // 2. Wipe [[aiprompt]] from the dictionary so it gets erased from the main ST Preset!
            dict["[[aiprompt]]"] = "";
        }
    }

    // VCRP: a Pura Director engine writes its own main prompt and its two tags, and stands
    // the modules it overlaps aside. Before the CoT steps below, which it does not use.
    // A measure (a token count, a preview, a dry run) shows the normal reply and keeps nothing:
    // no rolls recorded, no one-shot direction used up.
    const measure = isTokenCount || dryRun || vcrpIsDryRun();
    applyPuraEngine(dict, activeEngine, measure ? "reply" : vcrpGenerationKind(), { record: !measure });

    // NEW: Inject Thinking Effort to the absolute top of whatever [[COT]] is currently active
    // Not for a Thinking Cap (Megumin Suite V11): it sets its own length, and a word count
    // makes the models it is for count and redraft.
    let effort = localProfile.thinkEffort || "unspecified";
    const thinkingCap = isThinkingCap(localProfile.model);
    if (effort !== "unspecified" && dict["[[COT]]"] && !thinkingCap) {
        let words = effort === "custom" ? (localProfile.customThinkEffort || "100") : effort;
        dict["[[COT]]"] = `Your Thinking must not be more than ${words} words.\n\n` + dict["[[COT]]"];
    }

    // VCRP: Knowledgebase and Anime mode. Each adds its block, plus a one-sentence
    // reminder to the CoT (a sentence, not a checklist: the V10 CoTs forbid checklists).
    const vcrpKb = buildKnowledgebase(localProfile);
    const vcrpAnime = buildAnimeMode(localProfile);
    dict["[[knowledgebase]]"] = vcrpKb.block;
    dict["[[knowledgebase_always]]"] = vcrpKb.alwaysBlock;   // before the chat: cached
    // VCRP: the Canon sheet (canon.js) rides with the always-on entries, in the cached part of
    // the prompt; on a preset from before that slot, after the chat with the rest, every turn.
    const vcrpCanon = vcrpPart("the Canon sheet", () => canonBlock());
    if (vcrpCanon) {
        if (presetCarriesAlwaysSlot()) dict["[[knowledgebase_always]]"] = [dict["[[knowledgebase_always]]"], vcrpCanon].filter(Boolean).join("\n\n");
        else dict["[[knowledgebase]]"] = [vcrpCanon, dict["[[knowledgebase]]"]].filter(Boolean).join("\n\n");
    }
    dict["[[ANIMEMODE]]"] = vcrpAnime.block;
    if (dict["[[COT]]"]) {
        [vcrpKb.cotNote, vcrpAnime.cotNote].filter(Boolean).forEach(note => { dict["[[COT]]"] += `\n\n${note}`; });
    }

    // [[THINK]] macro.
    //
    // [[COT]] never travels under its own tag. The reasoning script is wrapped
    // in think tags and delivered inside [[THINK]], which is the tag the preset
    // actually carries; [[COT]] is then blanked so it is not sent twice.
    //
    // The wrapper is the Thinking Tags add-on and {Thinking} marks where the
    // script goes. This used to be two hardcoded template strings, which meant
    // an edited wrapper was silently discarded: the override pass runs far
    // above, and this line overwrote whatever it had put there. The add-on
    // could be edited and saved and never did anything.
    if (localProfile.cotEnabled !== false && dict["[[COT]]"]) {
        const defaultWrapper = "<think>\n{Thinking}\n</think>";

        let wrapper = (dict["[[THINK]]"] && dict["[[THINK]]"].trim() !== "")
            ? dict["[[THINK]]"]
            : defaultWrapper;

        // A wrapper edited down to just the tags still has to receive the
        // script. Appending is better than dropping it on the floor, which
        // would look exactly like the CoT setting having no effect.
        if (!wrapper.includes("{Thinking}")) wrapper += "\n{Thinking}";

        // Said outright, because a model that cannot be prefilled only ever sees the
        // block sitting in the rules and has to guess that it should write its own.
        // Lives here, not in the preset, so it goes wherever the block goes: a
        // Continue or Impersonate drops [[THINK]] and must not be told to think.
        dict["[[THINK]]"] = "Open every reply with your own <think> block: work through what follows for this scene, close it with </think>, then write the reply.\n"
            + wrapper.split("{Thinking}").join(dict["[[COT]]"]);
        dict["[[COT]]"] = "";
    } else if (localProfile.cotEnabled !== false && isPuraEngine(activeEngine)) {
        // VCRP: a Pura engine has no CoT script, but thinks in the same <think> block as
        // every engine. On a model that cannot be prefilled (Claude 4.6+), nothing else made
        // it think in tags: its reasoning landed in the reply itself, outside the Thinking box
        // and never stripped from the history. Pura's Reasoning help, when picked, is what it
        // works through (sent after the newest message, in [[pura_late]]). The Thinking length
        // and the knowledgebase and Anime mode reminders apply as they do to the CoT.
        const cap = effort !== "unspecified" ? `Your Thinking must not be more than ${effort === "custom" ? (localProfile.customThinkEffort || "100") : effort} words.` : "";
        dict["[[THINK]]"] = ["Open every reply with your own <think> block: think the scene through, close it with </think>, then write the reply.", cap, vcrpKb.cotNote, vcrpAnime.cotNote]
            .filter(Boolean).join("\n");
    } else {
        dict["[[THINK]]"] = "";
    }

    // Story Planner Injection
    if (localProfile.storyPlan && localProfile.storyPlan.enabled) {
        const planText = localProfile.storyPlan.currentPlan;
        const spCustom = localProfile.storyPlan.customPromptsEnabled ? localProfile.storyPlan.customPrompts : null;
        let finalInjection = "";
        
        if (localProfile.storyPlan.unrestrictedContent) {
            const unresBlock = (spCustom && spCustom.unrestrictedBlock) || DEFAULT_PROMPTS.storyPlan.unrestrictedBlock;
            finalInjection += unresBlock + "\n\n";
        }

        // Megumin's wording of the shipped templates on an original engine; a custom one always wins.
        const shippedPlan = key => megumin
            ? meguminPlanTemplate(key, DEFAULT_PROMPTS.storyPlan[key])
            : DEFAULT_PROMPTS.storyPlan[key];
        if (planText && planText.trim() !== "") {
            const template = (spCustom && spCustom.injectionTemplate) || shippedPlan("injectionTemplate");
            finalInjection += template.replace('{{planText}}', () => planText);
        }

        dict["[[storyplan]]"] = finalInjection.trim();

        // The refined tracker block you asked for
        const trackerTemplate = (spCustom && spCustom.trackerTemplate) || shippedPlan("trackerTemplate");
        dict["[[storytracker]]"] = trackerTemplate;
    } else {
        dict["[[storyplan]]"] = "";
        dict["[[storytracker]]"] = "";
    }

    // 4. FINAL INJECTIONS (Banlist & Image Gen)
    if (localProfile.banList && localProfile.banList.length > 0) {
        const banStr = localProfile.banList.map(b => `- ${b}`).join("\n");
        const banCustom = localProfile.banListCustomPromptsEnabled ? localProfile.banListCustomPrompts : null;
        // V11 Тайна: no old-style heading inside its <banlist>, unless you wrote your own.
        const template = (banCustom && banCustom.injectionTemplate) || (frame ? MEGUMIN_V11.banAdditions : DEFAULT_PROMPTS.banList.injectionTemplate);
        dict["[[banlist]]"] = template.replace('{{banItems}}', () => banStr);
    } else {
        dict["[[banlist]]"] = "";
    }

    // VCRP Focus: the correction in use, the voices and the every-reply findings, in the per-turn
    // rules (after the chat, so the cache never sees it); then the thread ledger's reminder of
    // open ends the story has left hanging, on the replies it falls due (vcrp/threads.js).
    dict["[[focus]]"] = [vcrpPart("Focus and the voices", () => vcrpFocusBlock()), vcrpPart("the open ends' reminder", () => threadsNudge(measure ? "reply" : vcrpGenerationKind()))].filter(Boolean).join("\n\n");
    // Last in the prompt (after the newest message, outside the cache): the running arc
    // (vcrp/arc.js), then the plot focus, the one thing to revolve around inside it.
    dict["[[plotfocus]]"] = vcrpPart("the arc", () => arcBlock()) + vcrpPart("the plot focus", () => vcrpPlotFocusBlock());

    if (dict["[[cyoa]]"]) dict["[[cyoa2]]"] = "[CYOA block here]"; else dict["[[cyoa2]]"] = "";
    if (dict["[[infoblock]]"]) dict["[[infoblock2]]"] = "[World state block here]"; else dict["[[infoblock2]]"] = "";
    if (dict["[[storytracker]]"]) dict["[[storytracker2]]"] = "[Story tracker here]"; else dict["[[storytracker2]]"] = "";
    if (dict["[[npc_inner_chatter]]"]) dict["[[npc_inner_chatter2]]"] = "[Npc inner chatter here]"; else dict["[[npc_inner_chatter2]]"] = "";

    // Resolve early-evaluated tokens inside all other strings to prevent them from being missed and then cleaned up
    const earlyTokens = ["[[Language]]", "[[pronouns]]", "[[DNRATIO]]"];
    earlyTokens.forEach(et => {
        if (dict[et] !== undefined) {
            const val = dict[et];
            Object.keys(dict).forEach(k => {
                if (k !== et && typeof dict[k] === 'string' && dict[k].includes(et)) {
                    dict[k] = dict[k].split(et).join(val);
                }
            });
        }
    });
    // An engine that places [[pronouns]] in its own text (V11 Тайна, inside <reader>) has it
    // filled there, just above; the preset's own copy stays empty.
    if (activeEngine && [1, 2, 3, 4, 5, 6].some(i => String(activeEngine[`p${i}`] || "").includes("[[pronouns]]"))) {
        dict["[[pronouns]]"] = "";
    }

    // --- COMPACT WORLD STATE LOGIC ---
    if (localProfile.blocks.includes("info") && dict["[[infoblock]]"] && localProfile.worldState && localProfile.worldState.compactEnabled) {
        const context = typeof getContext === "function" ? getContext() : null;
        if (context && context.chat) {
            // Count how many AI messages exist so far
            const aiMsgCount = context.chat.filter(m => !m.is_user && !m.is_system).length;
            const freq = localProfile.worldState.fullFreq || 5;
            
            // If checking tokens for the UI, OR if the upcoming reply is NOT a multiple of the full frequency
            if (isTokenCount || (aiMsgCount + 1) % freq !== 0) {
                dict["[[infoblock]]"] = `Omit deep lore, unresolved threads, and off-screen tracking. Focus ONLY on immediate physical presence:\n<World_State>\n**Time & Loc:** [Time] at [Location]\n**PC:** [Brief visible clothing] | [Current posture/position]\n**NPCs Present:**\n* [Name]: [Brief visible clothing] | [Posture/position]\n</World_State>`;
            }
        }
    }

    // --- PER-BLOCK HEADERS ---
    // The envelope carries its own header, once, above everything. These lines
    // were written into the individual templates back when each block had to
    // introduce itself, and inside the envelope they are noise.
    ["[[infoblock]]", "[[npc_inner_chatter]]", "[[cyoa]]", "[[storytracker]]"].forEach(block => {
        if (dict[block] && dict[block].trim() !== "") {
            dict[block] = dict[block].replace(/# at the very end of the response put this block:\s*/gi, "");
        }
    });

    // --- 5. STORY MEMORY ---
    // Empty unless Story Memory is on, so the tag vanishes cleanly; its text changes only at a cut.
    dict["[[long-Memory]]"] = vcrpMemoryEnabled() ? vcrpMemoryBlock() : "";
    // Old chapters the scene touches. After the chat, so it may change every turn.
    // A token count (the tabs' counters) sees the same text but records nothing.
    dict["[[story_recall]]"] = !vcrpMemoryEnabled() ? "" : isTokenCount ? previewRecall().text : vcrpMemoryRecall();

    // --- 5.5 NPC BANK INJECTION ---
    dict["[[npc_dossier]]"] = "";
    dict["[[npc_dossier2]]"] = "";
    dict["[[npc list]]"] = "";
    dict["[[npc_updates]]"] = "";

    if (localProfile.npcBank && localProfile.npcBank.enabled) {
        
        // --- OOC Trigger Check (Applies ONLY to the Dossier Template) ---
        let allowDossierInjection = true;
        if (localProfile.npcBank.oocTrigger) {
            allowDossierInjection = false;
            const context = typeof getContext === 'function' ? getContext() : null;
            if (context && context.chat) {
                const lastUserMsg = context.chat.slice().reverse().find(m => m.is_user);
                if (lastUserMsg && lastUserMsg.mes) {
                    const msgLower = lastUserMsg.mes.toLowerCase();
                    if (msgLower.includes("npc") || msgLower.includes("dossier")) {
                        allowDossierInjection = true;
                    }
                }
            }
        }

        // --- Construct Ignore List ---
        let knownNamesText = "";
        let ignoredArr = [];
        if (localProfile.npcBank.npcs && localProfile.npcBank.npcs.length > 0) {
            ignoredArr.push(...localProfile.npcBank.npcs.map(n => n.name));
        }
        if (localProfile.npcBank.ignoredNames) {
            ignoredArr.push(...localProfile.npcBank.ignoredNames.split(',').map(s => s.trim()).filter(s => s));
        }
        // The card's own character (every member, in a group) and the user are never NPCs.
        const nameCtx = typeof getContext === "function" ? getContext() : null;
        if (nameCtx) {
            const group = nameCtx.groupId && (nameCtx.groups || []).find(g => g.id === nameCtx.groupId);
            if (group) {
                (group.members || []).forEach(av => {
                    const ch = (nameCtx.characters || []).find(c => c.avatar === av);
                    if (ch && ch.name) ignoredArr.push(ch.name);
                });
            } else if (nameCtx.name2) ignoredArr.push(nameCtx.name2);
            if (nameCtx.name1) ignoredArr.push(nameCtx.name1);
        }
        ignoredArr = [...new Set(ignoredArr)];
        
        if (ignoredArr.length > 0) {
            knownNamesText = `[CRITICAL RULE: DO NOT generate a dossier for the following already-known or ignored characters: ${ignoredArr.join(", ")}]\n\n`;
        }

        // Pura's NPC Sheets block writes the dossiers instead, and the bank reads those.
        if (allowDossierInjection && !puraSheetsInStack(localProfile)) {
            const nbPrompts = (localProfile.npcBank.customPromptsEnabled && localProfile.npcBank.customPrompts) ? localProfile.npcBank.customPrompts : DEFAULT_PROMPTS.npcBank;

            // Inject Ignore List alongside the Dossier Rules!
            // The rules are the author's; the fill-in template inside them is
            // generated from the field list, so a field added in the tab is
            // asked for here without a prompt edit.
            dict["[[npc_dossier]]"] = npcBuildDossierPrompt(nbPrompts.dossierRules || DEFAULT_PROMPTS.npcBank.dossierRules) + knownNamesText;
            dict["[[npc_dossier2]]"] = "[NPC Dossier block here]";
        }

        // --- Update rules ---
        // Deliberately NOT gated on allowDossierInjection. The OOC trigger is
        // about whether to spend tokens asking for NEW dossiers; an NPC already
        // in the bank should keep up to date whether or not the user said the
        // word "npc" this turn.
        if (localProfile.npcBank.npcs && localProfile.npcBank.npcs.length > 0) {
            const updatePrompt = npcBuildUpdatePrompt();
            dict["[[npc_updates]]"] = updatePrompt;

            // AND appended to [[npc_dossier]], which is the only one of the two
            // that existing presets actually contain.
            //
            // A new tag reaches the model only if a preset has an anchor for it,
            // and every preset in the wild was written before [[npc_updates]]
            // existed — so on its own it went nowhere and the rules were never
            // injected at all. [[npc_dossier]] is already in those presets and
            // already carries rules rather than a block, which is exactly what
            // this is. The separate tag stays supported for a preset that wants
            // to place the rules somewhere of its own.
            if (updatePrompt) {
                dict["[[npc_dossier]]"] = dict["[[npc_dossier]]"]
                    ? dict["[[npc_dossier]]"] + "\n\n" + updatePrompt
                    : updatePrompt;
            }
        }

        // --- NPC List Injection (TF-IDF Context Recall) ---
        // OPTIMIZED: Pre-computes NPC text + IDF in single passes (O(K×N) instead of O(K×N²))
        if (localProfile.npcBank.npcs && localProfile.npcBank.npcs.length > 0) {
            const context = typeof getContext === 'function' ? getContext() : null;
            if (context && context.chat) {
                // Use cached keywords (shared with vault retrieval in same prompt build)
                const { keywords } = memGetCachedKeywords(context.chat, 4);
                
                // VCRP: with the scene list (vcrp/scene.js), the characters it names are sent
                // even on a turn no keyword matches anyone.
                if (keywords.length > 0 || npcsInScene(localProfile.npcBank.npcs).length) {
                    const npcs = localProfile.npcBank.npcs;
                    const totalNpcs = npcs.length;

                    // Pre-compute NPC text + lowercase ONCE (was being rebuilt inside inner loops)
                    const npcTexts = npcs.map(n => npcBuildTextFromData(n).toLowerCase());
                    const npcNames = npcs.map(n => n.name.toLowerCase());

                    // Pre-compute document frequency per keyword across all NPCs in ONE pass
                    const npcDfMap = new Map();
                    for (const kw of keywords) {
                        let count = 0;
                        for (let i = 0; i < npcTexts.length; i++) {
                            if (npcTexts[i].includes(kw)) count++;
                        }
                        if (count > 0 && (totalNpcs <= 2 || count <= Math.ceil(totalNpcs * 0.5))) {
                            npcDfMap.set(kw, Math.max(1, Math.round(10 / count)));
                        }
                    }

                    let scoredNpcs = [];
                    npcs.forEach((n, idx) => {
                        
                        let score = 0;
                        let matchedWords = [];
                        const contentLower = npcTexts[idx];
                        const nameLower = npcNames[idx];
                        
                        for (const [kw, baseWeight] of npcDfMap) {
                            if (contentLower.includes(kw)) {
                                let weight = baseWeight;
                                
                                // Massive bonus if the keyword matches the NPC's actual name
                                if (nameLower.includes(kw)) {
                                    weight += 50;
                                }
                                
                                score += weight;
                                matchedWords.push(`${kw}(+${weight})`);
                            }
                        }
                        
                        // Require at least 1 point to be considered "relevant"
                        if (score >= 1) {
                            scoredNpcs.push({ ...n, score, matchedWords });
                        }
                    });
                    
                    // VCRP: the characters in the newest scene list come first, keyword or not:
                    // their dossiers are what the next reply needs (Megumin V11's scene list).
                    for (const idx of npcsInScene(npcs)) {
                        const have = scoredNpcs.find(s => s.name === npcs[idx].name);
                        if (have) { have.score += 1000; have.matchedWords.push("in the scene"); }
                        else scoredNpcs.push({ ...npcs[idx], score: 1000, matchedWords: ["in the scene"] });
                    }
                    if (scoredNpcs.length > 0) {
                        // Sort by highest score
                        scoredNpcs.sort((a, b) => b.score - a.score);
                        
                        // Enforce the Injection Limit chosen in the UI
                        const limit = localProfile.npcBank.injectionLimit || 3;
                        const topNpcs = scoredNpcs.slice(0, limit);
                        
                        let npcXML = "<retrieved_npcs>\n";
                        // A name is not a tag name: "Mara Voss" or "O'Neil" would break <${name}>.
                        topNpcs.forEach(n => { npcXML += `<npc name="${String(n.name).replace(/"/g, "'")}">\n${npcBuildTextFromData(n)}\n</npc>\n\n`; });
                        npcXML += "</retrieved_npcs>";
                        
                        dict["[[npc list]]"] = `[RELEVANT NPCs]\nThe following are details of known NPCs relevant to the current context:\n${npcXML}`;

                        clearActiveNpcImages();
                        if (localProfile.npcBank.sendPortraitsToAi) {
                            topNpcs.forEach(n => {
                                if (n.pfp && n.pfp.startsWith("data:image")) {
                                    pushActiveNpcImage({ name: n.name, base64: n.pfp });
                                }
                            });
                        }
                    }
                }
            }
        }
    }

    // VCRP: the Gemini JB add-on (Megumin Suite V11, 04/11). Its policy line goes where the
    // preset has [[GeminiJB]] (the end of the last message); its "^ before every word" line
    // closes the formatting section, for a story reply only: an impersonation would land the ^
    // in the message box, and a summary or blocks call would read them back. A preset without
    // a [[formatting]] slot (the V10 presets) carries the ^ line at [[GeminiJB]] too.
    const genKind = measure ? "reply" : vcrpGenerationKind();
    const geminiJb = usesCaretWords(localProfile);
    const caretLine = geminiJb && !["impersonate", "quiet"].includes(genKind) ? MEGUMIN_V11.geminiCaret : "";
    dict["[[GeminiJB]]"] = geminiJb ? (caretLine && !presetCarries("[[formatting]]") ? `${MEGUMIN_V11.geminiJb}\n${caretLine}` : MEGUMIN_V11.geminiJb) : "";

    // Megumin Suite V11's preset sections ([[thinking]], [[formatting]], [[banned]], [[reminder]],
    // [[content]], [[addon_rules]]), from the parts above, in V11's words. Only the V11 preset
    // carries their tags.
    applyMeguminV11Sections(dict, activeEngine, {
        gen: genKind,
        onomatoShipped,
        styled: Boolean(localProfile.onomatopoeia && localProfile.onomatopoeia.useStyling),
        caret: caretLine,
    });

    // --- MASTER BLOCK ENVELOPE ---
    // Built from the same per-block values the legacy path uses, so engine
    // overrides, custom prompts and compact World State all still apply. Which of
    // the two actually reaches the model is decided later, by whether the preset
    // has a [[blocks]] anchor in it.
    //
    // LAST, AND IT HAS TO BE LAST. The envelope reads the dict it is handed: a
    // block's body comes from its `source` tag, and a conditional block asks
    // `slotRequires` about a tag too. This used to sit above the Memory Core and
    // NPC Bank sections, so every NPC tag it consulted was still empty and the
    // <New_NPC> slot could never appear in the envelope no matter what the bank
    // was doing. Anything that populates a tag a block reads must run before
    // this line.
    // VCRP: the blocks the helper model writes after the reply (vcrp/helper/blocks.js) are not
    // asked of the story model; it reads where they stood instead.
    const routed = helperRoutedIdSet();
    // The full rules of the Pura trackers in the stack, cached at the end of Main 2: those the
    // story model writes. The helper's are in the helper's own prompt (vcrp/helper/blocks.js).
    dict["[[block_rules]]"] = puraBlockRules(meguminActiveBlocks().filter(b => b && !routed.has(b.id)));
    // VCRP: the Author's Notebook's craft (fixed text, cached): V11's own [[notebook]] slot, or
    // with the block rules in a preset without one (injection.js). Empty while it is off, and
    // with V11, whose own text carries it.
    dict["[[notebook]]"] = notebookCraft();
    // VCRP: while the Author's Notebook keeps the hidden things, World State is not asked for each
    // character's Secret or for planted Seeds, unless the reader keeps them (Notebook tab; Megumin V11).
    if (dict["[[infoblock]]"] && worldHidesSecrets()) dict["[[infoblock]]"] = stripWorldSecrets(dict["[[infoblock]]"]);
    const envelope = buildBlocksEnvelope(dict, routed.size ? { skip: routed } : {});
    dict["[[blocks]]"] = envelope;
    // VCRP: the scene list opens the section (Megumin V11): the final check asks for it so.
    const sceneFirst = /<Blocks>\s*<Scene\b/i.test(envelope);
    // VCRP: earlier replies go out without their blocks (cache), so last turn's travel here.
    if (envelope || routed.size) {
        const parts = [];
        // VCRP: the names to write in <Scene> and every block (vcrp/scene.js), before the
        // rules that point at them.
        const known = knownNamesBlock();
        if (known) parts.push(known);
        if (envelope) parts.push(envelope);
        const previous = routed.size ? helperStateNote() : previousBlocksNote();
        if (previous) parts.push(previous);
        // VCRP: characters named again but gone from those blocks, as they were last recorded.
        const returning = castMemoryNote();
        if (returning) parts.push(returning);
        dict["[[blocks]]"] = parts.join("\n\n");
    }
    // Megumin Suite V11 (04/11): the final check asks for the <Blocks> section on a turn that
    // has one (<Scene> first, when the scene list opens it): a story reply, or the second call
    // for a reply's missing blocks (which keeps the block instructions). Continue and
    // Impersonate drop the blocks (generation.js).
    // Not when every block left to the story model is one of Pura's trackers written only on
    // some turns (when something changes or applies: `someTurns`), with no Author's Notebook
    // to write: the reply may rightly have no <Blocks> section at all. The slots and a reply's
    // own note do not decide it either way.
    const storyBlocks = meguminActiveBlocks().filter(b => b && b.tag && !routed.has(b.id) && !b.slot && !b.transient);
    let notebook = false;
    try { notebook = notebookOn(); } catch (e) { notebook = false; }
    const blocksDue = notebook || !storyBlocks.length || !storyBlocks.every(b => b.group === "pura" && b.someTurns);
    const blocksSent = Boolean(envelope) && blocksDue && (genKind === "reply" || (genKind === "quiet" && !!activeBlockRepair));
    applyMeguminV11Reminder(dict, activeEngine, { gen: genKind, blocks: blocksSent ? (sceneFirst ? "scene" : true) : false });

    return dict;
}
