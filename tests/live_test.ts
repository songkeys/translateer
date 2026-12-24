import { assertEquals, assertExists } from "@std/assert";
import { lookup, lookupFallback } from "../src/google.ts";
import { translate } from "../src/translate.ts";

// Talks to Google for real. If only these fail, Google changed, not our code.
Deno.test("word with dictionary and audio", async () => {
	const answer = await translate({
		text: "chien",
		from: "fr",
		to: "en",
		audio: true,
	});
	assertEquals([answer.result, answer.partial], ["dog", undefined]);
	assertExists(answer.from.dictionary?.definitions?.noun[0].definition);
	assertExists(answer.to.dictionary?.definitions);
	assertExists(answer.from.audio);
	assertExists(answer.from.suggestions?.[0]);
});

Deno.test("both translation endpoints agree", async () => {
	const read = async (from: typeof lookup, text: string) =>
		(await from(text, "en", "fr")).sentences.map((s) => s.trans ?? "").join("");
	for (
		const text of ["dog", "The dog is lazy. The fox is not.\nIt ran away."]
	) {
		assertEquals(await read(lookupFallback, text), await read(lookup, text));
	}
});
