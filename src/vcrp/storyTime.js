// ─────────────────────────────────────────────────────────────────────────────
// VCRP: when and where the story stands, and how its bonds have moved, read from the blocks.
//
// The World State block opens with the story's own clock and place ("Time: Day 3, evening |
// Loc: the Lantern | Region"), and the Bonds block carries each character's meters ("Mara:
// Mood: wary | Affection: 48/100 (+2)"). Both are already written every reply. Read back,
// they give Story Memory two things no summary call has to be asked for:
//   - each chapter's in-story date and place, so the memory text is a timeline;
//   - a fact when a meter crosses a quarter, half or three quarters of its scale, with where
//     in the story it happened.
// Pure text reading: no model call, nothing sent. A reply without those blocks says nothing.
// ─────────────────────────────────────────────────────────────────────────────

import { isStoryReply } from "./storyReplies.js";

const WORLD = /<World_State\b[^>]*>([\s\S]*?)(?:<\/World_State\s*>|$)/i;
const BONDS = /<Bonds\b[^>]*>([\s\S]*?)(?:<\/Bonds\s*>|$)/i;
// A value ends at the next field ("| **🌤 Loc:**"), the line's end, or the block's.
const stripMarks = s => String(s || "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
const SKIP = /^\[.*\]$|^(?:unknown|n\/?a|none|-+|\?+)$/i;   // a template's own placeholder, or nothing said

/** The World State block's body in a message's text, or "". */
export function worldStateOf(mes) {
    const m = WORLD.exec(String(mes || ""));
    return m ? m[1] : "";
}

/** The Bonds block's body in a message's text, or "". */
export function bondsOf(mes) {
    const m = BONDS.exec(String(mes || ""));
    return m ? m[1] : "";
}

/**
 * The story's clock and place from a World State body: { time, place } ("" for one not
 * given). The place keeps its region ("the Lantern | Saltmere" becomes "the Lantern, Saltmere").
 */
export function storyWhen(body) {
    const lines = String(body || "").split(/\r?\n/).map(l => stripMarks(l.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")));
    const tidy = s => { const v = stripMarks(s).replace(/\s*\|\s*/g, ", ").replace(/[,\s]+$/, ""); return SKIP.test(v) ? "" : v.slice(0, 120); };
    const clean = lines.find(l => /\bTime\s*:/i.test(l)) || "";
    if (!clean) {
        // The compact World State writes both on one field: "Time & Loc: dusk at the glade".
        const both = (lines.map(l => l.match(/\bTime\s*(?:&|and)\s*Loc(?:ation)?\s*:\s*(.*)$/i)).find(Boolean) || [])[1] || "";
        return { time: tidy(both), place: "" };
    }
    const LOC = /\bLoc(?:ation)?\s*:\s*(.*?)\s*(?:\|\s*(?:Wx|Weather|Time)\s*:|$)/i;
    const time = (clean.match(/\bTime\s*:\s*(.*?)\s*(?:\|\s*(?:Loc(?:ation)?|Wx|Weather)\s*:|$)/i) || [])[1] || "";
    // The place is on the clock's line in the engines' template; a block written one field to a
    // line has it on a line of its own.
    const loc = (clean.match(LOC) || (lines.find(l => /^\W*Loc(?:ation)?\s*:/i.test(l)) || "").match(LOC) || [])[1] || "";
    return { time: tidy(time), place: tidy(loc) };
}

/** "Day 3, evening · the Lantern, Saltmere" from a { time, place } ("" with neither). */
export const whenText = w => [w && w.time, w && w.place].filter(Boolean).join(" · ");

// ── Pura's trackers ──────────────────────────────────────────────────────────
// A Pura stack keeps the clock and the place in its Time and Scene trackers instead
// ([TIME|Day 3|Tuesday|Evening], [SCENE|The Lantern|Dusk|Rain]), written when they change.
const PURA_TIME = /<Pura_Time\b[^>]*>([\s\S]*?)(?:<\/Pura_Time\s*>|$)/i;
const PURA_SCENE = /<Pura_Scene\b[^>]*>([\s\S]*?)(?:<\/Pura_Scene\s*>|$)/i;
// The newest [MARKER|…] entry's fields in a body, or null.
const puraFields = (body, marker) => {
    const all = [...String(body || "").matchAll(new RegExp(`\\[${marker}\\|([^\\]\\n\\r]*)\\]`, "g"))];
    return all.length ? all[all.length - 1][1].split("|").map(f => stripMarks(f)) : null;
};
const keep = v => { const t = stripMarks(v); return t && !SKIP.test(t) ? t.slice(0, 120) : ""; };

/** The clock and place from a message's Pura Time and Scene trackers: { time, place } ("" for one not written). */
export function puraWhenOf(mes) {
    const s = String(mes || "");
    const t = PURA_TIME.exec(s), sc = PURA_SCENE.exec(s);
    const tf = t ? puraFields(t[1], "TIME") : null, sf = sc ? puraFields(sc[1], "SCENE") : null;
    const time = tf ? tf.slice(0, 3).map(keep).filter(Boolean).join(", ") : (sf ? keep(sf[1]) : "");
    return { time, place: sf ? keep(sf[0]) : "" };
}

/** A message's Pura Scene and Time bodies, for where a scene stands ("" with neither). */
export function puraSceneOf(mes) {
    const s = String(mes || "");
    return [PURA_SCENE.exec(s), PURA_TIME.exec(s)].filter(Boolean).map(m => m[1].trim()).filter(Boolean).join("\n");
}

/**
 * Where the story stood at message `index` of `chat`: the latest World State at or before
 * it, looking back at most `back` messages; on a Pura stack, the newest Time and Scene
 * trackers within that reach. "" when none of them carries one. A reply hidden since (/hide)
 * still tells where the story stood (storyReplies.js).
 */
export function storyWhenAt(chat, index, back = 12) {
    const list = Array.isArray(chat) ? chat : [];
    // The clock from the newest Time tracker (it holds the day); a Scene's time of day only
    // when no Time tracker is within reach. The place from the newest Scene.
    let clock = "", sceneTime = "", place = "";
    for (let i = Math.min(index, list.length - 1), n = 0; i >= 0 && n < back; i--, n++) {
        const m = list[i];
        if (!isStoryReply(m)) continue;
        const text = whenText(storyWhen(worldStateOf(m.mes)));
        if (text && !clock && !sceneTime && !place) return text;
        const t = PURA_TIME.exec(String(m.mes));
        const tf = t ? puraFields(t[1], "TIME") : null;
        if (!clock && tf) clock = tf.slice(0, 3).map(keep).filter(Boolean).join(", ");
        const s = PURA_SCENE.exec(String(m.mes));
        const sf = s ? puraFields(s[1], "SCENE") : null;
        if (sf && !place) place = keep(sf[0]);
        if (sf && !sceneTime) sceneTime = keep(sf[1]);
        if (clock && place) break;
    }
    return whenText({ time: clock || sceneTime, place });
}

// ── Bonds ────────────────────────────────────────────────────────────────────

/**
 * The meters in a Bonds body: { "Mara Voss": { Affection: { value, max }, ... }, ... }. Only
 * fields written as a number out of a number count; a mood in words is not a meter.
 */
export function parseBonds(body) {
    const out = {};
    for (const raw of String(body || "").split(/\r?\n/)) {
        const line = stripMarks(raw);
        const at = line.indexOf(":");
        if (at <= 0 || line.startsWith("[")) continue;
        const name = line.slice(0, at).replace(/^[-•\s]+/, "").trim();
        if (!name || name.length > 60 || /\|/.test(name)) continue;
        const meters = {};
        for (const part of line.slice(at + 1).split("|")) {
            const m = part.match(/^\s*([^:]{1,40}?)\s*:\s*(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
            if (m && Number(m[3]) > 0) meters[m[1].trim()] = { value: Number(m[2]), max: Number(m[3]) };
        }
        if (Object.keys(meters).length) out[name] = meters;
    }
    return out;
}

export const BOND_MARKS = [25, 50, 75];   // percent of a meter's scale

/**
 * The marks a meter crossed between two readings (pure): [{ name, field, mark, up, from, to,
 * max }]. A character or a field that is new is not a crossing: there is no "before".
 */
export function bondCrossings(before, after, marks = BOND_MARKS) {
    const out = [];
    for (const [name, fields] of Object.entries(after || {})) {
        const prev = before && before[name];
        if (!prev) continue;
        for (const [field, now] of Object.entries(fields)) {
            const was = prev[field];
            if (!was || !(now.max > 0) || was.max !== now.max || was.value === now.value) continue;
            const a = was.value / now.max * 100, b = now.value / now.max * 100;
            for (const mark of marks) {
                if (a < mark && b >= mark) out.push({ name, field, mark, up: true, from: was.value, to: now.value, max: now.max });
                else if (a >= mark && b < mark) out.push({ name, field, mark, up: false, from: was.value, to: now.value, max: now.max });
            }
        }
    }
    return out;
}

/** A crossing in a sentence: "Mara's Affection toward Bob rose past 50% (48 to 53 of 100), Day 3, evening · the Lantern." */
export function crossingText(c, { user = "", when = "" } = {}) {
    const toward = user ? ` toward ${user}` : "";
    return `${c.name}'s ${c.field}${toward} ${c.up ? "rose past" : "fell below"} ${c.mark}% (${c.from} to ${c.to} of ${c.max})${when ? `, ${when}` : ""}.`;
}
