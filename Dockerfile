FROM denoland/deno:alpine-2.9.10

WORKDIR /app

COPY deno.json deno.lock ./
COPY src ./src

RUN deno cache --frozen src/app.ts

USER deno

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
	CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-8999}/"

CMD ["deno", "task", "start"]
