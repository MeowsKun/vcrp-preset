// The Pura engines in the real app, with replies written the way Pura writes them (10.0.0-vcrp.27):
// thinking in <think>, trackers inline in the story, an NPC sheet, a sheet drafted in the
// thinking, an answer that is only an out-of-character note, early messages hidden. What the
// tidy, the NPC Bank, block repair, the carry and Setup Check make of them.
//   node tools/e2e/call.mjs tools/e2e/s_pura.mjs [pura-original|pura-adapted]
export default async function ({ rig, R, log, args }) {
    const L = await import(new URL("./lib.mjs?t=" + Date.now(), import.meta.url));
    const base = "/scripts/extensions/third-party/vcrp-preset/";
    const mode = args[0] === "pura-adapted" ? "pura-adapted" : "pura-original";
    const problems = [];
    // A scenario run before on the same rig (the soak) may have left its answer to background calls.
    rig.mock.aside = null;
    const expect = (ok, what) => { log(`   ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) problems.push(what); };
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const inPage = (fn, ...a) => rig.page.eval(fn, ...a);
    const textOf = b => (b.messages || []).map(m => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");

    log(`── ${mode} ──`);
    await L.openChat(rig, {
        ...L.PROFILE, mode, model: "cot-v10-ukiyo-english", cotEnabled: true, addons: [],
        blockStack: { order: ["pura_choices", "pura_scene", "pura_time", "pura_events", "pura_npc", "pura_level_up"] },
        npcBank: { enabled: true, npcs: [] }, notebook: { enabled: false },
    });
    await inPage(async base => {
        const c = window.SillyTavern.getContext();
        c.powerUserSettings.reasoning.auto_parse = false;   // the <think> stays in the message, as on a phone without Auto-Parse
        const reg = await import(base + "src/features/blocks/registry.js");
        reg.meguminSyncLegacyBlockIds();
    }, base);
    const send = async (text, content) => {
        rig.mock.queue.length = 0;
        rig.mock.queue.push(R.script({ content }));
        const before = rig.mock.log.length;
        await rig.send(text, { timeout: 60000, quiet: 3000 });
        await sleep(2500);   // block repair waits 1.5 s after the reply
        const entries = rig.mock.log.slice(before);
        return { story: entries.find(e => e.story) || null, repair: entries.filter(e => !e.story && /\[VCRP BLOCKS/.test(textOf(e.body))) };
    };

    // ── A reply as Pura writes it ──
    const reply1 = [
        "<think>",
        "Bob walks in out of the rain. Jonah should be wary. Draft: [NPC:MINOR|Draftname]",
        "b: Draftname | 30 | Clerk",
        "a: Thin",
        "p: Nervous",
        "[/NPC]",
        "</think>",
        "Rain needles the windows of the Lantern. Jonah looks up from the bar and sets the glass down slowly.",
        "[SCENE|The Lantern|Dusk|Rain]", "detail: wet boards under the door", "[/SCENE]",
        "[EVENT|THREAT|Okafor wants paying|Friday]", "context: the debt Bob owes", "[/EVENT]",
        "[NPC:MINOR|Jonah]", "b: Jonah | 40 | Sailor", "a: Tall, salt-grey beard", "p: Gruff but fair", "[/NPC]",
        "[CHOICES]", "1. Order a drink", "2. Ask about Okafor", "3. Leave", "[/CHOICES]",
    ].join("\n");
    let r = await send("I step into the Lantern.", reply1);
    let m = await rig.last();
    const mes = String(m.mes || "");
    log(`   the reply: ${mes.length} characters; blocks ${(mes.match(/<Pura_\w+>/g) || []).join(" ")}`);
    expect(/<Blocks>[\s\S]*<Pura_Scene>[\s\S]*<\/Blocks>/.test(mes) && /<Pura_Events>/.test(mes) && /<Pura_NPC>/.test(mes) && /<Pura_Choices>/.test(mes), "the inline trackers are moved into <Blocks>, each in its tag");
    expect(mes.indexOf("[CHOICES]") > mes.indexOf("<Blocks>") && mes.includes("Rain needles the windows"), "the story stays the story");
    const bank = await inPage(async base => (await import(base + "src/core/state.js")).localProfile.npcBank.npcs.map(n => n.name), base);
    expect(bank.includes("Jonah") && !bank.includes("Draftname"), `the NPC Bank files Jonah, not the sheet drafted in the thinking (${bank.join(", ")})`);
    expect(r.repair.length === 0, `no second call for blocks: Level-Up, written only after a milestone, is not missing (${r.repair.length})`);

    // ── An answer that is only an out-of-character note ──
    const ooc = "((OOC: Before I go on: do you want Jonah to recognise you from the docks?))";
    r = await send("I sit at the bar.", `<think>\nAsk first.\n</think>\n${ooc}`);
    m = await rig.last();
    expect(String(m.mes).includes(ooc) && !/<Pura_Notes>/.test(String(m.mes)), "the note is the answer: it stays in the story, not in the Notes tab");
    expect(r.repair.length === 0, "and no second call for blocks for it either");

    // ── Early messages hidden: what they hold still carries ──
    await inPage(async () => {
        const c = window.SillyTavern.getContext();
        await c.executeSlashCommandsWithOptions("/hide 0-2", { handleParserErrors: false, handleExecutionErrors: false });
        await new Promise(r2 => setTimeout(r2, 900));
    });
    r = await send("Yes. He should know me.", "<think>\nHe knows him.\n</think>\nJonah's eyes narrow. \"The docks,\" he says. \"You owe Okafor.\"\n[CHOICES]\n1. Deny it\n2. Pay up\n[/CHOICES]");
    const req = r.story ? textOf(r.story.body) : "";
    expect(/Trackers still in effect/.test(req) && req.includes("Okafor wants paying") && req.includes("[SCENE|The Lantern|Dusk|Rain]"), "the request still carries the event and the scene written in a reply hidden since");
    expect(req.includes("Sheets already written") && req.includes("Jonah"), "and that Jonah already has a sheet");

    // ── The blocks editor, Setup Check ──
    const page = await inPage(async base => {
        const E = await import(base + "src/vcrp/blocksEditor.js");
        const H = await import(base + "src/vcrp/health.js");
        const stand = E.blocksAsTheyStand();
        const items = H.vcrpHealthCheck().items;
        const model = items.find(i => /^Model:/.test(i.title));
        return { carried: stand && stand.carried, events: !!stand && stand.envelope.includes("Okafor wants paying"), model: model ? model.detail : "", slot: items.some(i => /CoT prefill slot is off/.test(i.title)) };
    }, base);
    expect(page.events && (page.carried || []).includes("Pending Events"), `the blocks editor shows the carried event in its own box (${JSON.stringify(page.carried)})`);
    expect(/none with a Pura engine/.test(page.model) && !page.slot, `Setup Check: no CoT prefill with Pura (${page.model})`);

    for (const t of await rig.toasts()) if (t.kind === "error") { log(`   toast[error] ${t.title}: ${t.text.slice(0, 200)}`); problems.push("error toast"); }
    const errors = rig.page.errors.slice(-3);
    if (errors.length) problems.push("page errors");
    log(problems.length ? `${problems.length} PROBLEM(S): ${problems.join(" | ")}` : `PURA HOLDS IN THE REAL APP (${mode})`);
    log("page errors:", JSON.stringify(errors));
}
