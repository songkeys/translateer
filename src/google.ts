// The only file that knows about Google. Plain HTTP: no browser, cookies or tokens.

const API = "https://translate.googleapis.com";
const TIMEOUT_MS = 10_000;
const MAX_SPEECH_LENGTH = 200;

// Google blocks an IP that sends too much. A block outlasts an hour of silence and
// ends "shortly after those requests stop", so each 429 doubles the pause.
const HOUR_MS = 60 * 60_000;
let pauseMs = HOUR_MS;
let blockedUntil = 0;

// Google answers 429 to the HTTP/2 fingerprint of recent Deno releases.
const http1 = Deno.createHttpClient({ http2: false });

export type Lookup = {
	src: string;
	sentences: { trans?: string; translit?: string; src_translit?: string }[];
	spell?: { spell_res?: string };
	dict?: {
		pos: string;
		base_form: string;
		entry: { word: string; reverse_translation?: string[]; score?: number }[];
	}[];
	definitions?: {
		pos: string;
		base_form: string;
		entry: {
			gloss: string;
			definition_id?: string;
			example?: string;
			label_info?: LabelInfo;
		}[];
	}[];
	synsets?: {
		pos: string;
		entry: {
			synonym: string[];
			definition_id?: string;
			label_info?: LabelInfo;
		}[];
	}[];
	examples?: { example: { text: string }[] };
	gendered_translation_result?: {
		gendered_translations?: { gender: number; translation: string }[];
	};
};

export type LabelInfo = { register?: string[]; subject?: string[] };

export class GoogleError extends Error {
	constructor(readonly status: number) {
		super(`Google Translate responded with ${status}`);
	}
}

const request = async (url: string, form?: Record<string, string>) => {
	const response = await fetch(url, {
		client: http1,
		...(form && { method: "POST", body: new URLSearchParams(form) }),
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new GoogleError(response.status);
	}
	return response;
};

/** Translation, transliteration, spelling and dictionary data in one call. */
export const lookup = async (
	text: string,
	from: string,
	to: string,
): Promise<Lookup> => {
	if (Date.now() < blockedUntil) throw new GoogleError(429);
	const query = new URLSearchParams({
		client: "gtx",
		dj: "1", // named JSON fields instead of positional arrays
		hl: "en",
		sl: from,
		tl: to,
	});
	for (const part of ["t", "rm", "qca", "bd", "md", "ex", "ss", "gt"]) {
		query.append("dt", part);
	}
	const response = await request(`${API}/translate_a/single?${query}`, {
		q: text,
	}).catch((error) => {
		if (error.status === 429 && Date.now() >= blockedUntil) {
			blockedUntil = Date.now() + pauseMs;
			pauseMs = Math.min(pauseMs * 2, 24 * HOUR_MS);
		}
		throw error;
	});
	pauseMs = HOUR_MS;
	return await response.json();
};

/** MP3 speech. Google rejects anything longer than 200 characters. */
export const speak = async (text: string, lang: string) => {
	if (text.length > MAX_SPEECH_LENGTH) return undefined;
	const query = new URLSearchParams({ client: "gtx", tl: lang, q: text });
	const response = await request(`${API}/translate_tts?${query}`);
	return await response.bytes();
};

/**
 * The web app's own RPC. Its payloads are positional arrays, but it has a
 * separate rate limit, so it still answers when `lookup` is being throttled.
 */
const rpc = async (id: string, args: unknown[]) => {
	const response = await request(
		`https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=${id}&rt=c`,
		{ "f.req": JSON.stringify([[[id, JSON.stringify(args)]]]) },
	);
	const line = (await response.text()).split("\n")
		.find((line) => line.startsWith('[["wrb.fr"'));
	return JSON.parse(JSON.parse(line ?? "null")[0][2]);
};

/** Translation only, up to 5,000 characters, for when `lookup` fails. */
export const lookupFallback = async (
	text: string,
	from: string,
	to: string,
): Promise<Lookup> => {
	const payload = await rpc("MkEWBc", [[text, from, to, 1], []]);
	if (!payload) throw new Error("Google Translate returned no translation");
	// Gendered words have two entries, masculine last like in `lookup`.
	const translation = payload[1][0].at(-1);
	const sentences: [text: string, _: unknown, spaceBefore?: true][] =
		translation[5] ?? [[translation[0]]];
	return {
		src: payload[2],
		sentences: sentences.map(([text, _, spaceBefore]) => ({
			trans: spaceBefore ? ` ${text}` : text,
		})),
	};
};

/** Autocomplete suggestions for a word. */
export const suggest = async (
	text: string,
	from: string,
	to: string,
): Promise<[text: string, translation: string][] | undefined> =>
	(await rpc("AVdN8", [text, from, to]))?.[0];
