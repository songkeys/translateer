// The only file that knows about Google. Plain HTTP: no browser, cookies or tokens.

const API = "https://translate.googleapis.com";
const TIMEOUT_MS = 10_000;
const MAX_SPEECH_LENGTH = 200;

// Google blocks an IP that sends too much, separately for each endpoint, and says the
// block ends "shortly after those requests stop". So a 429 pauses it for an hour.
const PAUSE_MS = 60 * 60_000;
const pausedUntil = { lookup: 0, rpc: 0 };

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

/** Google is blocking this server and will not be asked before `retryAt`. */
export class BlockedError extends Error {
	constructor(readonly retryAt: number) {
		super("Google is blocking this server, try again later");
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

const requestUnlessPaused = async (
	endpoint: keyof typeof pausedUntil,
	url: string,
	form: Record<string, string>,
) => {
	if (Date.now() >= pausedUntil[endpoint]) {
		try {
			return await request(url, form);
		} catch (error) {
			if (!(error instanceof GoogleError) || error.status !== 429) throw error;
			pausedUntil[endpoint] = Date.now() + PAUSE_MS;
			console.warn(`Google blocked ${endpoint}, leaving it alone for an hour`);
		}
	}
	throw new BlockedError(Math.min(...Object.values(pausedUntil)));
};

/** Translation, transliteration, spelling and dictionary data in one call. */
export const lookup = async (
	text: string,
	from: string,
	to: string,
): Promise<Lookup> => {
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
	const response = await requestUnlessPaused(
		"lookup",
		`${API}/translate_a/single?${query}`,
		{ q: text },
	);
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
	const response = await requestUnlessPaused(
		"rpc",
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
