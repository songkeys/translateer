import { assertEquals, assertExists, assertRejects } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import { lookupFallback } from "../src/google.ts";
import { translate } from "../src/translate.ts";

const options = { from: "en", to: "zh-CN", audio: false };

/** Replaces fetch: `answer` gets the URL and returns a body, or a status to fail with. */
const withGoogle = async (
	answer: (url: string) => unknown,
	run: () => Promise<void>,
) => {
	const original = globalThis.fetch;
	globalThis.fetch = ((url: string) => {
		const body = answer(url);
		return Promise.resolve(
			typeof body === "number"
				? new Response("", { status: body })
				: new Response(typeof body === "string" ? body : JSON.stringify(body)),
		);
	}) as typeof fetch;
	try {
		await run();
	} finally {
		globalThis.fetch = original;
	}
};

const rpcBody = (payload: unknown) =>
	`)]}'\n\n99\n${
		JSON.stringify([["wrb.fr", "id", JSON.stringify(payload)]])
	}\n`;

Deno.test("keeps every sentence, line break and tag", () =>
	withGoogle(() => ({
		src: "en",
		sentences: [{ trans: "一。\n\n" }, { trans: "<div> 二。" }],
	}), async () => {
		const { result } = await translate({
			...options,
			text: "One.\n\n<div> Two.",
		});
		assertEquals(result, "一。\n\n<div> 二。");
	}));

Deno.test("when throttled, uses the web RPC and leaves the main endpoint alone", async () => {
	const HOUR = 60 * 60_000;
	using time = new FakeTime(0);
	let mainCalls = 0;
	const ask = async (text: string) => {
		const { result, partial } = await translate({ ...options, text });
		return [result, partial, mainCalls];
	};
	await withGoogle((url) => {
		if (url.includes("translate_a/single")) return mainCalls++, 429;
		return rpcBody([null, [[[0, 0, 0, 0, 0, [["你好"]]]]], "en"]);
	}, async () => {
		assertEquals(await ask("Hi there."), ["你好", true, 1]);
		assertEquals(await ask("Hi again."), ["你好", true, 1]);
		time.tick(HOUR);
		assertEquals(await ask("Hi there."), ["你好", true, 2]);
		time.tick(HOUR);
		assertEquals(await ask("Hi there."), ["你好", true, 2]);
		time.tick(HOUR);
		assertEquals(await ask("Hi there."), ["你好", true, 3]);
	});
});

Deno.test("the web RPC keeps spaces between sentences and prefers masculine forms", async () => {
	const read = async (entries: unknown[]) => {
		let sentences: { trans?: string }[] = [];
		await withGoogle(() => rpcBody([null, [entries], "en"]), async () => {
			sentences = (await lookupFallback("text", "en", "fr")).sentences;
		});
		return sentences.map(({ trans }) => trans).join("");
	};
	const sentences = [["Salut."], ["Ça va ?", null, true], ["\nOui."]];
	assertEquals(
		await read([[0, 0, 0, 0, 0, sentences]]),
		"Salut. Ça va ?\nOui.",
	);
	const genders = [["chienne", null, "(feminine)"], [
		"chien",
		null,
		"(masculine)",
	]];
	assertEquals(await read(genders), "chien");
});

Deno.test("asks Google once for identical requests", async () => {
	let calls = 0;
	await withGoogle(() => {
		calls++;
		return { src: "en", sentences: [{ trans: "再见。" }] };
	}, async () => {
		const ask = () => translate({ ...options, text: "Bye now." });
		await Promise.all([ask(), ask()]);
		assertEquals([(await ask()).result, calls], ["再见。", 1]);
	});
});

Deno.test("maps dictionary data without losing synonyms", () =>
	withGoogle((url) =>
		url.includes("batchexecute") ? rpcBody(null) : {
			src: "en",
			sentences: [{ trans: "bon" }, { src_translit: "ɡo͝od" }],
			dict: [{
				pos: "adjective",
				base_form: "good",
				entry: [
					{ word: "bon", reverse_translation: ["good"], score: 0.4 },
					{ word: "brave" },
				],
			}],
			definitions: [{
				pos: "adjective",
				base_form: "good",
				entry: [{ gloss: "of high quality", definition_id: "a" }],
			}],
			synsets: [{
				pos: "adjective",
				entry: [
					{ synonym: ["fine"], definition_id: "a" },
					{ synonym: ["superior"], definition_id: "a" },
					{ synonym: ["valid"], label_info: { register: ["formal"] } },
				],
			}],
			examples: { example: [{ text: "a <b>good</b> book" }] },
		}, async () => {
		const { from } = await translate({ ...options, to: "fr", text: "good" });
		assertEquals(from.suggestions, undefined);
		assertEquals(from.dictionary, {
			headword: "good",
			pronunciation: "ɡo͝od",
			audio: undefined,
			examples: ["a good book"],
			definitions: {
				adjective: [{
					definition: "of high quality",
					example: undefined,
					labels: undefined,
					synonyms: { common: ["fine", "superior"] },
				}],
			},
			synonyms: { adjective: [{ labels: ["formal"], words: ["valid"] }] },
			translations: {
				adjective: [
					{
						translation: "bon",
						reversedTranslations: ["good"],
						frequency: "common",
					},
					{
						translation: "brave",
						reversedTranslations: [],
						frequency: undefined,
					},
				],
			},
		});
	}));

Deno.test("maps gender variants", () =>
	withGoogle(() => ({
		src: "en",
		sentences: [{ trans: "vários" }],
		gendered_translation_result: {
			gendered_translations: [
				{ gender: 2, translation: "várias" },
				{ gender: 1, translation: "vários" },
			],
		},
	}), async () => {
		const { to } = await translate({ ...options, to: "pt", text: "various" });
		assertEquals(to.gendered, { masculine: "vários", feminine: "várias" });
	}));

Deno.test("a broken bonus call never breaks the translation", () =>
	withGoogle((url) =>
		url.includes("tl=zh-CN")
			? {
				src: "en",
				sentences: [{ trans: "狗" }],
				dict: [{
					pos: "noun",
					base_form: "dog",
					entry: [{ word: "狗", score: 0.6 }],
				}],
			}
			: 500, async () => {
		const answer = await translate({ ...options, text: "dog" });
		assertEquals([answer.result, answer.partial], ["狗", true]);
		assertExists(answer.from.dictionary?.translations?.noun);
	}));

Deno.test("fails when no endpoint can translate", () =>
	withGoogle(() => 500, async () => {
		await assertRejects(
			() => translate({ ...options, text: "cat" }),
			Error,
			"500",
		);
	}));
