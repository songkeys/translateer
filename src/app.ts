import { serveDir } from "@std/http/file-server";
import { fromFileUrl } from "@std/path";
import { BlockedError } from "./google.ts";
import { LimitError, translate } from "./translate.ts";

const publicDir = fromFileUrl(new URL("./public", import.meta.url));

const readOptions = async (req: Request) => {
	const query = Object.fromEntries(new URL(req.url).searchParams);
	const body = await req.json().catch(() => ({})); // optional
	const { text, from = "auto", to = "zh-CN", audio } = { ...query, ...body };
	if (!text.trim()) return undefined;
	return { text, from, to, audio: audio === true || audio === "true" };
};

const failure = (status: number, message: string, retryAt?: number) => {
	const response = Response.json({ error: 1, message }, { status });
	if (retryAt !== undefined) {
		const seconds = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
		response.headers.set("retry-after", String(seconds));
	}
	return response;
};

const api = async (req: Request) => {
	const options = await readOptions(req).catch(() => undefined);
	if (!options) return failure(400, "text is required");

	const started = performance.now();
	const { text, from, to } = options;
	// Logs never contain the text itself.
	const log = (outcome: string) =>
		console.log(
			`${from}→${to} ${text.length} chars ${outcome} ${
				Math.round(performance.now() - started)
			}ms`,
		);

	try {
		// Only Cloudflare sets this. Without it, clients are not limited.
		const client = req.headers.get("cf-connecting-ip");
		const result = await translate(options, client);
		log(result.partial ? "partial" : "ok");
		const cacheControl = result.partial ? "no-store" : "public, max-age=86400";
		return Response.json(result, {
			headers: { "cache-control": cacheControl },
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		log(`failed: ${message}`);
		if (error instanceof LimitError) {
			return failure(429, message, error.retryAt);
		}
		if (error instanceof BlockedError) {
			return failure(503, message, error.retryAt);
		}
		return failure(500, message);
	}
};

const server = Deno.serve(
	{ port: Number(Deno.env.get("PORT") ?? 8999) },
	(req) =>
		new URL(req.url).pathname === "/api"
			? api(req)
			: serveDir(req, { fsRoot: publicDir, quiet: true }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	Deno.addSignalListener(signal, () => server.shutdown());
}
