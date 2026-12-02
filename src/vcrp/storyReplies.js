// ─────────────────────────────────────────────────────────────────────────────
// VCRP: which messages are the story's replies, for what is counted over a whole chat.
//
// SillyTavern hides a message from the prompt by setting is_system on it (/hide, the ghost
// icon), and nothing else. A reader with a long chat hides its early part to keep the prompt
// small, and those replies are still the story's past. What VCRP counts over a chat (how long
// ago a thread opened, how a character first spoke, how many replies a beat waits) goes by
// all of them: a count that dropped whenever messages were hidden would fire a beat late,
// make an old thread young, and take a character's first lines away. A real system message (a
// comment, one of SillyTavern's own notices) says what it is in extra.type, and is never one.
// ─────────────────────────────────────────────────────────────────────────────

/** True for a reply of the story's, hidden from the prompt since or not. */
export const isStoryReply = m => !!m && !m.is_user && typeof m.mes === "string" && !(m.is_system && m.extra && m.extra.type);

/**
 * A reply's text without its thinking (pure): what follows its last </think>, or "" while a
 * thinking is left open (a reply cut off inside it). A model drafts in its thinking: a sheet,
 * an update or a block written there is a draft, never the reply's.
 */
export function withoutThinking(text) {
    const s = String(text || "");
    if (/<think(?:ing)?\b[^>]*>/i.test(s) && !/<\/think(?:ing)?\s*>/i.test(s)) return "";
    let at = 0, m;
    const re = /<\/think(?:ing)?\s*>/gi;
    while ((m = re.exec(s)) !== null) at = m.index + m[0].length;
    return s.slice(at);
}

/**
 * True for a reply that is nothing but an out-of-character note ((OOC: …)) after its thinking
 * (pure): a question back or a refusal, not a turn of the story. No blocks are asked for it.
 */
export function outOfCharacterOnly(text) {
    const story = withoutThinking(text).replace(/<Blocks\b[^>]*>[\s\S]*?(?:<\/Blocks\s*>|$)/gi, "");
    if (!/\(\(\s*OOC\b/i.test(story)) return false;
    return !story.replace(/\(\(\s*OOC\b[\s\S]*?\)\)/gi, "").replace(/<[^>]*>/g, "").trim();
}

/** How many replies the story has had, hidden ones included. */
export function storyReplyCount(chat) {
    return (Array.isArray(chat) ? chat : []).filter(isStoryReply).length;
}
