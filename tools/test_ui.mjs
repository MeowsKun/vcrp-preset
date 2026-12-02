// Renders every tab of the extension in jsdom with real jQuery, then clicks every button, card and
// toggle in every tab, to catch runtime errors in UI code.
// One-time setup:  cd tools && npm install      Run from the repo root:  node tools/test_ui.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let JSDOM, jqueryFactory;
try {
    ({ JSDOM } = require("jsdom"));
    jqueryFactory = require("jquery");
} catch {
    console.log("Missing test libraries. Run once:  cd tools && npm install");
    process.exit(1);
}

const REPO = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const { buildFakeTree } = await import(pathToFileURL(join(REPO, "tools/st_stub.mjs")).href);

// ── browser ──────────────────────────────────────────────────────────────────
const dom = new JSDOM(`<!doctype html><html><head></head><body><div id="send_but_sheld"></div><textarea id="send_textarea"></textarea><div id="chat"></div></body></html>`,
    { url: "http://localhost:8000/", pretendToBeVisual: true });
const w = dom.window;
const $ = jqueryFactory(w);
$.fx.off = true;
const errors = [];
const origError = console.error;
console.error = (...a) => { const s = a.map(String).join(" "); if (s.includes("Not implemented: navigation")) return; errors.push(s); };
Object.assign(globalThis, {
    window: w, document: w.document, HTMLElement: w.HTMLElement, Node: w.Node,
    getComputedStyle: w.getComputedStyle, requestAnimationFrame: cb => setTimeout(cb, 0), cancelAnimationFrame: clearTimeout,
    localStorage: w.localStorage, sessionStorage: w.sessionStorage, MutationObserver: w.MutationObserver,
    $, jQuery: $,
    toastr: { info() {}, success() {}, error() {}, warning() {}, clear() {} },
});
w.$ = $; w.jQuery = $; w.toastr = globalThis.toastr;
globalThis.confirm = () => true; w.confirm = () => true;
globalThis.prompt = () => "Test Name"; w.prompt = globalThis.prompt;
globalThis.alert = () => {}; w.alert = () => {};

// ── SillyTavern stubs ────────────────────────────────────────────────────────
const extension_settings = {};
const chat = [
    { is_user: true, mes: "hello", name: "Bob" },
    { is_user: false, mes: "<think>x</think>Alice smiles.\n<Blocks><World_State>Time: now</World_State></Blocks>", name: "Alice" },
];
const ctx = {
    characters: [{ avatar: "alice.png", name: "Alice", data: {} }], characterId: 0, groupId: null, groups: [],
    chat, chatMetadata: {}, name1: "Bob", name2: "Alice", extensionSettings: extension_settings,
    chatCompletionSettings: { chat_completion_source: "claude", claude_model: "claude-opus-5-5" },
    eventSource: { on() {}, emit: async () => {} }, getTokenCountAsync: async s => Math.ceil(String(s).length / 4),
};
globalThis.__ST__ = {
    extension_settings, getContext: () => ctx, substituteParams: s => String(s),
    saveSettingsDebounced() {}, saveMetadata() {}, saveChat() {}, chat_metadata: {}, isGenerating: () => false,
    debounce: fn => fn, cancelDebounce() {}, humanizedDateTime: () => "now", generateQuietPrompt: async () => "",
    event_types: new Proxy({}, { get: (t, k) => String(k) }), eventSource: { on() {}, once() {}, emit: async () => {}, removeListener() {} },
    Popup: class { constructor() {} show() { return Promise.resolve(true); } }, POPUP_TYPE: { CONFIRM: 1, TEXT: 2, INPUT: 3 },
};
globalThis.SillyTavern = { getContext: () => ctx };
globalThis.extension_settings = extension_settings;

const { ext } = buildFakeTree("test-ui");
const imp = p => import(pathToFileURL(join(ext, p)).href);
const { initProfile } = await imp("src/core/profile.js");
const state = await imp("src/core/state.js");
const { tabsUI, switchTab } = await imp("src/ui/tabs.js");
const { renderDevMode } = await imp("src/ui/devmode.js");

$("body").append(readFileSync(join(REPO, "example.html"), "utf8"));
initProfile();

let failures = 0;
async function renderAll(label) {
    for (let i = 0; i < tabsUI.length; i++) {
        const before = errors.length;
        try {
            switchTab(i);
            await new Promise(r => setTimeout(r, 5));
            const html = $("#ps_stage_content").html() || "";
            const leaked = html.match(/\bundefined\b|\[object Object\]|NaN/g);
            const problems = [];
            if (html.length < 50) problems.push(`rendered almost nothing (${html.length} chars)`);
            if (leaked) problems.push(`suspicious text in output: ${[...new Set(leaked)].join(", ")}`);
            if (errors.length > before) problems.push(`console.error: ${errors.slice(before).join(" | ").slice(0, 300)}`);
            if (problems.length) { failures++; console.log(`  ✗ [${label}] ${tabsUI[i].title}: ${problems.join("; ")}`); }
            else console.log(`  ✓ [${label}] ${tabsUI[i].title} (${html.length} chars)`);
        } catch (e) {
            failures++;
            console.log(`  ✗ [${label}] ${tabsUI[i].title}: THREW ${e && e.stack ? e.stack.split("\n").slice(0, 3).join(" / ") : e}`);
        }
    }
}

console.log("Tabs:", tabsUI.map(t => t.title).join(" | "));
await renderAll("defaults");

// Every remaining feature switched on.
const p = state.localProfile;
Object.assign(p, { mode: "v10-shura", model: "cot-v10-shura-english", cotEnabled: true });
p.knowledgebase.enabled = true; p.animeMode.enabled = true;
p.addons = ["bold_npcs", "html", "color", "dn"];
if (p.npcBank) { p.npcBank.enabled = true; p.npcBank.npcs = [{ name: "Mara", appearance: "tall", pfp: "" }]; }

if (p.storyPlan) p.storyPlan.enabled = true;
p.focus = { enabled: true, every: 20, checks: { drift: true, motifs: true, slop: true } };
p.banList = ["no purple prose"];
// Story Memory on, with a chapter, an arc, a fact and a chapter waiting for review.
const memory = await imp("src/vcrp/memory/index.js");
const seedMemory = () => {
    p.vcrpMemory.enabled = true;
    Object.assign(memory.memoryState(), {
        lastPlan: { at: 0, cold: true, cut: false, behind: true, limit: "summaries", reason: "cold start, over budget (summaries)", promptTokens: 30000 },
        chapters: [{ id: "C1", gist: "Bob met Mara at the bar.", chapter: "Bob walked into the Lantern.", from: 0, to: 0, start: null, end: null, checked: "ok" }],
        arcs: [{ text: "The first week in Baltimore.", covers: [] }],
        ledger: [{ id: "F1", cat: "person", text: "Mara tends bar at the Lantern." }],
        pending: [{ from: 0, to: 1, gist: "Mara smiled.", chapter: "Alice smiled.", ops: [{ op: "+", cat: "item", text: "a brass key" }], checked: "corrected", arc: "", foldIds: [], start: null, end: null }, { from: 2, to: 3, gist: "Second.", chapter: "More.", ops: [], checked: "ok", arc: "", foldIds: [], start: null, end: null }],
        shown: "<story_memory>x</story_memory>",
    });
};
seedMemory();
await renderAll("all on");
// Every tab again with a Pura engine and every Pura setting and tracker on.
{
    const keep = { mode: p.mode, pura: p.pura, order: [...p.blockStack.order] };
    p.mode = "pura-original";
    p.pura = { voice: "random", randomisers: ["chaos", "kink"], groundedProse: true, html: true, diegeticStats: true, nameRandomiser: true, reasoning: "procedure", friction: true, nsfw: true, gooner: true, nightmare: true, director: "Be bold." };
    p.blockStack.order = [...p.blockStack.order, "pura_scene", "pura_relationship", "pura_npc", "pura_events", "pura_skill_choices", "pura_stats"];
    await renderAll("pura on");
    p.mode = "pura-adapted";
    await renderAll("pura adapted");
    Object.assign(p, { mode: keep.mode, pura: keep.pura });
    p.blockStack.order = keep.order;
}

