// ─────────────────────────────────────────────────────────────────────────────
// VCRP: a reply the length limit cut off ends on its last full sentence.
//
// The safety cap (or SillyTavern's own Max Response Length) stops a reply mid-word: "She
// turned toward the door and". That half-sentence would sit in the chat and in the history
// the model reads. So a reply that reached the limit and stops mid-sentence in its story is
// trimmed back to its last full sentence, a <font> it leaves open is closed, and you are told
// (Continue still writes the rest). A reply cut inside its thinking or its blocks is left as it
// is: the story is whole, and the next reply carries the last complete blocks
// (blockHistory.js). Runs as the reply arrives, after its cost is counted as written.
// ─────────────────────────────────────────────────────────────────────────────

import { getContext, updateMessageBlock } from "../st.js";
import { estimateTokens } from "./memory/index.js";
import { replyLimitTokens, sentReplyLimit } from "./replyLength.js";
import { blockRepairOn } from "./blockRepair.js";

const NEAR = 0.85;   // a reply this close to the limit is taken to have reached it (the count is an estimate)
const LOOKBACK = 1500;   // characters searched back for the last full sentence

// Where a sentence may end: a terminator, then any closing quotes, brackets, emphasis and tags.
const ENDING = /[.!?…—–](?:["'”’)\]*_~]|<\/[a-z]+>)*/gi;

// Pura's tracker entries that close ([CHOICES] … [/CHOICES], [NPC:MAJOR|…] … [/NPC]): an
// opener and its close, per family (features/blocks/puraBlocks.js).
const PURA_ENTRIES = [
    ...["CHOICES", "DIRECTIONS", "METER", "SCENE", "TIME", "EVENT", "ACH", "REP", "ITEM", "STATUS", "SECRET", "PARALLEL", "WORLD", "USER_STATS", "LEVEL_UP"]
        .map(f => [new RegExp(`\\[${f}(?:\\|[^\\]\\n]*)?\\]`, "g"), new RegExp(`\\[\\/${f}\\]`, "g")]),
    [/\[NPC:(?:MAJOR|SUPPORT|MINOR|UP)(?:\|[^\]\n]*)?\]/g, /\[\/NPC\]/g],
];

/**
 * The reply as it should stay, when it was cut: { text, where } with where "story" (trimmed),
 * "thinking" or "blocks" (left as is), or null when it ends cleanly.
 */
export function cutReply(text) {
    const s = String(text || "");
    const thinkOpen = /<think(?:ing)?\b[^>]*>/i.test(s) && !/<\/think(?:ing)?\s*>/i.test(s);
    if (thinkOpen) return { text: s, where: "thinking" };
    let split = 0, m;
    const re = /<\/think(?:ing)?\s*>/gi;
    while ((m = re.exec(s)) !== null) split = m.index + m[0].length;
    const head = s.slice(0, split), tail = s.slice(split);
    const count = r => (tail.match(r) || []).length;
    if (count(/<Blocks\b[^>]*>/gi) > count(/<\/Blocks\s*>/gi)) return { text: s, where: "blocks" };
    // A block or tracker tag (they are capitalised: World_State, Pura_Scene) opened outside the
    // envelope and never closed: cut inside it, so the story itself is whole.
    for (const t of new Set([...tail.matchAll(/<([A-Z][A-Za-z_]+)\b[^>]*>/g)].map(x => x[1]))) {
        if (count(new RegExp(`<${t}\\b[^>]*>`, "g")) > count(new RegExp(`<\\/${t}\\s*>`, "g"))) return { text: s, where: "blocks" };
    }
    // The same for a Pura tracker written in the story's own text ([CHOICES] … [/CHOICES]):
    // trimmed, half of it would be filed as the tracker (pura/tidy.js). The quick NPC entries
    // ([NPC:REF|…], [NPC:REL|…]) may go without their close, so only the sheets count.
    for (const [open, close] of PURA_ENTRIES) if (count(open) > count(close)) return { text: s, where: "blocks" };
    const body = tail.replace(/\s+$/, "");
    if (!body) return null;
    // Ends cleanly: a terminator (with its closers), a closed block or tag at the very end, a
    // Pura tracker's close ([/CHOICES]) or an out-of-character note's (( … )).
    if (/[.!?…—–](?:["'”’)\]*_~]|<\/[a-z]+>)*$/i.test(body) || /<\/[A-Za-z_]+\s*>$/.test(body) || /\[\/[A-Z_]+\]$/.test(body) || /\)\)$/.test(body)) return null;
    let last = -1;
    const from = Math.max(0, body.length - LOOKBACK);
    ENDING.lastIndex = from;
    while ((m = ENDING.exec(body)) !== null) last = m.index + m[0].length;
    if (last < 0) return null;   // no full sentence anywhere near: leave it
    let kept = body.slice(0, last);
    // A <font> (a colored line) opened in what is kept and not closed: close it.
    const opens = (kept.match(/<font\b[^>]*>/gi) || []).length, closes = (kept.match(/<\/font\s*>/gi) || []).length;
    if (opens > closes) kept += "</font>".repeat(opens - closes);
    return { text: head + kept, where: "story" };
}

/** MESSAGE_RECEIVED: a reply that reached the limit mid-sentence is trimmed to its last full sentence. */
export function vcrpCutOnReply(messageId, type) {
    if (type === "first_message") return;
    const chat = ((getContext() || {}).chat) || [];
    const id = Number(messageId);
    const msg = chat[id];
    if (!msg || msg.is_user || msg.is_system || typeof msg.mes !== "string") return;
    // The answer itself says how the reply ended, when it was read as it passed
    // (generationTrace.js): a reply that ended any other way is left alone, one the limit
    // stopped is cut whatever its size looks like (hidden reasoning is in neither).
    const stamp = msg.extra && msg.extra.vcrp_finish && msg.extra.vcrp_finish.done ? msg.extra.vcrp_finish : null;
    if (stamp && stamp.reason && stamp.reason !== "length") return;
    // The limit the request really went out with; without SillyTavern's settings event, the
    // cap or SillyTavern's own Max Response Length.
    const limit = (stamp && stamp.limit) || sentReplyLimit() || replyLimitTokens();
    if (!(stamp && stamp.reason === "length")) {
        if (!limit) return;
        const written = estimateTokens(msg.mes + String((msg.extra && msg.extra.reasoning) || ""));
        if (written < limit * NEAR) return;
    }
    const cut = cutReply(msg.mes);
    if (!cut) return;
    // Where it was cut, for the handlers after this one (blankReply.js says nothing twice).
    msg.extra = { ...(msg.extra || {}), vcrp_cut: cut.where };
    const toast = (m) => { if (typeof toastr !== "undefined") toastr.info(m, "VCRP: length limit", { timeOut: 8000 }); };
    const at = limit ? `the ${limit.toLocaleString("en-US")}-token limit` : "the output limit";
    // With the blocks asked for in a second call (blockRepair.js), that is what happens next.
    const blocksNext = blockRepairOn() ? "VCRP asks the model for its blocks in a small second call." : "the next reply carries the last complete ones.";
    if (cut.where === "story") {
        msg.mes = cut.text;
        if (Array.isArray(msg.swipes) && typeof msg.swipe_id === "number") msg.swipes[msg.swipe_id] = cut.text;
        try {
            if (typeof document !== "undefined" && document.querySelector(`#chat .mes[mesid="${id}"]`)) updateMessageBlock(id, msg);
        } catch (e) { console.warn("[VCRP] Length limit: could not redraw message", id, e); }
        toast(`This reply reached ${at} mid-sentence, so it now ends on its last full sentence. Its blocks were not written: ${blocksNext} Continue writes the rest.`);
    } else if (cut.where === "blocks") {
        toast(`This reply reached ${at} inside its blocks. The story is whole; ${blocksNext}`);
    } else {
        toast(`This reply reached ${at} while still thinking. Swipe for another, or raise the limit (Memory tab, Reply length).`);
    }
}
