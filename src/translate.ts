import { encodeBase64 } from "@std/encoding/base64";
import * as google from "./google.ts";
import type { LabelInfo, Lookup } from "./google.ts";

export type Options = {
	text: string;
	from: string;
	to: string;
	audio: boolean;
};

const MAX_CACHED = 1_000;
const PARTIAL_TTL_MS = 10 * 60_000;
type Cached = { answer: ReturnType<typeof askGoogle>; expires: number };
const cache = new Map<string, Cached>();

const WINDOW_MS = 10 * 60_000;
const MAX_PER_CLIENT = 60;
const asked = new Map<string, number>();
let windowEnds = 0;

/** The client used up its share and gets a new one at `retryAt`. */
export class LimitError extends Error {
	constructor(readonly retryAt: number) {
		super(`limited to ${MAX_PER_CLIENT} new translations per 10 minutes`);
	}
}

/** Keeps one client from using up what Google allows for everyone. */
const countAgainst = (client: string) => {
	if (Date.now() >= windowEnds) {
		asked.clear();
		windowEnds = Date.now() + WINDOW_MS;
	}
	const count = asked.get(client) ?? 0;
	if (count >= MAX_PER_CLIENT) throw new LimitError(windowEnds);
	asked.set(client, count + 1);
};

/** Google limits requests per IP, so identical requests share one answer. */
export const translate = async (options: Options, client?: string | null) => {
	const key = JSON.stringify(options);
	const cached = cache.get(key);
	if (cached && Date.now() < cached.expires) return await cached.answer;
	if (client) countAgainst(client);

	const entry: Cached = { answer: askGoogle(options), expires: Infinity };
	cache.set(key, entry);
	if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
	entry.answer.then(({ partial }) => {
		if (partial) entry.expires = Date.now() + PARTIAL_TTL_MS;
	}, () => cache.delete(key));
	return await entry.answer;
};

const askGoogle = async ({ text, from, to, audio }: Options) => {
	// The translation is the product; everything else is a bonus. When a bonus
	// call fails, its field is left out and the response is marked partial.
	let partial: true | undefined;
	const optional = <T>(promise: Promise<T>) =>
		promise.catch((error) => {
			console.warn("optional lookup failed:", error.message);
			partial = true;
			return undefined;
		});
	const speak = (text?: string, lang = to) =>
		audio && text ? optional(toDataUrl(text, lang)) : undefined;

	const source = await optional(google.lookup(text, from, to)) ??
		await google.lookupFallback(text, from, to);
	const result = join(source, "trans");
	const lang = source.src;
	const isWord = Boolean(source.dict);

	const [target, suggestions, fromAudio, toAudio] = await Promise.all([
		isWord ? optional(google.lookup(result, to, lang)) : undefined,
		isWord ? optional(google.suggest(text, lang, to)) : undefined,
		speak(text, lang),
		speak(result),
	]);

	const fromEntry = toDictionary(source);
	const toEntry = target && toDictionary(target);
	const [fromEntryAudio, toEntryAudio] = await Promise.all([
		fromEntry?.headword === text ? fromAudio : speak(fromEntry?.headword, lang),
		toEntry?.headword === result ? toAudio : speak(toEntry?.headword),
	]);

	return {
		result,
		partial,
		from: {
			detectedLanguage: from === "auto" ? lang : undefined,
			didYouMean: source.spell?.spell_res,
			suggestions: suggestions?.map(([text, translation]) => ({
				text,
				translation,
			})),
			pronunciation: join(source, "src_translit") || undefined,
			audio: fromAudio,
			dictionary: fromEntry && { ...fromEntry, audio: fromEntryAudio },
		},
		to: {
			pronunciation: join(source, "translit") || undefined,
			gendered: toGendered(source),
			audio: toAudio,
			dictionary: toEntry && { ...toEntry, audio: toEntryAudio },
		},
	};
};

const join = (
	{ sentences }: Lookup,
	field: "trans" | "translit" | "src_translit",
) => sentences.map((sentence) => sentence[field] ?? "").join("");

const toDataUrl = async (text: string, lang: string) => {
	const mp3 = await google.speak(text, lang);
	return mp3 && `data:audio/mpeg;base64,${encodeBase64(mp3)}`;
};

const toGendered = ({ gendered_translation_result }: Lookup) => {
	const variants = gendered_translation_result?.gendered_translations;
	return variants && {
		masculine: variants.find(({ gender }) => gender === 1)?.translation,
		feminine: variants.find(({ gender }) => gender === 2)?.translation,
	};
};

const toDictionary = (lookup: Lookup) => {
	const { dict, definitions, synsets = [], examples } = lookup;
	if (!dict && !definitions) return undefined;

	// Google links synonyms to a definition by id; the rest stand on their own.
	const defined = new Set(
		definitions?.flatMap(({ entry }) => entry.map((e) => e.definition_id)),
	);
	const synonymsOf = (id?: string) => {
		const groups: Record<string, string[]> = {};
		for (const e of synsets.flatMap(({ entry }) => entry)) {
			if (!id || e.definition_id !== id) continue;
			const label = labels(e.label_info)?.join(", ") ?? "common";
			(groups[label] ??= []).push(...e.synonym);
		}
		return Object.keys(groups).length ? groups : undefined;
	};

	return {
		headword: (dict ?? definitions)?.[0].base_form,
		pronunciation: join(lookup, "src_translit") || undefined,
		examples: examples?.example.map(({ text }) => text.replace(/<\/?b>/g, "")),
		definitions: byPartOfSpeech(definitions, (e) => ({
			definition: e.gloss,
			example: e.example,
			labels: labels(e.label_info),
			synonyms: synonymsOf(e.definition_id),
		})),
		synonyms: byPartOfSpeech(
			synsets.map((group) => ({
				...group,
				entry: group.entry.filter((e) => !defined.has(e.definition_id)),
			})),
			(e) => ({ labels: labels(e.label_info), words: e.synonym }),
		),
		translations: byPartOfSpeech(dict, (e) => ({
			translation: e.word,
			reversedTranslations: e.reverse_translation ?? [],
			frequency: toFrequency(e.score),
		})),
	};
};

const byPartOfSpeech = <Entry, Result>(
	groups: { pos: string; entry: Entry[] }[] | undefined,
	map: (entry: Entry) => Result,
): Record<string, Result[]> | undefined => {
	const filled = groups?.filter(({ entry }) => entry.length > 0);
	return filled?.length
		? Object.fromEntries(
			filled.map(({ pos, entry }) => [pos || "unknown", entry.map(map)]),
		)
		: undefined;
};

const labels = (info?: LabelInfo) => {
	const all = [...info?.register ?? [], ...info?.subject ?? []];
	return all.length ? all : undefined;
};

// Google sends a raw score; these cut-offs approximate the bars on its web page.
const toFrequency = (score?: number) => {
	if (score === undefined) return undefined;
	return score >= 0.05 ? "common" : score >= 0.005 ? "uncommon" : "rare";
};