// Click every interactive element in every tab (re-rendering the tab before each click).
const CLICKABLE = "button, .mtab-eng-card, .mtab-toggle-row, .ps-toggle-card, .ws-nav-btn, .ws-card, .ecard-opt, .kb_active_toggle, .kb-entry-header, .wstyle-filter-pill, [data-target]";
let clicks = 0;
for (let i = 0; i < tabsUI.length; i++) {
    switchTab(i);
    const count = $("#ps_stage_content").find(CLICKABLE).length;
    for (let k = 0; k < count; k++) {
        switchTab(i);
        const el = $("#ps_stage_content").find(CLICKABLE).eq(k);
        if (!el.length) continue;
        const desc = `${tabsUI[i].title} › ${(el.text() || el.attr("id") || el.attr("class") || "").replace(/\s+/g, " ").trim().slice(0, 50)}`;
        const before = errors.length;
        try {
            el.trigger("click");
            await new Promise(r => setTimeout(r, 2));
            clicks++;
            if (errors.length > before) { failures++; console.log(`  ✗ click ${desc}: ${errors.slice(before).join(" | ").slice(0, 300)}`); }
        } catch (e) {
            failures++;
            console.log(`  ✗ click ${desc}: THREW ${e && e.stack ? e.stack.split("\n").slice(0, 3).join(" / ") : e}`);
        }
    }
}
// Story Memory's own controls, with the panel switched on for each click (the generic pass
// above clicks its on/off toggle first, which hides the rest).
const memTab = tabsUI.findIndex(t => t.title === "Memory");
seedMemory(); switchTab(memTab);
const memCount = $("#ps_stage_content").find("[id^=vmem_]").filter("button, input[type=checkbox]").length;
for (let k = 0; k < memCount; k++) {
    seedMemory(); switchTab(memTab);
    const el = $("#ps_stage_content").find("[id^=vmem_]").filter("button, input[type=checkbox]").eq(k);
    if (!el.length || el.attr("id") === "vmem_enable") continue;
    const before = errors.length;
    try {
        el.trigger(el.is("input") ? "change" : "click");
        await new Promise(r => setTimeout(r, 2));
        clicks++;
        if (errors.length > before) { failures++; console.log(`  ✗ Story Memory › ${el.attr("id")}: ${errors.slice(before).join(" | ").slice(0, 300)}`); }
    } catch (e) {
        failures++;
        console.log(`  ✗ Story Memory › ${el.attr("id")}: THREW ${e && e.stack ? e.stack.split("\n").slice(0, 3).join(" / ") : e}`);
    }
}
// Reply length, with Story Memory off: the panel still shows (length is most of what a reply
// costs either way), Story Memory's own controls do not, and each control reaches its setting.
{
    p.vcrpMemory.enabled = false;
    switchTab(memTab);
    const box = $("#ps_stage_content");
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ Reply length: ${what}`); } };
    check(box.find("#vmem_len").length === 1 && box.find("#vmem_think").length === 1 && box.find("#vmem_cap_reply").length === 1, "the panel is missing with Story Memory off");
    check(box.find("#vmem_summarize").length === 0, "Story Memory's own controls show while it is off");
    const lengthValue = box.find("#vmem_len option").eq(2).val();
    box.find("#vmem_len").val(lengthValue).trigger("change");
    check(p.storyConfig && p.storyConfig.length === lengthValue, "Story length does not reach Story Config's Length");
    box.find("#vmem_think").val("250").trigger("change");
    check(p.thinkEffort === "250", "Thinking length does not reach Thinking Effort");
    box.find("#vmem_cap_reply").val("9000").trigger("change");
    const capNow = (((extension_settings.VCRP || {}).globalSettings || {}).memoryBudget || {}).replyCap;
    check(capNow === 9000, `the safety cap is not saved (${capNow})`);
    check(/At 9,000: the story about \d+ words(, the thinking about \d+ words)?, the blocks about \d+ tokens\./.test(box.text()) && !/about 0 words/.test(box.text()), "the cap's split (story, thinking, blocks) is not shown");
    box.find("#vmem_cap_reply").val("0").trigger("change");
    check(!/At [\d,]+: the story about/.test(box.text()), "the split is shown with no cap");
    // The ceiling: $0.50 by default, drawn with Story Memory off too, says the target limits no reply and background calls are never limited, saved.
    check(!box.find("#vmem_hold").length && Number(box.find("#vmem_ceiling").val()) === 0.5 && /never cut off or stopped/.test(box.text()) && /every other background call are never limited/.test(box.text()), "the ceiling's field, or what it says about the target and background calls, is missing");
    box.find("#vmem_ceiling").val("0.75").trigger("change");
    check((((extension_settings.VCRP || {}).globalSettings || {}).memoryBudget || {}).ceilingCost === 0.75, "a changed ceiling is not saved");
    $("#ps_stage_content").find("#vmem_ceiling").val("0").trigger("change");
    check((((extension_settings.VCRP || {}).globalSettings || {}).memoryBudget || {}).ceilingCost === 0, "a ceiling of 0 (off) is not saved");
    delete extension_settings.VCRP.globalSettings.memoryBudget.ceilingCost;
    // The Canon sheet (drawn with Story Memory off too): a line added, reworded where it stands
    // (what is half typed in the box for a new one stays), emptied to take it off.
    {
        const canon = await imp("src/vcrp/canon.js");
        const tick = () => new Promise(r => setTimeout(r, 5));
        const panel = () => $("#ps_stage_content").find(".vcrp-canon");
        check(panel().length === 1 && /Canon sheet \(0\)/.test(panel().text()), "the Canon sheet is not drawn");
        panel().find("#vcanon_new").val("Mara is Bob's older sister.");
        panel().find("#vcanon_add").trigger("click"); await tick();
        check(canon.canonItems().length === 1 && panel().find(".vcanon-line").length === 1 && /Canon sheet \(1\)/.test(panel().text()), "a line cannot be added to the sheet");
        panel().find("#vcanon_new").val("Half typed");
        panel().find(".vcanon-line").first().val("Mara is Bob's elder sister.").trigger("change"); await tick();
        check(canon.canonItems()[0].text === "Mara is Bob's elder sister." && panel().find("#vcanon_new").val() === "Half typed", "rewording a line does not save it, or wipes the box for a new one");
        panel().find(".vcanon-line").first().val("").trigger("change"); await tick();
        check(canon.canonItems().length === 0 && panel().find(".vcanon-line").length === 0, "a line emptied is not taken off the sheet");
        clicks += 4;
    }
    clicks += 5;
    console.log("  ✓ Reply length (Story Memory off): drawn, and each control reaches its setting; the Canon sheet: a line added, reworded in place, emptied");
}
// A custom price typed box by box, the way a phone does it: the first box keeps what was typed
// while the next is empty; with input and output both in, it is saved for this model only, a
// comma counting as a decimal point; cleared, it goes. Claude keeps its own price.
{
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ Custom price: ${what}`); } };
    const failedBefore = failures;
    const keepCc = { ...ctx.chatCompletionSettings };
    Object.assign(ctx.chatCompletionSettings, { chat_completion_source: "openrouter", openrouter_model: "google/gemini-4-argon" });
    const saved = () => ((((extension_settings.VCRP || {}).globalSettings || {}).memoryBudget || {}).customPrice || null);
    seedMemory(); switchTab(memTab);
    let box = $("#ps_stage_content");
    check(/No price known for/.test(box.text()), "no note that the model has no price");
    box.find("#vmem_price_in").val("2").trigger("change");
    box = $("#ps_stage_content");
    check(box.find("#vmem_price_in").val() === "2" && !saved(), `the input price vanished, or was saved alone: "${box.find("#vmem_price_in").val()}", ${JSON.stringify(saved())}`);
    box.find("#vmem_price_out").val("10").trigger("change");
    box = $("#ps_stage_content");
    const argon = (saved() || {})["google/gemini-4-argon"];
    check(argon && argon.input === 2 && argon.output === 10 && argon.read === 0.2, `input and output not saved for the model, with a tenth for the cached read: ${JSON.stringify(saved())}`);
    check(box.find("#vmem_price_in").val() === "2" && box.find("#vmem_price_out").val() === "10" && !/No price known for/.test(box.text()), "the saved price is not shown, or the model still has none");
    box.find("#vmem_price_read").val("0,1").trigger("change");
    check(((saved() || {})["google/gemini-4-argon"] || {}).read === 0.1, `a comma is not read as a decimal point: ${JSON.stringify(saved())}`);
    Object.assign(ctx.chatCompletionSettings, { openrouter_model: "anthropic/claude-opus-4.6" });
    switchTab(memTab);
    box = $("#ps_stage_content");
    check(/has its own price, so this is not used/.test(box.text()) && box.find("#vmem_price_in").val() === "", "Claude shows Argon's custom price, or not its own");
    Object.assign(ctx.chatCompletionSettings, { openrouter_model: "google/gemini-4-argon" });
    switchTab(memTab);
    box = $("#ps_stage_content");
    for (const sel of ["#vmem_price_in", "#vmem_price_out", "#vmem_price_read"]) box.find(sel).val("");
    box.find("#vmem_price_read").trigger("change");
    check(saved() === null, `clearing the three boxes does not remove the price: ${JSON.stringify(saved())}`);
    Object.assign(ctx.chatCompletionSettings, keepCc);
    if (failures === failedBefore) console.log("  ✓ Custom price: typed box by box (kept while half done), saved per model, a comma as decimal point, Claude keeps its own, cleared");
}
// Background calls: their price shows before sending (Story Director, NPC scan, NPC update),
// "Only New Messages" reaches its setting, and the Memory tab counts them in what was spent.
{
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ Background calls: ${what}`); } };
    const failedBefore = failures;
    const box = $("#ps_stage_content");
    switchTab(tabsUI.findIndex(t => t.title === "Story Director"));
    check(/^Sends about [\d.]+k tokens, roughly \$[\d.]+ on Claude Opus 5\.5\.$/.test(box.find("#sd_cost_estimate").text()), `Story Director estimate: "${box.find("#sd_cost_estimate").text()}"`);
    p.npcBank.enabled = true; p.npcBank.npcs = [{ name: "Mara", appearance: "tall", pfp: "" }];   // the click pass cleared them
    switchTab(tabsUI.findIndex(t => t.title === "NPCs Bank"));
    check(/^Next scan: Sends about/.test(box.find("#npc_scan_estimate").text()), `NPC scan estimate: "${box.find("#npc_scan_estimate").text()}"`);
    check(/Sends about/.test(box.find(".npc_force_update").first().attr("title") || ""), `NPC update estimate missing from its button (${box.find(".npc_force_update").length} buttons, title "${box.find(".npc_force_update").first().attr("title")}")`);
    check(box.find("#npc_scan_new_only").is(":checked"), "Only New Messages is not on by default");
    box.find("#npc_scan_new_only").prop("checked", false).trigger("change");
    check(p.npcBank.scanNewOnly === false, "Only New Messages does not reach its setting");
    p.npcBank.scanNewOnly = true;
    seedMemory();
    Object.assign(memory.memoryState(), { spend: { since: 0, replies: 2, replyCost: 0.4, tasks: 0, taskCost: 0, last: null, bgCalls: 1, bgCost: 0.1 } });
    switchTab(memTab);
    const spent = box.text().replace(/\s+/g, " ");
    check(spent.includes("about $0.50") && spent.includes("1 VCRP task such as the Story Director and NPC scans ($0.10)"), `the Memory tab does not count background calls: ${(spent.match(/Spent in this chat.{0,200}/) || ["(no spend line)"])[0]}`);
    clicks += 1;
    if (failures === failedBefore) console.log("  ✓ Background calls: priced before sending, Only New Messages saved, counted in the Memory tab");
}
// Focus: an audit waiting for review is shown; approving puts the edited note live and keeps
// its findings; the settings hold their limits; a finding can be forgotten.
{
    const focus = await imp("src/vcrp/focus/index.js");
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ Focus: ${what}`); } };
    const failedBefore = failures;
    const tick = () => new Promise(r => setTimeout(r, 5));
    p.focus = { enabled: true, every: 20, checks: { drift: true, motifs: true, slop: true } };
    Object.assign(focus.focusState(), {
        note: "Old note.", noteAt: 1, nextId: 2, items: [{ id: "F1", kind: "motif", text: "the smirk", times: 2, last: 1 }],
        pending: { recurring: ["F1"], findings: [{ kind: "slop", text: "air thick with <tension>" }], note: "New note.", at: 2, replies: 20 },
    });
    switchTab(tabsUI.findIndex(t => t.title === "Focus"));
    const box = $("#ps_stage_content");
    check(box.find("#focus_pending_note").val() === "New note." && box.text().includes("came back: 3 times now") && box.text().includes("air thick with <tension>"), "the waiting audit is not shown in full");
    box.find("#focus_pending_note").val("Edited note.");
    box.find("#focus_approve").trigger("click"); await tick();
    const st = focus.peekFocusState();
    check(st.note === "Edited note." && !st.pending && st.items.find(i => i.id === "F1").times === 3 && st.items.length === 2, `approving: ${JSON.stringify(st)}`);
    check(box.find("#focus_note").val() === "Edited note." && !box.find("#focus_approve").length, "not redrawn after approving");
    check(box.text().includes("Also sent with it, as repeat offenders:") && box.text().includes("in the prompt"), "the repeat offender in the prompt is not shown");
    box.find("#focus_standing").prop("checked", false).trigger("change");
    check(p.focus.standing === false && !box.text().includes("Also sent with it"), "Keep repeat offenders does not switch off");
    box.find("#focus_standing").prop("checked", true).trigger("change");
    box.find("#focus_note").val("Hand-edited.").trigger("change"); await tick();
    check(focus.peekFocusState().note === "Hand-edited.", "the live note cannot be edited");
    box.find("#focus_every").val("3").trigger("change");
    check(p.focus.every === 5, `every went below 5 (${p.focus.every})`);
    for (const k of ["drift", "motifs", "slop"]) box.find(`#focus_check_${k}`).prop("checked", false).trigger("change");
    check(p.focus.checks.slop === true && box.find("#focus_check_slop").is(":checked"), "all three checks could be turned off");
    box.find(".focus_item_remove").first().trigger("click"); await tick();
    check(focus.peekFocusState().items.length === 1, "a finding could not be forgotten");
    box.find("#focus_clear_note").trigger("click"); await tick();
    check(focus.peekFocusState().note === "" && !box.find("#focus_clear_note").length, "the note could not be taken out");
    clicks += 6;
    if (failures === failedBefore) console.log("  ✓ Focus: review, approve with edits, live note, limits, forgetting a finding");

    // The plot focus: drawn and working with the drift audits off.
    const plotBefore = failures;
    p.focus.enabled = false;
    switchTab(tabsUI.findIndex(t => t.title === "Focus"));
    check(box.find("#focus_plot_text").length === 1 && box.find("#focus_plot_status").text().startsWith("Off."), "the plot focus is not drawn with the audits off");
    box.find("#focus_plot_on").prop("checked", true).trigger("change"); await tick();
    check(/On, but empty/.test(box.find("#focus_plot_status").text()), `switched on empty: "${box.find("#focus_plot_status").text()}"`);
    box.find("#focus_plot_text").val("The brass ring <and> who wants it").trigger("change"); await tick();
    box.find("#focus_plot_strength").val("thread").trigger("change"); await tick();
    box.find("#focus_plot_end").val("-4").trigger("change"); await tick();
    const plot = focus.peekFocusState().plot;
    check(plot.active && plot.text === "The brass ring <and> who wants it" && plot.strength === "thread" && plot.endAfter === 0, `the plot focus settings: ${JSON.stringify(plot)}`);
    check(/until you switch it off/.test(box.find("#focus_plot_status").text()), "the status does not say it is on");
    box.find("#focus_plot_end").val("12").trigger("change"); await tick();
    check(/12 replies left/.test(box.find("#focus_plot_status").text()), `the count is not shown: "${box.find("#focus_plot_status").text()}"`);
    check(/Enabled/.test(box.find(".mtab-header-badge").text()), "the tab badge ignores an active plot focus");
    clicks += 6;
    if (failures === plotBefore) console.log("  ✓ Plot focus: on/off, text, strength, count, status, works with the audits off");

    // Every reply: drawn with the audits off, on by default, each switch saved, the preview.
    const liveBefore = failures;
    check(box.find("#focus_live_panel").length === 1 && box.find("#focus_live_panel input[type=checkbox]").length === 3, "the every-reply checks are not drawn with the audits off");
    check(["swipes", "repeats", "user"].every(k => box.find(`#focus_live_${k}`).is(":checked")), "the every-reply checks are not on by default");
    box.find("#focus_live_repeats").prop("checked", false).trigger("change"); await tick();
    check(p.focus.live && p.focus.live.repeats === false && p.focus.live.swipes === true && p.focus.live.user === true, `a switch is not saved: ${JSON.stringify(p.focus.live)}`);
    check(/Nothing right now/.test(box.find("#focus_live_preview").text()), `the preview on an empty chat: "${box.find("#focus_live_preview").text()}"`);
    box.find("#focus_live_repeats").prop("checked", true).trigger("change"); await tick();
    check(p.focus.live.repeats === true, "a switch does not turn back on");
    clicks += 2;
    if (failures === liveBefore) console.log("  ✓ Every reply: drawn either way, on by default, switches saved, preview");

    // The prompt editor, with the audits off and on; typing saves the reader's text.
    const editorBefore = failures;
    check(box.find("#focus_prompt_editor textarea").length === 23, `the prompt editor (audits off): ${box.find("#focus_prompt_editor textarea").length} fields`);
    p.focus.enabled = true;
    switchTab(tabsUI.findIndex(t => t.title === "Focus"));
    check(box.find("#focus_prompt_editor textarea").length === 23, "the prompt editor is missing with the audits on");
    box.find("#focus_prompt_editor .pe-enable-toggle").trigger("click");
    box.find('#focus_prompt_editor textarea[data-key="checkSlop"]').val("- [slop] my own check").trigger("input");
    check(p.focus.customPromptsEnabled === true && p.focus.customPrompts && p.focus.customPrompts.checkSlop === "- [slop] my own check", "an edit does not reach the profile");
    box.find("#focus_prompt_editor .btn-reset-all").trigger("click");
    check(p.focus.customPrompts === null, "Reset All Defaults does not clear the edits");
    clicks += 3;
    if (failures === editorBefore) console.log("  ✓ Focus prompts: editor drawn either way, edits saved, reset");

    // Voices: nothing to read without names; with them, each character's early lines and the
    // meter's reading; a line of the reader's own, one hidden, a character left out, a voice
    // taken from later on; the two switches.
    const voiceBefore = failures;
    const voice = await imp("src/vcrp/voice.js");
    const focusTab = tabsUI.findIndex(t => t.title === "Focus");
    const flat = el => el.text().replace(/\s+/g, " ");
    const addonsWere = [...(p.addons || [])];
    p.addons = addonsWere.filter(a => a !== "color");
    switchTab(focusTab);
    check(box.find("#focus_voice_panel").length === 1 && /Dialogue Colors add-on puts on every spoken line .* It is off/.test(flat(box.find("#focus_voice_panel"))), `with the add-on off the panel does not say what it reads: ${flat(box.find("#focus_voice_panel")).slice(0, 300)}`);
    check(/Nothing right now/.test(box.find("#focus_voice_preview").text()), "the preview with nothing to send");
    p.addons.push("color");
    const chatWas = chat.slice();
    chat.length = 0;
    // Forty-five lines, each about another thing (a line that differs only by a number is the same line).
    const THINGS = "anvil barrel candle dagger ember flask gauntlet hammer inkwell jar kettle lantern mallet needle oar pulley quill rope saddle tankard urn vial wagon xylophone yoke zither apron bell chisel drum easel fiddle goblet harp idol jug kiln ladle mug net oven pan quiver rake spade".split(" ");
    for (let i = 0; i < 45; i++) {
        chat.push({ is_user: true, name: "Bob", mes: `(${i}) I ask.` });
        chat.push({ is_user: false, name: "Alice", mes: `Narration ${i}. <font color="#a855f7" title="Mara">"${i < 25 ? `Tch. Do not waste my time with that ${THINGS[i]}, kid.` : `Oh, I am so sorry, please, take all the time you need with the ${THINGS[i]} and then some more of it, okay...`}"</font>` });
    }
    p.focus.checks = { drift: true, motifs: true, slop: true };   // the checks above left only one on
    voice.forgetVoiceReading();
    switchTab(focusTab);
    const row = () => box.find("#focus_voice_panel .focus-voice-char");
    check(row().length === 1 && /Mara/.test(row().find("summary").text()) && /45 lines/.test(flat(row().find("summary"))), `a character with named lines is not listed: ${flat(row().find("summary"))}`);
    check(/drifting \d+/.test(flat(row().find("summary"))) && /Since their earliest lines: .*lines run longer/.test(flat(row())), `the meter's reading is not shown: ${flat(row()).slice(0, 260)}`);
    check(row().find(".focus-voice-drop").length === 4 && /"Tch\. Do not waste my time with that anvil, kid\."/.test(flat(row())), "her four earliest lines are not listed");
    check(/\[VOICES\][\s\S]*- Mara: "Tch\. Do not waste my time with that anvil, kid\." \| "Tch\. Do not waste my time with that barrel, kid\."/.test(box.find("#focus_voice_preview").text()), `the preview: ${box.find("#focus_voice_preview").text().slice(0, 300)}`);
    row().attr("open", "");   // the reader has her card open
    row().find(".focus-voice-line").val("Move, or be moved.");
    row().find(".focus-voice-add").trigger("click"); await tick();
    let mara = voice.voiceCharacters()[0];
    check(mara.anchors[0].own && mara.anchors[0].text === "Move, or be moved." && mara.anchors.length === 4 && row().attr("open") !== undefined, `a line of the reader's own goes first, and her card stays open: ${JSON.stringify(mara.anchors.map(a => a.text))}`);
    row().find(".focus-voice-drop[data-own='0']").first().trigger("click"); await tick();
    mara = voice.voiceCharacters()[0];
    check(mara.hidden === 1 && !mara.anchors.some(a => /anvil/.test(a.text)) && mara.anchors.some(a => /dagger/.test(a.text)) && /Show 1 hidden line/.test(flat(row())), `a hidden line gives way to the next: ${JSON.stringify(mara.anchors.map(a => a.text))}`);
    row().find(".focus-voice-unhide").trigger("click"); await tick();
    check(voice.voiceCharacters()[0].hidden === 0, "hidden lines do not come back");
    row().find(".focus-voice-off").trigger("click"); await tick();
    check(voice.voiceCharacters()[0].off === true && /Nothing right now/.test(box.find("#focus_voice_preview").text()) && /Send their lines again/.test(flat(row())), "a character left out is still sent");
    row().find(".focus-voice-off").trigger("click"); await tick();
    row().find(".focus-voice-now").trigger("click"); await tick();
    check(voice.voiceCharacters()[0].since === true && /voice taken from later in the story/.test(flat(row())) && row().find(".focus-voice-first").length === 1, "This is their voice now does not move her voice");
    check(!voice.voiceCharacters()[0].anchors.some(a => !a.own && /Tch/.test(a.text)), "her anchors still come from her first lines");
    row().find(".focus-voice-first").trigger("click"); await tick();
    check(voice.voiceCharacters()[0].since === false, "Back to their first lines does not go back");
    // Add with the line still to write: said, and the name typed so far stays in its box.
    box.find("#focus_voice_new_name").val("Jonah");
    box.find("#focus_voice_new_add").trigger("click"); await tick();
    check(box.find("#focus_voice_new_name").val() === "Jonah" && !voice.voiceCharacters().some(c => c.name === "Jonah"), "Add with one box empty wipes what was typed in the other");
    box.find("#focus_voice_new_line").val("Boats don't lie to you, people do.");
    box.find("#focus_voice_new_add").trigger("click"); await tick();
    check(voice.voiceCharacters().some(c => c.name === "Jonah" && c.total === 0 && c.anchors[0].own), "a character with no lines yet cannot be given one");
    box.find("#focus_voice_anchors").prop("checked", false).trigger("change");
    check(p.focus.voice && p.focus.voice.anchors === false && voice.voiceAnchorLines() === "", "the anchors switch is not saved");
    box.find("#focus_voice_meter").prop("checked", false).trigger("change");
    check(p.focus.voice.meter === false && p.focus.voice.anchors === false, "the meter switch is not saved");
    box.find("#focus_voice_anchors").prop("checked", true).trigger("change");
    box.find("#focus_voice_meter").prop("checked", true).trigger("change");
    check(/The next audit runs after the next reply: the drift meter reads Mara as drifting/.test(flat(box.find("#focus_status"))), `the status does not say what the meter decided: ${flat(box.find("#focus_status"))}`);
    clicks += 11;
    if (failures === voiceBefore) console.log("  ✓ Voices: what it reads, early lines and the meter, a line of your own, hide, leave out, a voice from later, the switches, the audit's schedule");

    // An audit that applied itself: shown with what it found, Undo puts everything back and
    // leaves it waiting for review; the switch.
    const appliedBefore = failures;
    delete globalThis.__ST__.chat_metadata.vcrp_focus;
    Object.assign(focus.focusState(), {
        note: "Stop the purple prose.", noteAt: 5, nextId: 2, items: [{ id: "F1", kind: "slop", text: "purple prose", times: 1, last: 5 }],
        applied: { at: 5, before: { note: "Old note.", noteAt: 1, items: [], nextId: 1 }, audit: { recurring: [], findings: [{ kind: "slop", text: "purple prose" }], note: "Stop the purple prose.", at: 5, replies: 20 } },
    });
    switchTab(focusTab);
    check(box.find("#focus_applied_panel").length === 1 && /Applied by itself/.test(flat(box.find("#focus_applied_panel"))) && /Stop the purple prose\./.test(flat(box.find("#focus_applied_panel"))) && !box.find("#focus_approve").length, "an audit that applied itself is not shown");
    box.find("#focus_applied_undo").trigger("click"); await tick();
    const undone = focus.peekFocusState();
    check(undone.note === "Old note." && undone.items.length === 0 && undone.pending && undone.pending.note === "Stop the purple prose." && !undone.applied, `Undo: ${JSON.stringify(undone)}`);
    check(!box.find("#focus_applied_panel").length && box.find("#focus_pending_note").val() === "Stop the purple prose.", "after Undo the audit is not waiting for review");
    box.find("#focus_discard").trigger("click"); await tick();
    check(box.find("#focus_auto_apply").is(":checked"), "applying by itself is not on by default");
    box.find("#focus_auto_apply").prop("checked", false).trigger("change");
    check(p.focus.autoApply === false && focus.focusSettings().autoApply === false, "the switch is not saved");
    box.find("#focus_auto_apply").prop("checked", true).trigger("change");
    clicks += 3;
    if (failures === appliedBefore) console.log("  ✓ Focus: an audit that applied itself is shown, Undo puts it back to waiting, the switch");

    chat.length = 0;
    chat.push(...chatWas);
    p.addons = addonsWere;
    delete globalThis.__ST__.chat_metadata.vcrp_voice;
    delete globalThis.__ST__.chat_metadata.vcrp_focus;
    voice.forgetVoiceReading();
}
// The Plot tab: an arc started by hand, reworded and ended; beats queued, fired, moved and taken
// out; the open ends read from the chat's World States, one made a beat, one set aside.
{
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ Plot: ${what}`); } };
    const before = failures;
    const tick = () => new Promise(r => setTimeout(r, 5));
    const ARC = await imp("src/vcrp/arc.js");
    const BT = await imp("src/vcrp/beats.js");
    const TH = await imp("src/vcrp/threads.js");
    const shot = await imp("src/vcrp/oneShot.js");
    const meta = globalThis.__ST__.chat_metadata;
    const box = $("#ps_stage_content");
    const flat = el => el.text().replace(/\s+/g, " ");
    const plotTab = tabsUI.findIndex(t => t.title === "Plot");
    for (const k of ["vcrp_arc", "vcrp_beats", "vcrp_threads", "vcrp_oneshot"]) delete meta[k];
    const chatWas = chat.slice();
    chat.length = 0;
    const world = threads => `<Blocks>\n<World_State>\n**📅 Time:** Day 1 | **🌤 Loc:** The pier | **🌡 Wx:** Rain\n---\n**🔥 Unresolved Threads:**\n${threads.map(t => `* ${t}`).join("\n")}\n**🌱 Planted Seeds:** the cracked locket | Mara's mother | 1 turn\n**⏳ Consequence Timers:** Bob skipped the rent | the landlord escalates | 2 turns\n**🎯 Arc Phase:** Setup\n</World_State>\n</Blocks>`;
    for (let i = 1; i <= 22; i++) {
        chat.push({ is_user: true, name: "Bob", mes: `(${i}) I ask.` });
        chat.push({ is_user: false, name: "Alice", mes: `Reply ${i}.\n${world(i < 22 ? ["Who sent the unsigned letter?", "Jonah's debt to the harbourmaster"] : ["Who sent the unsigned letter?"])}` });
    }
    TH.forgetThreadReading();
    switchTab(plotTab);
    check(plotTab >= 0 && box.find("#plot_arc_panel").length === 1 && box.find("#plot_beat_panel").length === 1 && box.find("#plot_thread_panel").length === 1, "the three panels are not drawn");
    check(/No arc is running/.test(flat(box.find("#plot_arc_panel"))) && /Nothing set/.test(box.find(".mtab-header-badge").text()), "an empty chat's arc panel");

    // An arc, by hand.
    box.find("#plot_new_genre").val("mystery").trigger("change");
    box.find("#plot_new_tone").val("tense").trigger("input");
    box.find("#plot_new_start").trigger("click"); await tick();
    check(ARC.arcs().current === null, "an arc started without a premise");
    box.find("#plot_new_premise").val("The harbour freezes over and the town turns on its smugglers.").trigger("input");
    box.find("#plot_new_opens").val("Ice locks the boats in overnight.").trigger("input");
    box.find("#plot_new_start").trigger("click"); await tick(); await tick();
    let cur = ARC.arcs().current;
    check(cur && cur.genre === "Mystery / Thriller" && cur.tone === "tense" && /^The harbour freezes over/.test(cur.premise), `the arc from the form: ${JSON.stringify(cur)}`);
    check(shot.oneShot().text === "Ice locks the boats in overnight." && /Going with your next message: Ice locks the boats in overnight\./.test(flat(box.find("#plot_beat_panel"))), "its opening move is not in the box, or the Beats panel does not say so");
    check(box.find("#plot_arc_current").length === 1 && box.find("#plot_arc_premise").val() === cur.premise && /Running now, for 0 replies/.test(flat(box.find("#plot_arc_current"))), "the running arc is not shown");
    box.find("#plot_arc_title").val("The Long Freeze").trigger("change"); await tick();
    box.find("#plot_arc_tone").val("tense, dry").trigger("change"); await tick();
    check(ARC.arcs().current.title === "The Long Freeze" && ARC.arcs().current.tone === "tense, dry" && /The Long Freeze/.test(box.find(".mtab-header-badge").text()), "the running arc cannot be reworded");
    check(ARC.arcBlock().includes('The story\'s current arc: "The Long Freeze".'), "the block does not carry the edit");
    box.find("#plot_arc_end").trigger("click"); await tick();
    check(ARC.arcs().current === null && ARC.arcs().past.length === 1 && /Earlier arcs \(1\)/.test(flat(box.find("#plot_arc_panel"))), "End this arc does not end it");

    // Beats.
    box.find(".plot-beat-drop").first().trigger("click"); await tick();
    check(shot.oneShot().text === "" && BT.beatQueue().next === null, "the opening move cannot be taken back out");
    box.find("#plot_beat_new").val("The landlord finds the letter.");
    box.find("#plot_beat_add").trigger("click"); await tick();
    box.find("#plot_beat_new").val("Jonah's boat is found empty.");
    box.find("#plot_beat_after").val("3");
    box.find("#plot_beat_add").trigger("click"); await tick();
    check(BT.beatQueue().waiting.length === 2 && /Waits for a tap/.test(flat(box.find(".plot-beat").eq(0))) && /Fires by itself in 3 replies/.test(flat(box.find(".plot-beat").eq(1))), `two beats queued: ${JSON.stringify(BT.beatQueue().waiting)}`);
    box.find(".plot-beat-down").first().trigger("click"); await tick();
    check(BT.beatQueue().waiting[0].text === "Jonah's boat is found empty.", "a beat cannot be moved");
    // Rewording a beat saves it where it stands: what is half typed in the box for a new one stays.
    box.find("#plot_beat_new").val("Half typed, not queued yet");
    box.find(".plot-beat-text").first().val("Jonah's boat drifts in empty.").trigger("change"); await tick();
    check(BT.beatQueue().waiting[0].text === "Jonah's boat drifts in empty.", "a beat cannot be reworded");
    check(box.find("#plot_beat_new").val() === "Half typed, not queued yet", "rewording a beat wipes the box for a new one");
    box.find("#plot_beat_new").val("");
    box.find(".plot-beat-fire").first().trigger("click"); await tick();
    check(shot.oneShot().text === "Jonah's boat drifts in empty." && BT.beatQueue().next && /Going with your next message/.test(flat(box.find("#plot_beat_panel"))), "a beat is not fired into the box");

    // Open ends.
    const tp = () => box.find("#plot_thread_panel");
    check(tp().find(".plot-thread").length === 3 && /Open threads \(1\)/.test(flat(tp())) && /Consequence timers \(1\)/.test(flat(tp())) && /Planted seeds \(1\)/.test(flat(tp())), `the open ends are not listed: ${flat(tp()).slice(0, 400)}`);
    check(/open 21 replies/.test(flat(tp())) && /overdue by 19 replies/.test(flat(tp())) && /planted 21 replies ago/.test(flat(tp())), `their ages: ${flat(tp()).slice(300, 900)}`);
    check(/Left the list \(1\)/.test(flat(tp())) && /Jonah's debt to the harbourmaster/.test(flat(tp().find("details"))), "the thread that left the list is not shown");
    tp().find(".plot-thread-back").trigger("click"); await tick();
    check(BT.beatQueue().waiting[0].text === "Pick this dropped thread back up: Jonah's debt to the harbourmaster", `a dropped thread is not made a beat: ${JSON.stringify(BT.beatQueue().waiting[0])}`);
    tp().find(".plot-thread-beat").first().trigger("click"); await tick();
    check(/^(Bring this open thread forward|Let this consequence land|Pay off what this set up): /.test(BT.beatQueue().waiting[0].text), "an open end is not made a beat");
    const keyBefore = TH.threadLedger().open.filter(i => i.ignored).length;
    tp().find(".plot-thread-ignore").first().trigger("click"); await tick();
    check(TH.threadLedger().open.filter(i => i.ignored).length === keyBefore + 1 && /Remind again/.test(flat(tp())), "an open end cannot be set aside");
    tp().find("#plot_thread_nudge").prop("checked", false).trigger("change");
    check(p.plot && p.plot.threadNudges === false && TH.threadsNudge() === "", "the reminders' switch is not saved");
    box.find("#plot_thread_nudge").prop("checked", true).trigger("change");
    clicks += 14;
    if (failures === before) console.log("  ✓ Plot: an arc by hand with its opening move, reworded, ended; beats queued, moved, reworded, fired; the open ends with their ages, one picked back up, one made a beat, one set aside, the switch");

    chat.length = 0;
    chat.push(...chatWas);
    for (const k of ["vcrp_arc", "vcrp_beats", "vcrp_threads", "vcrp_oneshot"]) delete meta[k];
    TH.forgetThreadReading();
}
// The dock under its headings, the all-tabs menu, and the blocks editor (its pencil on a card,
// its button in the BLOCKS tab, a character taken out of the scene, the edit saved).
{
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ Layout and editor: ${what}`); } };
    const before = failures;
    const tick = () => new Promise(r => setTimeout(r, 5));
    const tabsMod = await imp("src/ui/tabs.js");
    const BE = await imp("src/vcrp/blocksEditor.js");
    const { buildBlocksCard, extractBlocks } = await imp("src/blocks/render.js");
    const { meguminRenderRegistry } = await imp("src/features/blocks/registry.js");
    const box = $("#ps_stage_content");
    const dock = $("#ps_dynamic_dots");

    // The dock: every tab a dot, in the layout's order, three headings between them.
    switchTab(tabsUI.findIndex(t => t.title === "Focus"));
    const order = dock.children(".sidebar-step").map(function () { return $(this).attr("title"); }).get();
    check(dock.children(".dock-group-label").length === 3 && dock.children(".dock-group-label").map(function () { return $(this).text().trim(); }).get().join() === "Story,Long stories,Helpers", `the headings: ${dock.children(".dock-group-label").text()}`);
    check(order.length === tabsUI.length && order[0] === "Model Setup" && order.at(-1) === "Global Settings" && order.indexOf("Memory") < order.indexOf("Helper") && order.indexOf("BLOCKS") < order.indexOf("Memory"), `the dots, grouped: ${order}`);
    check(dock.find(".sidebar-step.active").attr("title") === "Focus" && dock.find(".sidebar-step.active span").text() === "Focus", "the open tab is not the lit one");
    check(dock.find('.sidebar-step[title="PRESETS & COT"] span').text() === "Presets & CoT" && dock.find('.sidebar-step[title="NPCs Bank"] span').text() === "NPC Bank", "a dot does not show its label");
    // (The click on a dot is index.js's handler, which goes by the dot's id: its tab's place in the list.)
    check(tabsUI.every((t, i) => dock.find(`#dot_${i}`).attr("title") === t.title), "a dot's id is not its tab's place in the list");
    // The all-tabs menu: a dialog with every tab under its heading; a tap opens the tab.
    check(dock.children("#ps_dock_menu").length === 1 && !dock.children("#ps_dock_menu").hasClass("sidebar-step"), "the all-tabs button is missing, or counts as a tab");
    dock.children("#ps_dock_menu").trigger("click");
    let menu = document.getElementById("vcrp_tab_menu");
    check(menu && menu.tagName === "DIALOG" && menu.hasAttribute("open") && menu.querySelectorAll(".vcrp-tab-menu-item").length === tabsUI.length, `the menu: ${menu && menu.querySelectorAll(".vcrp-tab-menu-item").length} of ${tabsUI.length} tabs`);
    check(menu && /Story[\s\S]*Presets & CoT[\s\S]*Long stories[\s\S]*Memory[\s\S]*Helpers[\s\S]*Helper[\s\S]*Global Settings/.test(menu.textContent), "the menu is not grouped under the headings");
    [...menu.querySelectorAll(".vcrp-tab-menu-item")].find(b => /Memory/.test(b.textContent)).click();
    check(!document.getElementById("vcrp_tab_menu") && box.find("#vmem_enable").length === 1 && dock.find(".sidebar-step.active").attr("title") === "Memory", "a tap in the menu does not open that tab and close the menu");
    tabsMod.openTabMenu();
    document.querySelector("#vcrp_tab_menu .vcrp-tab-menu-close").click();
    check(!document.getElementById("vcrp_tab_menu"), "the menu does not close");

    // The pencil on a blocks card.
    const ENV = "<Blocks>\n<Scene>\nHere: Mara, +Old Martin\nRemote: Jonah\n</Scene>\n<World_State>\n**📅 Time:** Day 2, dusk | **🌤 Loc:** The pier | **🌡 Wx:** Rain\n\n---\n**👥 NPCs Present:**\n**Mara Voss:**\n* *Outfit:* an oilskin\n* *Mood:* wary\n\n---\n**📡 Off-Screen:**\n* Jonah: mending nets\n</World_State>\n<Bonds>\nMara Voss: Affection: 48/100 (=)\n</Bonds>\n</Blocks>";
    let opened = 0;
    const card = buildBlocksCard(extractBlocks(`Prose.\n\n${ENV}`, meguminRenderRegistry()), { onEdit: () => { opened++; } });
    check(card.querySelector(".meg-blocks-edit") && card.querySelector(".meg-blocks-tabs").lastElementChild.classList.contains("meg-blocks-collapse"), "the pencil is not on the card, beside the fold control");
    card.querySelector(".meg-blocks-edit").click();
    check(opened === 1, "the pencil does not open the editor");
    check(!buildBlocksCard(extractBlocks(`Prose.\n\n${ENV}`, meguminRenderRegistry()), { preview: true, onEdit: () => {} }).querySelector(".meg-blocks-edit") && !buildBlocksCard(extractBlocks(`Prose.\n\n${ENV}`, meguminRenderRegistry()), {}).querySelector(".meg-blocks-edit"), "a preview, or a card with nothing to open, has a pencil");

    // The editor: nothing to edit; then a reply with blocks. (The pass that clicks every button
    // in every tab pressed the BLOCKS tab's Edit, on the suite's own chat: that one goes first.)
    document.getElementById("vcrp_blocks_editor")?.remove();
    const chatWas = chat.slice();
    chat.length = 0;
    chat.push({ is_user: true, name: "Bob", mes: "hello" }, { is_user: false, name: "Alice", mes: "No blocks yet." });
    check(BE.openBlocksEditor() === false && !document.getElementById("vcrp_blocks_editor"), "the editor opens on a chat with no blocks");
    chat.push({ is_user: true, name: "Bob", mes: "I ask." }, { is_user: false, name: "Alice", mes: `Mara looks away.\n\n${ENV}`, swipes: [`Mara looks away.\n\n${ENV}`], swipe_id: 0 });
    switchTab(tabsUI.findIndex(t => t.title === "BLOCKS"));
    check(box.find("#blk_edit_state").length === 1, "the BLOCKS tab has no Edit button");
    box.find("#blk_edit_state").trigger("click");
    let ed = document.getElementById("vcrp_blocks_editor");
    check(ed && ed.tagName === "DIALOG" && ed.hasAttribute("open") && ed.querySelectorAll("textarea.vcrp-be-area").length === 3, `the editor: ${ed && ed.querySelectorAll("textarea.vcrp-be-area").length} boxes`);
    check(ed && /In the scene/.test(ed.textContent) && [...ed.querySelectorAll(".vcrp-be-remove")].map(b => b.getAttribute("data-name")).join() === "Mara,Old Martin,Jonah" && /World State/.test(ed.textContent) && /Bonds/.test(ed.textContent), `who is in the scene, and each block by its name: ${ed && ed.textContent.replace(/\s+/g, " ").slice(0, 200)}`);
    check(ed.querySelectorAll("textarea.vcrp-be-area")[0].value === "Here: Mara, +Old Martin\nRemote: Jonah" && /^\*\*📅 Time:\*\* Day 2, dusk/.test(ed.querySelectorAll("textarea.vcrp-be-area")[1].value), "a box does not hold its block's text");
    // The reader's own edit, then a tap on Remove: both are kept.
    ed.querySelectorAll("textarea.vcrp-be-area")[2].value = "Mara Voss: Affection: 55/100 (=)";
    ed.querySelector('.vcrp-be-remove[data-name="Mara"]').click();
    ed = document.getElementById("vcrp_blocks_editor");
    check(ed.querySelectorAll("textarea.vcrp-be-area")[0].value === "Here: +Old Martin\nRemote: Jonah" && !/Mara Voss:\*\*/.test(ed.querySelectorAll("textarea.vcrp-be-area")[1].value) && /\* Mara: left the scene/.test(ed.querySelectorAll("textarea.vcrp-be-area")[1].value)
        && ed.querySelectorAll("textarea.vcrp-be-area")[2].value === "Mara Voss: Affection: 55/100 (=)" && ![...ed.querySelectorAll(".vcrp-be-remove")].some(b => b.getAttribute("data-name") === "Mara"), "Remove does not take her out of the scene, or loses what was typed");
    ed.querySelector(".vcrp-be-add-name").value = "Ren";
    ed.querySelector(".vcrp-be-add").click();
    ed = document.getElementById("vcrp_blocks_editor");
    check(ed.querySelectorAll("textarea.vcrp-be-area")[0].value === "Here: +Old Martin, Ren\nRemote: Jonah", "someone cannot be brought in");
    check(chat[3].mes === `Mara looks away.\n\n${ENV}`, "the reply changed before Save");
    ed.querySelector(".vcrp-be-save").click(); await tick(); await tick();
    check(!document.getElementById("vcrp_blocks_editor") && /Here: \+Old Martin, Ren/.test(chat[3].mes) && /Affection: 55\/100/.test(chat[3].mes) && /\* Mara: left the scene/.test(chat[3].mes) && chat[3].mes.startsWith("Mara looks away.\n\n<Blocks>") && chat[3].swipes[0] === chat[3].mes, `Save does not write the blocks under the reply: ${chat[3].mes.slice(0, 160)}`);
    BE.openBlocksEditor();
    document.querySelector("#vcrp_blocks_editor .vcrp-be-close").click();
    check(!document.getElementById("vcrp_blocks_editor"), "Cancel does not close the editor");
    clicks += 12;
    if (failures === before) console.log("  ✓ Layout and editor: the dock under three headings, labels, the all-tabs menu; the pencil on a card, the BLOCKS tab's button, the editor's boxes, a character taken out and one brought in, Save and Cancel");
    chat.length = 0;
    chat.push(...chatWas);
}
// What's new after an update: a card on Global Settings and a dot on the gear until "Got it".
{
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ What's new: ${what}`); } };
    const before = failures;
    const gs = extension_settings.VCRP.globalSettings;
    const gear = tabsUI.findIndex(t => t.title === "Global Settings");
    switchTab(gear);
    check(!$("#vcrp_whats_new").length, "shown on a fresh install");
    delete gs.whatsNewSeen;
    switchTab(gear);
    check($("#vcrp_whats_new").length === 1 && /re-import/.test($("#vcrp_whats_new").text()), "not shown after an update");
    const dot = () => $(`#dot_${gear}`);
    check(dot().length === 1 && dot().hasClass("has-notice"), "no dot on the settings gear");
    $("#vcrp_whats_new_ok").trigger("click");
    await new Promise(r => setTimeout(r, 5));
    check(!$("#vcrp_whats_new").length && gs.whatsNewSeen, "Got it does not dismiss it");
    check(!dot().hasClass("has-notice"), "the dot stays after Got it");
    clicks += 1;
    if (failures === before) console.log("  ✓ What's new: hidden on a fresh install, shown after an update, Got it dismisses it");
}
// Setup Check, when the latest reply shows no thinking block (10.0.0-vcrp.26): what its answer
// carried is said, and can be copied; where the clipboard is out of reach (an http page on a
// phone) it is shown to copy by hand. A reply with its thinking block is offered nothing.
{
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ Thinking details: ${what}`); } };
    const before = failures;
    const gear = tabsUI.findIndex(t => t.title === "Global Settings");
    const chatWas = chat.slice();
    const cc = ctx.chatCompletionSettings;
    const ccWas = { ...cc };
    const cotWas = state.localProfile.cotEnabled;
    state.localProfile.cotEnabled = false;
    Object.assign(cc, { chat_completion_source: "nanogpt", nanogpt_model: "google/gemini-4-argon", show_thoughts: true, reasoning_effort: "high", prompts: [{ identifier: "main", content: "[[blocks]] [[THINK]]" }] });
    chat.length = 0;
    chat.push({ is_user: false, mes: "A greeting.", name: "Alice" }, { is_user: true, mes: "hello", name: "Bob" },
        { is_user: false, mes: "Alice smiles.", name: "Alice", extra: { vcrp_finish: { done: true, reason: "stop", ended: "done", text: 13, think: 0, model: "google/gemini-4-argon", source: "nanogpt" } } });
    switchTab(gear);
    const btn = () => $(".vcrp-health-copy-thinking");
    check(btn().length === 1, "no Copy thinking details button on a reply with no thinking block");
    check(/No thinking came back with your last reply/.test($(".vcrp-health-recheck").closest(".mtab-panel").text()), "Setup Check does not say that no thinking came back");
    btn().trigger("click");
    await new Promise(r => setTimeout(r, 5));
    const dlg = w.document.querySelector("dialog.vcrp-text-dialog");
    const text = dlg ? dlg.querySelector("textarea").value : "";
    check(/^VCRP thinking details \(10\.0\.0-vcrp\.\d+\)\nconnection: nanogpt google\/gemini-4-argon/.test(text) && /token counts: none sent/.test(text) && !text.includes("Alice smiles"), `the details are not shown to copy by hand, or carry the chat's text: ${text.slice(0, 80)}`);
    if (dlg) dlg.querySelector(".vcrp-dlg-close").dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    check(!w.document.querySelector("dialog.vcrp-text-dialog"), "the dialog stays after Close");
    chat[2].mes = "<think>plan</think>Alice smiles.";
    switchTab(gear);
    check(btn().length === 0 && !/No thinking came back/.test($(".vcrp-health-recheck").closest(".mtab-panel").text()), "the button or the line is there for a reply that has its thinking block");
    chat.length = 0;
    chat.push(...chatWas);
    for (const k of Object.keys(cc)) delete cc[k];
    Object.assign(cc, ccWas);
    state.localProfile.cotEnabled = cotWas;
    clicks += 2;
    if (failures === before) console.log("  ✓ Thinking details: said and offered on a reply with no thinking block, shown to copy by hand, neither on a reply that has it");
}
// Pura Director: the panel appears with a Pura engine (Original with Pura's own controls,
// Adapted without them), settings save, randomisers stop at two (the Director's Cut alone);
// the BLOCKS tab lists Pura's trackers apart, and a reply's Pura block is drawn with Pura's card.
{
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ Pura: ${what}`); } };
    const before = failures;
    const tick = () => new Promise(r => setTimeout(r, 5));
    const box = $("#ps_stage_content");
    const presetsTab = tabsUI.findIndex(t => t.title === "PRESETS & COT");
    const keepMode = p.mode;
    p.pura = {};
    p.mode = "pura-original";
    switchTab(presetsTab);
    const btn = () => box.find('.ws-nav-btn[data-target="sec-pura"]');
    check(btn().length === 1 && !/display:\s*none/.test(btn().attr("style") || ""), "no Pura Director button with a Pura engine selected");
    btn().trigger("click");
    check(box.find("#sec-pura").is(":visible") || box.find("#sec-pura").css("display") !== "none", "the Pura section does not open");
    check(box.find("#pura_user").length === 1 && box.find("#pura_formatting").length === 1 && box.find("#pura_genre").length === 1, "Original: Pura's own controls missing");
    box.find("#pura_voice").val("random").trigger("change");
    box.find("#pura_formatting").prop("checked", false).trigger("change");
    check(p.pura.voice === "random" && p.pura.formatting === false, `settings not saved: ${JSON.stringify(p.pura)}`);
    box.find('.pura_rand[data-key="chaos"]').prop("checked", true).trigger("change"); await tick();
    box.find('.pura_rand[data-key="pressure"]').prop("checked", true).trigger("change"); await tick();
    check(JSON.stringify(p.pura.randomisers) === '["chaos","pressure"]' && box.find('.pura_rand[data-key="kink"]').is(":disabled"), `two randomisers, then the rest locked: ${JSON.stringify(p.pura.randomisers)}`);
    box.find('.pura_rand[data-key="chaos"]').prop("checked", false).trigger("change"); await tick();
    box.find('.pura_rand[data-key="pressure"]').prop("checked", false).trigger("change"); await tick();
    box.find('.pura_rand[data-key="directorsCut"]').prop("checked", true).trigger("change"); await tick();
    check(JSON.stringify(p.pura.randomisers) === '["directorsCut"]' && box.find('.pura_rand[data-key="chaos"]').is(":disabled"), "the Director's Cut stands alone");
    p.mode = "pura-adapted";
    switchTab(presetsTab);
    btn().trigger("click");
    check(box.find("#pura_user").length === 0 && box.find("#pura_formatting").length === 0 && box.find("#pura_voice").length === 1 && box.find("#pura_gooner").length === 1, "Adapted: Pura's formatting controls hidden, its own extras kept");
    p.mode = "v10-core";
    switchTab(presetsTab);
    check(/display:\s*none/.test(btn().attr("style") || ""), "the Pura button shows with a VCRP engine");

    // BLOCKS: Pura's trackers in a group of their own.
    switchTab(tabsUI.findIndex(t => t.title === "BLOCKS"));
    check(box.text().includes("Pura's trackers") && box.find(".blk-pool").last().find(".blk-add").length >= 17, `Pura's trackers not listed apart (${box.find(".blk-pool").last().find(".blk-add").length})`);

    // A reply's Pura block, drawn with Pura's card.
    const { extractBlocks, buildBlocksCard } = await imp("src/blocks/render.js");
    const { meguminRenderRegistry } = await imp("src/features/blocks/registry.js");
    const mes = "Prose.\n<Blocks>\n<Pura_Events>\n[EVENT|⚠️ THREAT|Okafor wants paying|Friday]\ncontext: the ring\n[/EVENT]\n</Pura_Events>\n</Blocks>";
    const found = extractBlocks(mes, meguminRenderRegistry());
    const card = buildBlocksCard(found, { document: w.document });
    const html = card && (card.outerHTML || String(card));
    check(found.length === 1 && /Okafor wants paying/.test(html || "") && /⏳ Friday/.test(html || ""), "a Pura block is not drawn with Pura's card");
    // The card keeps its touches: a sideways scroll on it never reaches SillyTavern's swipe gesture.
    w.document.body.appendChild(card);
    let swipeSaw = 0;
    const saw = () => { swipeSaw++; };
    for (const type of ["touchstart", "touchmove", "touchend"]) w.document.addEventListener(type, saw);
    const inner = card.querySelector("*") || card;
    for (const type of ["touchstart", "touchmove", "touchend"]) inner.dispatchEvent(new w.Event(type, { bubbles: true }));
    for (const type of ["touchstart", "touchmove", "touchend"]) w.document.removeEventListener(type, saw);
    card.remove();
    check(card.getAttribute("data-swipe-ignore") === "true" && swipeSaw === 0, `the blocks card lets a touch through to the swipe gesture (${swipeSaw})`);
    // Reply length (Memory tab): Pura Original's own length; thinking length does not apply.
    p.mode = "pura-original";
    p.pura = { length: "flexible" };
    switchTab(tabsUI.findIndex(t => t.title === "Memory"));
    check(box.find("#vmem_len_pura").length === 1 && box.find("#vmem_len").length === 0 && !box.find("#vmem_think").is(":disabled"), "Reply length: Pura Original's length row, thinking length live");
    box.find("#vmem_len_pura").val("short").trigger("change");
    check(p.pura.length === "short", "Reply length: the story length does not reach Pura's setting");
    p.mode = "pura-adapted";
    switchTab(tabsUI.findIndex(t => t.title === "Memory"));
    check(box.find("#vmem_len").length === 1 && box.find("#vmem_len_pura").length === 0 && !box.find("#vmem_think").is(":disabled"), "Reply length: Adapted uses Story Config's length, thinking length live");

    // Overlap hints: a block and its Pura twin together; VCRP's HTML add-on and Pura's HTML.
    const keepOrder = [...p.blockStack.order];
    p.blockStack.order = ["bonds", "pura_relationship", "pura_npc"];
    switchTab(tabsUI.findIndex(t => t.title === "BLOCKS"));
    check(box.find(".blk-overlap").length === 2 && /Relationships/.test(box.find(".blk-overlap").first().text() + box.find(".blk-overlap").last().text()), `overlap hints: ${box.find(".blk-overlap").length}`);
    p.blockStack.order = keepOrder;
    const keepAddons = p.addons;
    p.addons = ["html"];
    switchTab(presetsTab);
    btn().trigger("click");
    check(box.find("#pura_html_overlap").length === 1, "Pura panel: no note that VCRP's HTML add-on is on too");
    p.addons = keepAddons;

    // Dev Mode: no copy of a Pura engine on offer, and a note saying why.
    const { renderDevMode } = await imp("src/ui/devmode.js");
    renderDevMode("engines");
    const stage = $("#ps_stage_content");
    check(stage.find("#dev_pura_note").length === 1 && !/Pura Director/.test(stage.find(".dev-grid").last().text()), "Dev Mode: Pura engines offered for copying, or no note");

    p.mode = keepMode;
    clicks += 14;
    if (failures === before) console.log("  ✓ Pura: panel per engine, settings saved, randomiser limits, BLOCKS group, Pura's card in the chat (touches kept from the swipe gesture), reply length, overlap hints, Dev Mode");
}
// The Dialogue Colors list (Global Toggles & Add Ons, with the add-on on), Story Config's
// Tense field, and wide content in a message keeping a sideways scroll from the swipe gesture.
{
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ Colors / Tense / wide content: ${what}`); } };
    const before = failures;
    const tick = () => new Promise(r => setTimeout(r, 5));
    const box = $("#ps_stage_content");
    const meta = globalThis.__ST__.chat_metadata;
    const keepAddons = p.addons;
    const globalTab = tabsUI.findIndex(t => t.title === "Global Toggles & Add Ons");
    p.addons = (p.addons || []).filter(a => a !== "color");
    meta.vcrp_colors = { names: { mara: { name: "Mara", color: "#ff69b4" }, jonah: { name: "Jonah", color: "#abc" } } };
    switchTab(globalTab);
    check(box.find("#vcrp_colors_panel").length === 0, "the colors list shows with the add-on off");
    p.addons = [...p.addons, "color"];
    switchTab(globalTab);
    const rows = () => box.find(".vcrp-color-row");
    check(rows().length === 2 && /Mara/.test(box.find("#vcrp_colors_panel").text()) && rows().last().find(".vcrp-color-pick").val() === "#aabbcc", `the list (${rows().length} rows)`);
    rows().first().find(".vcrp-color-pick").val("#00ff00").trigger("change"); await tick();
    check(meta.vcrp_colors.names.mara.color === "#00ff00", "a new color does not reach the chat's lock");
    rows().last().find(".vcrp-color-forget").trigger("click"); await tick();
    check(!meta.vcrp_colors.names.jonah && rows().length === 1, "Forget does not forget");
    meta.vcrp_colors.names.jonah = { name: "Jonah", color: "#123456" };
    switchTab(globalTab);
    box.find("#vcrp_colors_forget_all").trigger("click"); await tick();
    check(Object.keys(meta.vcrp_colors.names).length === 0 && box.find("#vcrp_colors_empty").length === 1, "Forget all does not empty the list");
    p.addons = keepAddons;
    delete meta.vcrp_colors;

    // Story Config: the Tense field.
    switchTab(tabsUI.findIndex(t => t.title === "PRESETS & COT"));
    check(box.find('.cfg-row[data-key="tense"]').length === 1 && /Tense/.test(box.find('.cfg-row[data-key="tense"]').text()), "no Tense field in Story Config");

    // Pura cost hints: the panel's summary (live) and each setting's line; each Pura tracker's line in BLOCKS.
    const keepMode = p.mode, keepPura = p.pura, keepOrder = [...p.blockStack.order];
    p.mode = "pura-adapted";
    p.pura = {};
    switchTab(tabsUI.findIndex(t => t.title === "PRESETS & COT"));
    box.find('.ws-nav-btn[data-target="sec-pura"]').trigger("click");
    const total = () => box.find("#pura_cost_total").text();
    const first = total();
    check(/tokens cached and ≈ [\d,]+ sent fresh every reply, about \$[\d.]+ a reply once cached on Claude Opus 5\.5/.test(first), `the panel's cost summary: ${first.slice(0, 120)}`);
    check(box.find("#pura_panel .pura-cost").length >= 12 && /Grounded Prose[\s\S]*sent fresh every reply/.test(box.find("#pura_panel").text()), `cost lines: ${box.find("#pura_panel .pura-cost").length}`);
    box.find("#pura_grounded").prop("checked", true).trigger("change"); await tick();
    check(total() !== first, "the summary does not follow a setting");
    box.find("#pura_voice").val("random").trigger("change"); await tick();
    check(/sent fresh every reply/.test(box.find("#pura_cost_voice").text()), "the voice's line does not follow the pick");
    p.blockStack.order = ["pura_scene", "world"];
    switchTab(tabsUI.findIndex(t => t.title === "BLOCKS"));
    check(box.find(".blk-cost").length === 1 && /rules [\d,]+ cached/.test(box.find(".blk-cost").text()) && /Pura's trackers here: ≈ \$/.test(box.find("#blk_pura_cost").text()), `BLOCKS cost lines: ${box.find(".blk-cost").length}`);
    Object.assign(p, { mode: keepMode, pura: keepPura });
    p.blockStack.order = keepOrder;

    // Tone Rules: this chat's, in Global Toggles & Add Ons and in the Pura panel (the same text).
    delete meta.vcrp_tone;
    switchTab(globalTab);
    check(box.find("#global_tone_panel").length === 1 && box.find("#global_tone_closed").length === 1 && !box.find("#global_tone_text").length, "Tone Rules without a chat open: no 'open a chat' note");
    ctx.chatId = "chat-1";
    switchTab(globalTab);
    box.find("#global_tone_on").prop("checked", true).trigger("change");
    box.find("#global_tone_text").val("Bleak. No rescues.").trigger("input"); await tick();
    check(meta.vcrp_tone && meta.vcrp_tone.enabled === true && meta.vcrp_tone.text === "Bleak. No rescues.", `Tone Rules not saved with the chat: ${JSON.stringify(meta.vcrp_tone)}`);
    check(/sent fresh every reply/.test(box.find("#global_tone_cost").text()), "Tone Rules: no cost line");
    const keepToneMode = p.mode;
    p.mode = "pura-adapted";
    switchTab(tabsUI.findIndex(t => t.title === "PRESETS & COT"));
    box.find('.ws-nav-btn[data-target="sec-pura"]').trigger("click");
    check(box.find("#pura_tone_text").val() === "Bleak. No rescues." && box.find("#pura_tone_on").is(":checked") && /Dead Dove Escalation/.test(box.find("#pura_tone_panel").text()), "the Pura panel does not show the same Tone Rules");
    box.find("#pura_tone_text").val("Grim, always.").trigger("input"); await tick();
    switchTab(globalTab);
    check(box.find("#global_tone_text").val() === "Grim, always." && meta.vcrp_tone.text === "Grim, always.", "an edit in the Pura panel does not reach Global Toggles");
    p.mode = keepToneMode;
    delete ctx.chatId;
    delete meta.vcrp_tone;

    // VCRP Quick (wand menu): Tone Rules, the plot focus and Pura's randomisers.
    const quick = await imp("src/vcrp/quickPanel.js");
    const menu = w.document.createElement("div");
    menu.id = "extensionsMenu";
    w.document.body.appendChild(menu);
    quick.vcrpInstallQuickPanel(w.document);
    quick.vcrpInstallQuickPanel(w.document);
    check(menu.querySelectorAll("#vcrp_quick_wand").length === 1 && !w.document.getElementById("vcrp_quick_fab"), "VCRP Quick: not in the wand menu once");
    ctx.chatId = "chat-2";
    meta.vcrp_tone = { enabled: false, text: "Bleak." };
    delete meta.vcrp_focus;   // an earlier check leaves a plot focus on
    const keepQuick = { mode: p.mode, pura: p.pura };
    p.mode = "v10-core";
    w.document.getElementById("vcrp_quick_wand").click();
    const q$ = sel => w.document.querySelector(`#vcrp_quick_overlay ${sel}`);
    // Its own look, whatever style.css the phone has cached: a full-screen layer, the card at the bottom.
    const ov = w.document.getElementById("vcrp_quick_overlay");
    check(ov && ov.style.position === "fixed" && ov.style.top === "0px" && ov.style.bottom === "0px" && ov.style.alignItems === "flex-end" && q$(".vcrp-quick-card").style.maxWidth === "420px" && w.document.getElementById("vcrp-quick-style"), "VCRP Quick: the panel does not carry its own placement and styles");
    check(menu.style.display === "none" || w.$(menu).css("display") === "none", "VCRP Quick: the wand menu is left open behind the panel");
    check(q$(".vcrp-quick-card") && !q$("#vcrp_quick_tone").checked && /appear here while a Pura Director engine/.test(q$(".vcrp-quick-card").textContent), "VCRP Quick: not open, or wrong with a VCRP engine");
    // The one-shot direction box: typing keeps it for the next reply; Clear empties it.
    const shotBox = q$("#vcrp_quick_shot");
    shotBox.value = "She finally tells him.";
    shotBox.dispatchEvent(new w.Event("input", { bubbles: true }));
    shotBox.dispatchEvent(new w.Event("change", { bubbles: true }));
    await tick();
    check(meta.vcrp_oneshot && meta.vcrp_oneshot.text === "She finally tells him." && /Goes out with your next reply/.test(q$("#vcrp_quick_shot_desc").textContent), "VCRP Quick: the one-shot direction is not kept");
    quick.refreshQuickPanel(w.document);
    q$("#vcrp_quick_shot_clear").click(); await tick();
    check(meta.vcrp_oneshot.text === "" && q$("#vcrp_quick_shot").value === "", "VCRP Quick: Clear does not empty the one-shot direction");
    q$("#vcrp_quick_tone").click(); await tick();
    check(meta.vcrp_tone.enabled === true && q$("#vcrp_quick_tone").checked, "VCRP Quick: Tone Rules not switched on");
    q$("#vcrp_quick_cast").click(); await tick();
    check(meta.vcrp_cast_lock && meta.vcrp_cast_lock.enabled === true && q$("#vcrp_quick_cast").checked, "VCRP Quick: Existing cast only not switched on");
    q$("#vcrp_quick_cast").click(); await tick();
    check(meta.vcrp_cast_lock.enabled === false, "VCRP Quick: Existing cast only not switched off");
    q$("#vcrp_quick_plot").click(); await tick(); await tick();
    const { peekFocusState } = await imp("src/vcrp/focus/index.js");
    check(peekFocusState() && peekFocusState().plot && peekFocusState().plot.active === true, "VCRP Quick: plot focus not switched on");
    p.mode = "pura-adapted";
    p.pura = { randomisers: [] };
    quick.refreshQuickPanel(w.document);
    const chip = k => q$(`.vcrp_quick_rand[data-key="${k}"]`);
    check(w.document.querySelectorAll("#vcrp_quick_overlay .vcrp_quick_rand").length === 8, "VCRP Quick: Pura's randomisers missing with a Pura engine");
    chip("deadDove").click(); await tick();
    chip("chaos").click(); await tick();
    check(JSON.stringify(p.pura.randomisers) === '["deadDove","chaos"]' && chip("kink").disabled && chip("directorsCut").disabled, `VCRP Quick: randomiser limits (${JSON.stringify(p.pura.randomisers)})`);
    chip("deadDove").click(); await tick();
    check(JSON.stringify(p.pura.randomisers) === '["chaos"]' && !chip("kink").disabled, "VCRP Quick: unticking does not free a slot");
    q$("#vcrp_quick_close").click();
    check(!w.document.getElementById("vcrp_quick_overlay"), "VCRP Quick: Close does not close it");
    quick.openQuickPanel(w.document);
    w.document.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape" }));
    check(!w.document.getElementById("vcrp_quick_overlay"), "VCRP Quick: Escape does not close it");
    // Where the browser has modal dialogs (every current one; jsdom lacks them, so stubbed here):
    // a dialog in the top layer, held to the bottom; Escape or the back gesture ("cancel") closes it.
    const proto = w.HTMLDialogElement.prototype;
    proto.showModal = function () { this.setAttribute("open", ""); };
    proto.close = function () { this.removeAttribute("open"); };
    quick.openQuickPanel(w.document);
    const dlg = w.document.getElementById("vcrp_quick_overlay");
    check(dlg && dlg.tagName === "DIALOG" && dlg.hasAttribute("open") && /margin: auto auto 12px/.test(dlg.getAttribute("style")) && dlg.querySelector(".vcrp-quick-card #vcrp_quick_shot"), "VCRP Quick: not opened as a modal dialog where the browser has them");
    dlg.dispatchEvent(new w.Event("cancel", { cancelable: true }));
    check(!w.document.getElementById("vcrp_quick_overlay"), "VCRP Quick: the dialog's cancel (Escape, back gesture) does not close it");
    delete proto.showModal;
    delete proto.close;
    const bare = w.document.implementation.createHTMLDocument("bare");
    quick.vcrpInstallQuickPanel(bare, { fallback: false });
    check(!bare.getElementById("vcrp_quick_fab"), "VCRP Quick: a button before SillyTavern is ready (its menu may still come)");
    quick.vcrpInstallQuickPanel(bare);
    check(bare.getElementById("vcrp_quick_fab"), "VCRP Quick: no button when SillyTavern has no wand menu");
    const late = bare.createElement("div");
    late.id = "extensionsMenu";
    bare.body.appendChild(late);
    quick.vcrpInstallQuickPanel(bare);
    check(!bare.getElementById("vcrp_quick_fab") && late.querySelector("#vcrp_quick_wand"), "VCRP Quick: a wand menu that turns up later does not take over from the button");
    menu.remove();
    Object.assign(p, keepQuick);
    delete ctx.chatId;
    delete meta.vcrp_tone;
    delete meta.vcrp_focus;

    // Each reply's cost: its badge under the avatar, and the switch in the Memory tab.
    const cost = await imp("src/vcrp/replyCost.js");
    const chatBox = w.document.getElementById("chat");
    const keepBox = chatBox.innerHTML;
    chatBox.innerHTML = `<div class="mes" mesid="1"><div class="mesAvatarWrapper"><div class="avatar"></div></div><div class="mes_block"><div class="mes_text">x</div></div></div>`;
    chat[1].extra = { vcrp_cost: { total: 0.0123, output: 800, parts: 1, cold: false, model: "Claude Opus 5.5", tokens: { read: 30000, write: 2000, plain: 500 }, pieces: { read: 0.006, write: 0.002, plain: 0.0002, output: 0.0041 } } };
    cost.drawCostBadge(1, w.document);
    cost.drawCostBadge(1, w.document);
    const badge = () => chatBox.querySelectorAll(".mesAvatarWrapper .vcrp-cost-badge");
    check(badge().length === 1 && badge()[0].textContent === "≈ $0.012" && /cache warm/.test(badge()[0].title), `the cost badge: ${badge().length} ${badge()[0] && badge()[0].textContent}`);
    switchTab(tabsUI.findIndex(t => t.title === "Memory"));
    box.find("#vmem_cost_badges").prop("checked", false).trigger("change");
    check(badge().length === 0, "switching the cost off does not take the badges away");
    box.find("#vmem_cost_badges").prop("checked", true).trigger("change");
    check(badge().length === 1, "switching the cost on does not bring the badges back");
    // How a reply ended, under the reply: drawn once for one that did not end normally, taken
    // away when it did (a swipe to a reply that ended on its own), its details on a tap.
    const fin = await imp("src/vcrp/finishNote.js");
    const noteEls = () => chatBox.querySelectorAll(".mes_block .vcrp-finish-note");
    fin.drawFinishNote(1, w.document);
    check(noteEls().length === 0, "a reply that ended normally gets a line under it");
    const keepMes = chat[1].mes;
    chat[1].mes = "";
    chat[1].extra.vcrp_finish = { done: true, reason: "filter", native: "PROHIBITED_CONTENT", provider: "Google AI Studio", usage: { out: 0, input: 51000 }, limit: 20000, limitBy: "" };
    fin.drawFinishNote(1, w.document);
    fin.drawFinishNote(1, w.document);
    check(noteEls().length === 1 && /No reply: the API's answer names a content-policy stop \(PROHIBITED_CONTENT\)/.test(noteEls()[0].textContent) && /served by Google AI Studio/.test(noteEls()[0].title) && noteEls()[0].classList.contains("blank"), `the line under an empty reply: ${noteEls().length} ${noteEls()[0] && noteEls()[0].textContent}`);
    const toastsWas = globalThis.toastr.info;
    let shown = "";
    globalThis.toastr.info = m => { shown = String(m); };
    noteEls()[0].dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
    globalThis.toastr.info = toastsWas;
    check(/decision is the provider's/.test(shown) && /limit 20k/.test(shown), `a tap on the line does not show its details: ${shown.slice(0, 120)}`);
    chat[1].mes = keepMes;
    delete chat[1].extra.vcrp_finish;
    fin.drawAllFinishNotes(w.document);
    check(noteEls().length === 0, "the line stays after the reply is replaced by one that ended normally");
    chatBox.innerHTML = keepBox;
    delete chat[1].extra;

    // Wide content in a message: a touch on it never reaches the swipe gesture; ordinary text does.
    const { vcrpInstallSwipeGuard } = await imp("src/vcrp/swipeGuard.js");
    const chatEl = w.document.getElementById("chat");
    const keepChat = chatEl.innerHTML;
    chatEl.innerHTML = `<div class="mes"><div class="mes_text"><p id="sg_plain">Prose.</p><div id="sg_wide" style="overflow-x:auto;"><span id="sg_in">A wide terminal</span></div><div id="sg_clip" style="overflow-x:hidden;"><span id="sg_clip_in">clipped</span></div><div id="sg_fits" style="overflow-x:auto;"><span id="sg_fits_in">fits</span></div></div></div><div id="sg_outside" style="overflow-x:auto;"><span id="sg_out_in">x</span></div>`;
    for (const id of ["sg_wide", "sg_clip", "sg_outside"]) {
        const el = w.document.getElementById(id);
        Object.defineProperty(el, "scrollWidth", { value: 900, configurable: true });
        Object.defineProperty(el, "clientWidth", { value: 360, configurable: true });
    }
    check(vcrpInstallSwipeGuard(w.document) && vcrpInstallSwipeGuard(w.document) && chatEl.getAttribute("data-vcrp-swipe-guard") === "1", "the guard does not install on the chat");
    let seen = 0;
    const saw = () => { seen++; };
    w.document.addEventListener("touchstart", saw);
    const touch = id => { seen = 0; w.document.getElementById(id).dispatchEvent(new w.Event("touchstart", { bubbles: true })); return seen; };
    check(touch("sg_in") === 0, "a touch on wide content that scrolls reaches the swipe gesture");
    check(touch("sg_plain") === 1 && touch("sg_clip_in") === 1 && touch("sg_fits_in") === 1 && touch("sg_out_in") === 1, "a touch on ordinary text, clipped or fitting content, or outside a message no longer reaches the swipe gesture");
    w.document.removeEventListener("touchstart", saw);
    chatEl.innerHTML = keepChat;
    clicks += 5;
    if (failures === before) console.log("  ✓ Dialogue Colors list (shown with the add-on, change, forget, forget all), Story Config's Tense, Pura cost hints (panel summary live, each setting, BLOCKS lines), Tone Rules (per chat, same text in both places), VCRP Quick (wand menu, one-shot direction, Tone Rules, plot focus, Pura's randomisers and their limits), each reply's cost badge and its switch, wide content keeps its sideways scroll from the swipe gesture");
}
console.log(`  (${clicks} clicks across all tabs)`);
await new Promise(r => setTimeout(r, 200)); // let async handlers settle
if (errors.length) console.log("  late console.error:", errors.slice(-3).join(" | ").slice(0, 400));

// Dev Mode views.
for (const view of ["landing", "editor"]) {
    const before = errors.length;
    try {
        renderDevMode(view, view === "editor" ? "v10-core" : null);
        await new Promise(r => setTimeout(r, 5));
        const ok = errors.length === before;
        if (!ok) failures++;
        console.log(`  ${ok ? "✓" : "✗"} Dev Mode "${view}"${ok ? "" : ": " + errors.slice(before).join(" | ").slice(0, 300)}`);
    } catch (e) { failures++; console.log(`  ✗ Dev Mode "${view}": THREW ${e.stack.split("\n").slice(0, 3).join(" / ")}`); }
}

// Megumin Suite V11 in VCRP: the NPC Bank draws nothing it was handed as markup; V11's engine and
// thinking cards; the Notebook's panel in the Focus tab (switch, spoiler, edits); "Remember
// every character" under World State in the BLOCKS tab.
{
    const check = (ok, what) => { if (!ok) { failures++; console.log(`  ✗ V11: ${what}`); } };
    const before = failures;
    const tick = () => new Promise(r => setTimeout(r, 5));
    const box = $("#ps_stage_content");
    const meta = globalThis.__ST__.chat_metadata;
    const keep = { mode: p.mode, model: p.model, order: JSON.stringify(p.blockStack.order), npcs: JSON.stringify(p.npcBank.npcs || []) };

    // The NPC Bank: a crafted NPC's markup is shown as text, never run; a bad portrait is dropped.
    p.npcBank.enabled = true;
    p.npcBank.npcs = [{ name: '<img src=x onerror="window.__xss=1">Eve', age: '<b onmouseover="x">30</b>', sex: "F", appearance: '</textarea><script>window.__xss=2</script>', pfp: "javascript:alert(1)", timestamp: Date.now(), messageIndex: 0, history: [] }];
    switchTab(tabsUI.findIndex(t => t.title === "NPCs Bank"));
    await tick();
    check(box.find("img[onerror], b[onmouseover], script").length === 0 && !box.find('img[src^="javascript"]').length && window.__xss === undefined, "the NPC Bank ran markup from an NPC record");
    check(/<img src=x onerror/.test(box.text()), "the NPC's name is not shown as text");

    // V11's engine cards, and their thinking cards (drawn while the CoT is on).
    p.cotEnabled = true;
    switchTab(tabsUI.findIndex(t => t.title === "PRESETS & COT"));
    const card = re => box.find(".mtab-eng-card").filter((i, el) => re.test($(el).find(".ecard-title").text()));
    check(card(/^\s*V11 Тайна · Megumin Original/).length === 1 && card(/^\s*V11 Тайна · Writers' Room · Megumin Original/).length === 1, "no card for V11 Тайна or its Writers' Room");
    check(card(/DeepSeek|Preview · Megumin Original/).length === 0 && box.find(".ecard-badge.new").length === 0, "the DeepSeek and Preview cards are gone; no card wears a New badge");
    // Picking one keeps V11 Inside; moving between them keeps it too.
    p.activeStyleId = "dir_v11_inside"; p.aiRule = "inside";
    card(/^\s*V11 Тайна · Megumin Original/).trigger("click"); await tick();
    check(p.mode === "v11-voice-megumin" && p.model === "cot-v11-voice-english" && p.activeStyleId === "dir_v11_inside", `picking V11 Тайна does not pick its thinking or keep V11 Inside: ${p.mode}, ${p.model}, ${p.activeStyleId}`);
    check(card(/CoT V11 Тайна · Megumin Original(?!.*Thinking Cap)/).length === 1 && card(/CoT V11 Тайна · Writers' Room · Megumin Original(?!.*Thinking Cap)/).length === 1, "no V11 Тайна thinking cards");
    // Each V11 Тайна engine has its own Thinking Cap (Megumin Suite V11, 28/10); picking one keeps the engine.
    const voiceCap = card(/CoT V11 Тайна · Megumin Original — Thinking Cap/), wrCap = card(/CoT V11 Тайна · Writers' Room · Megumin Original — Thinking Cap/);
    check(voiceCap.length === 1 && wrCap.length === 1, "no Thinking Cap cards for V11 Тайна and its Writers' Room");
    voiceCap.trigger("click"); await tick();
    check(p.model === "cot-v11-voice-cap-english" && p.mode === "v11-voice-megumin", `V11 Тайна's Thinking Cap card does not pick it: ${p.model}, ${p.mode}`);
    const flagged = re => $("#ps_stage_content").find(".mtab-eng-card").filter((i, el) => re.test($(el).find(".ecard-title").text()) && /May be Incompatible/.test($(el).text())).length;
    check(flagged(/CoT V11 Тайна · Megumin Original — Thinking Cap/) === 0 && flagged(/Writers' Room · Megumin Original — Thinking Cap/) === 1, "V11 Тайна's own cap is allowed; the Writers' Room's is flagged for it");
    card(/^\s*V11 Тайна · Writers' Room · Megumin Original/).trigger("click"); await tick();
    check(p.mode === "v11-writers-room-megumin" && p.model === "cot-v11-wr-english" && p.activeStyleId === "dir_v11_inside", `the Writers' Room: ${p.mode}, ${p.model}, ${p.activeStyleId}`);
    // V11's Adapted engines: a card each, described, with V11's thinking.
    const adapted = [[/^\s*V11 Тайна · Adapted/, "v11-voice-adapted", "cot-v11-voice-english"], [/^\s*V11 Тайна · Writers' Room · Adapted/, "v11-writers-room-adapted", "cot-v11-wr-english"]];
    for (const [re, mode, model] of adapted) {
        const c = card(re);
        check(c.length === 1 && /VCRP's ban list/.test(c.find(".ecard-desc").text()), `no described card for ${mode}`);
        c.trigger("click"); await tick();
        check(p.mode === mode && p.model === model && p.activeStyleId === "dir_v11_inside", `picking ${mode}: ${p.mode}, ${p.model}, ${p.activeStyleId}`);
    }
    // Picking a V11 engine from a V10 style lands on V11 Default.
    p.activeStyleId = "dir_v10_ukiyo";
    card(/^\s*V11 Тайна · Megumin Original/).trigger("click"); await tick();
    check(p.mode === "v11-voice-megumin" && p.model === "cot-v11-voice-english" && p.activeStyleId === "dir_v11", `picking V11 Тайна from a V10 style does not pick V11 Default: ${p.mode}, ${p.model}, ${p.activeStyleId}`);
    card(/CoT V11 Тайна · Megumin Original — Thinking Cap/).trigger("click"); await tick();
    check(p.model === "cot-v11-voice-cap-english", `the Thinking Cap card does not pick it: ${p.model}`);
    check(box.find("#ps_effort_cap_note").length === 1, "no note that Thinking Effort is not sent with a Thinking Cap");
    check(box.text().includes("Thinking Effort") && !box.text().includes("Gemini Thinking Override"), "the Gemini Thinking Override is gone from the Reasoning section");
    // On a Pura engine a cap left picked does nothing, and the Thinking length caps Pura's own
    // thinking: the note would say the opposite (10.0.0-vcrp.27).
    const capKeep = { mode: p.mode, model: p.model };
    p.mode = "pura-original";
    switchTab(tabsUI.findIndex(t => t.title === "PRESETS & COT")); await tick();
    check(box.find("#ps_effort_cap_note").length === 0, "a Pura engine is told its Thinking Effort is not sent while a cap is left picked");
    // Model Setup: the rows that do nothing with a Pura engine say so.
    switchTab(tabsUI.findIndex(t => t.title === "Model Setup")); await tick();
    // The loadout's Engine row set to Pura Original before using it (a draft).
    const engineSel = box.find(".vcrp-msx-row-control select").filter((i, el) => [...el.options].some(o => o.value === "pura-original")).first();
    engineSel.val("pura-original").trigger("change"); await tick();
    const pnotes = box.find(".vcrp-msx-pura-note").map((i, el) => el.textContent).get().join(" | ");
    check(/Pura has no thinking script to cap/.test(pnotes) && /Not used by Pura Original/.test(pnotes), `Model Setup does not say which rows Pura ignores: ${pnotes}`);
    Object.assign(p, capKeep);
    switchTab(tabsUI.findIndex(t => t.title === "PRESETS & COT")); await tick();

    // The Notebook's panel: forced on with V11; for another engine, a switch; the live truths
    // behind a spoiler, edited and saved with the chat.
    // The Notebook tab (Megumin Suite V11's): always on with V11; the switch; the number of truths; the live
    // truths hidden until shown, edited as you leave a box and kept with the chat; Add a truth; Mark
    // revealed; the past as a timeline; Secrets and Seeds kept in World State on request.
    const openNotebookTab = () => switchTab(tabsUI.findIndex(t => t.title === "Notebook"));
    delete meta.vcrp_notebook;      // the click-everything pass above may have added, opened or deleted truths
    ctx.chatId = "notebook tab";    // a fresh set of shown truths (they are kept by chat)
    openNotebookTab();
    check(box.find("#nb_on").is(":checked") && box.find("#nb_on").is(":disabled") && /Always on with V11/.test(box.text()), "the Notebook is not shown as always on with V11");
    p.mode = "v10-core"; p.model = "cot-v10-ukiyo-english";
    p.notebook = { enabled: false };
    openNotebookTab();
    box.find("#nb_on").prop("checked", true).trigger("change"); await tick();
    check(p.notebook && p.notebook.enabled === true && /The next reply writes the notebook/.test(box.find("#nb_status").text()), "the Notebook switch does not save, or the status is wrong");
    chat.push({ is_user: false, name: "Mara", mes: "Story.\n<Blocks>\n<Notebook>\nT1\nTruth: The well is poisoned.\nHidden from: Bob, the reader\nComes out when: Bob drinks\nWhat it changes: everything\nClue ideas: a dead crow\n</Notebook>\n</Blocks>" });
    openNotebookTab();
    check(/1 of 3 truths is live/.test(box.find("#nb_status").text()), `the live count is not shown: ${box.find("#nb_status").text()}`);
    // How many truths stay live: the reader's number, saved, and the status follows it.
    check(box.find("#nb_cap").length === 1 && box.find("#nb_cap").val() === "3", "the truths-kept setting is missing or not three by default");
    box.find("#nb_cap").val("5").trigger("change"); await tick();
    check(p.notebook && p.notebook.liveCap === 5 && /of 5 truths/.test($("#ps_stage_content").find("#nb_status").text()), `the truths-kept setting does not save or show: ${JSON.stringify(p.notebook)}`);
    $("#ps_stage_content").find("#nb_cap").val("3").trigger("change"); await tick();
    // Hidden until shown (the popup says yes here); an edit saves as the box is left, and the truth stays open.
    check(box.find(".vcrp-nbt-body[data-id='T1']").hasClass("is-hidden") && box.find(".nb_show[data-id='T1']").length === 1, "the live truth is not hidden");
    box.find(".nb_show[data-id='T1']").trigger("click"); await tick();
    check(!box.find(".vcrp-nbt-body[data-id='T1']").hasClass("is-hidden") && box.find(".nb_field[data-id='T1'][data-key='truth']").val() === "The well is poisoned.", "Show this truth does not open it");
    box.find(".nb_field[data-id='T1'][data-key='truth']").val("The innkeeper poisoned the well.").trigger("change"); await tick();
    check(!box.find(".vcrp-nbt-body[data-id='T1']").hasClass("is-hidden") && box.find(".nb_field[data-id='T1'][data-key='truth']").val() === "The innkeeper poisoned the well.", "the truth folds up again, or the edit is lost, after a save");
    ctx.chatId = "another chat";
    openNotebookTab();
    check(box.find(".vcrp-nbt-body[data-id='T1']").hasClass("is-hidden"), "another chat's truth shows open");
    ctx.chatId = "notebook tab";
    openNotebookTab();
    check(meta.vcrp_notebook && meta.vcrp_notebook.ops.some(o => o.op === "edit" && o.fields.truth === "The innkeeper poisoned the well."), "the edit is not kept with the chat");
    // Add a truth: an empty one, open at once, not counted until it is written; deleted with the popup's yes.
    box.find("#nb_add").trigger("click"); await tick();
    check(box.find(".vcrp-nbt-body[data-id='T2']").length === 1 && !box.find(".vcrp-nbt-body[data-id='T2']").hasClass("is-hidden") && /new, write it below/.test(box.text()) && /1 of 3 truths is live/.test(box.find("#nb_status").text()), "Add a truth does not add an open, unwritten truth that stays uncounted");
    box.find(".nb_forget[data-id='T2']").trigger("click"); await tick();
    check(box.find(".vcrp-nbt-body[data-id='T2']").length === 0, "Delete does not remove the added truth");
    box.find(".nb_reveal[data-id='T1']").trigger("click"); await tick();
    check(/1 truth that came out/.test(box.text()) && box.find(".nb_restore[data-id='T1']").length === 1 && box.find(".vcrp-nbt-timeline").length === 1, "Mark revealed does not move it to the past timeline");
    // Secrets and Seeds in World State: off by default, saved.
    check(box.find("#nb_keep_secrets").length === 1 && !box.find("#nb_keep_secrets").is(":checked"), "the Secrets and Seeds switch is missing or on by default");
    box.find("#nb_keep_secrets").prop("checked", true).trigger("change"); await tick();
    check(p.notebook.keepWorldSecrets === true, "the Secrets and Seeds switch does not save");
    chat.pop();
    delete meta.vcrp_notebook;
    delete ctx.chatId;
    p.notebook = { enabled: false };

    // A reply's Notebook tab: what it did as applied (VCRP's ids), blurred; a block cut off
    // mid-write is never drawn as plain text.
    const { meguminDecorateMessageBody } = await imp("src/features/blocks/chat.js");
    chat.push({ is_user: false, name: "Mara", mes: "Story.\n<Blocks>\n<Notebook>\nT7\nTruth: The well is poisoned.\nHidden from: Bob, the reader\n</Notebook>\n</Blocks>" });
    const at = chat.length - 1;
    const mesEl = w.document.createElement("div");
    mesEl.className = "mes_text";
    w.document.body.appendChild(mesEl);
    // As SillyTavern draws it: the preset's "Blocks display marker" regex wraps the envelope.
    const MARKED = `<p>Story.</p><details class="meg-blocks-src"><summary>Blocks</summary><p>block text</p></details>`;
    const nbTab = () => mesEl.querySelector('.meg-block-body[data-block-id="notebook"]');
    const unblurred = el => { const c = el.cloneNode(true); c.querySelectorAll(".vcrp-nb-line").forEach(n => n.remove()); return c.textContent; };
    mesEl.innerHTML = MARKED;
    meguminDecorateMessageBody(mesEl, chat[at].mes, at);
    check(nbTab() && /T1 written: The well is poisoned\./.test(nbTab().textContent) && /Hidden from: Bob, the reader/.test(nbTab().textContent) && !/T7/.test(nbTab().textContent), `the Notebook tab does not show what was applied: ${nbTab() && nbTab().textContent}`);
    check(nbTab() && !/poisoned/.test(unblurred(nbTab())), "the Notebook tab shows a truth outside the blur");
    chat[at].mes = "Story.\n<Blocks>\n<Notebook>\nT1\nTruth: The well is poisoned.\nHidden from: Bo";
    mesEl.innerHTML = MARKED;
    meguminDecorateMessageBody(mesEl, chat[at].mes, at);
    check(!nbTab() || !/poisoned/.test(unblurred(nbTab())), `a cut-off notebook block is drawn as plain text: ${nbTab() && nbTab().innerHTML.slice(0, 200)}`);
    mesEl.innerHTML = MARKED;
    meguminDecorateMessageBody(mesEl, chat[at].mes);   // no message number: the card renderer alone
    check(!nbTab() || !/poisoned/.test(unblurred(nbTab())), `a cut-off notebook block is drawn as plain text by the card: ${nbTab() && nbTab().innerHTML.slice(0, 200)}`);
    // Written outside the envelope: SillyTavern draws its text as a paragraph below the marked
    // envelope. The paragraph is hidden; prose that merely mentions the same words is not.
    chat[at].mes = "Story.\n<Blocks>\n<World_State>the bar</World_State>\n</Blocks>\n<Notebook>\nT1\nTruth: The well is poisoned.\nHidden from: Bob, the reader\n</Notebook>";
    mesEl.innerHTML = `<p>Story.</p><details class="meg-blocks-src"><summary>Blocks</summary><p>the bar</p></details><p>T1<br>Truth: The well is poisoned.<br>Hidden from: Bob, the reader</p>`;
    meguminDecorateMessageBody(mesEl, chat[at].mes, at);
    const visible = [...mesEl.childNodes].filter(n => n.nodeType === 1 && n.style.display !== "none" && !n.classList.contains("meg-blocks")).map(n => n.textContent).join(" ");
    check(/Story\./.test(visible) && !/poisoned/.test(visible), `a notebook written outside the envelope stays readable in the message: ${visible}`);
    check(nbTab() && /T1 written: The well is poisoned\./.test(nbTab().textContent), "a notebook written outside the envelope has no tab");
    // Run into the prose (no blank line between): the paragraph holds story too, so it is left alone.
    mesEl.innerHTML = `<details class="meg-blocks-src"><summary>Blocks</summary><p>the bar</p></details><p>She said nothing more. T1<br>Truth: The well is poisoned.<br>Hidden from: Bob, the reader</p>`;
    meguminDecorateMessageBody(mesEl, chat[at].mes, at);
    const shownProse = [...mesEl.childNodes].filter(n => n.nodeType === 1 && n.style.display !== "none" && !n.classList.contains("meg-blocks")).map(n => n.textContent).join(" ");
    check(/She said nothing more\./.test(shownProse), "story prose sharing a paragraph with a loose notebook was hidden");
    mesEl.remove();
    chat.pop();

    // BLOCKS: "Remember every character", under World State.
    p.blockStack.order = ["world", "bonds"];
    switchTab(tabsUI.findIndex(t => t.title === "BLOCKS"));
    check(box.find("#blk_cast_memory_toggle").length === 1 && box.find("#blk_cast_memory_toggle").hasClass("active"), "Remember every character is missing or not on by default");
    // Missing blocks asked for in a second call: on by default, the switch reaches its setting.
    delete p.blockRepair;
    switchTab(tabsUI.findIndex(t => t.title === "BLOCKS"));
    check(box.find("#blk_repair_toggle").length === 1 && box.find("#blk_repair_toggle").hasClass("active"), "Ask again for missing blocks is missing or not on by default");
    box.find("#blk_repair_toggle").trigger("click"); await tick();
    check(p.blockRepair && p.blockRepair.enabled === false && !$("#ps_stage_content").find("#blk_repair_toggle").hasClass("active"), "switching the block repair off is not saved");
    $("#ps_stage_content").find("#blk_repair_toggle").trigger("click"); await tick();
    check(p.blockRepair && p.blockRepair.enabled === true, "switching the block repair back on is not saved");
    delete p.blockRepair;
    box.find("#blk_cast_memory_toggle").trigger("click"); await tick();
    check(p.castMemory && p.castMemory.enabled === false, "the switch does not save");
    delete p.castMemory;
    // Bonds alone: the switch sits under Bonds, once.
    p.blockStack.order = ["bonds"];
    switchTab(tabsUI.findIndex(t => t.title === "BLOCKS"));
    check(box.find("#blk_cast_memory_toggle").length === 1, "Remember every character is missing with Bonds alone");
    box.find("#blk_cast_memory_toggle").trigger("click"); await tick();
    check(p.castMemory && p.castMemory.enabled === false, "the switch under Bonds does not save");
    delete p.castMemory;

    // Global Settings: lore for background calls, on until switched off.
    const gsl = extension_settings.VCRP.globalSettings;
    delete gsl.loreInTasks;
    switchTab(tabsUI.findIndex(t => t.title === "Global Settings"));
    check(box.find("#gs_toggle_lore_tasks").hasClass("active"), "Lore for background calls is missing or not on by default");
    box.find("#gs_toggle_lore_tasks").trigger("click"); await tick();
    check(gsl.loreInTasks === false && !box.find("#gs_toggle_lore_tasks").hasClass("active"), "Lore for background calls does not switch off");
    box.find("#gs_toggle_lore_tasks").trigger("click"); await tick();
    check(gsl.loreInTasks === true, "Lore for background calls does not switch back on");
    delete gsl.loreInTasks;

    Object.assign(p, { mode: keep.mode, model: keep.model });
    p.blockStack.order = JSON.parse(keep.order);
    p.npcBank.npcs = JSON.parse(keep.npcs);
    clicks += 9;
    if (failures === before) console.log("  ✓ V11: NPC Bank escapes records; V11 engine and thinking cards (the Adapted ones too); the Notebook tab (forced, switch, number, hidden until shown, edit, add, delete, reveal, timeline, Secrets and Seeds); Remember every character; the lore switch");
}

console.error = origError;
console.log(failures ? `\n${failures} UI PROBLEM(S)` : "\nALL TABS RENDER CLEANLY");
process.exit(failures ? 1 : 0);
