# Translateer

A free Google Translate API with dictionary entries and pronunciation audio.

> This service is provided to the public for **educational purposes only**.

## Demo and Usage

Try it out:

```bash
curl 'https://t.song.work/api?text=hello&from=en&to=zh-CN'
```

To include pronunciation audio as data URLs for the source text, translated
text, and dictionary headwords when available:

```bash
curl 'https://t.song.work/api?text=chien&from=fr&to=en&audio=true'
```

For long text, send the same fields as a JSON body:

```bash
curl 'https://t.song.work/api' -H 'Content-Type: application/json' \
  -d '{"text": "hello", "from": "en", "to": "zh-CN"}'
```

Visit <https://t.song.work/> to see more usage.

This free demo is best-effort. It never logs the text you translate and only
keeps recent answers in memory. Each IP address gets 60 new translations per 10
minutes; to translate more, host it yourself.

## How It Works

Translateer calls the HTTP endpoints behind Google Translate directly. It needs
no browser, cookies or API key.

- One request returns the translation, typo correction, pronunciation and
  dictionary data. For a dictionary word, two more fetch the entry of its
  translation and autocomplete suggestions.
- Only the translation is required. When anything else fails, it is left out and
  the response is marked `"partial": true`.
- Google limits requests per IP address, so identical requests are answered from
  memory. While Google blocks the main endpoint, translations come from the one
  its web page uses, without dictionary data and for up to 5,000 characters.
- Google lifts a block only after the requests stop, so a blocked endpoint is left
  alone for an hour. While both are blocked, the API returns 503.
- Behind Cloudflare, each client IP address gets 60 new translations per 10
  minutes, so one client cannot use up Google's limit for everyone. Answers from
  memory do not count.

## Self-Hosted

### Option 1: Serve with Docker (Recommended)

1. Clone the repository

   ```bash
   git clone https://github.com/songkeys/translateer.git
   ```

2. Build and run Dockerfile

   ```bash
   docker build -t translateer .
   docker run -d -p 8999:8999 translateer
   ```

### Option 2: Serve Locally

1. Clone the repository

   ```bash
   git clone https://github.com/songkeys/translateer.git
   ```

2. Run the server

   ```bash
   deno task start
   ```

### Environment Variables

See the markdown table below:

| Variable | Description       | Default |
| -------- | ----------------- | ------- |
| `PORT`   | Port to listen on | `8999`  |

### Development

```bash
deno task test       # offline
deno task test:live  # asks Google
```

## Response Shape

The API returns a nested response shaped around the source side (`from`) and
target side (`to`):

```json
{
  "result": "dog",
  "from": {
    "audio": "data:audio/mpeg;base64,...",
    "dictionary": {
      "headword": "chien",
      "audio": "data:audio/mpeg;base64,...",
      "examples": ["..."],
      "definitions": {
        "noun": [{ "definition": "...", "example": "..." }]
      },
      "synonyms": {
        "noun": [{ "labels": ["informal"], "words": ["..."] }]
      },
      "translations": {
        "noun": [
          {
            "translation": "dog",
            "reversedTranslations": ["chien"],
            "frequency": "common"
          }
        ]
      }
    }
  },
  "to": {
    "pronunciation": "Kon'nichiwa",
    "audio": "data:audio/mpeg;base64,...",
    "dictionary": {
      "headword": "dog",
      "pronunciation": "dɔɡ"
    }
  }
}
```

Notes:

- `result` is always present.
- `partial` is `true` when some optional data could not be fetched, and absent
  otherwise.
- `from.detectedLanguage` only appears when `from` is `auto`.
- `from.didYouMean` and `from.suggestions` only appear when Google returns them.
- `to.gendered` holds the `masculine` and `feminine` translations when Google
  offers both.
- Audio fields only appear when `audio=true`, for text of up to 200 characters.
- Errors return `{ "error": 1, "message": "..." }` with status 400, 429, 500 or
  503. A 429 or 503 comes with a `Retry-After` header.

## Raycast Extension

An easy-to-use [Raycast](https://www.raycast.com) extension is provided. Check
[songkeys/raycast-extensions#Translateer](https://github.com/songkeys/raycast-extensions#translateer)
for more details.

![raycast-extension-preview](https://user-images.githubusercontent.com/22665058/142718320-871b0c71-7e30-422a-889d-51d0bc6dcf88.png)
