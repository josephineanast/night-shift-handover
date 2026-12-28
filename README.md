# Night-shift handover

Generates a grounded morning handover from structured hotel events and free-text night logs.

- Browser: https://night-shift-handover-argy.onrender.com
- API: `POST https://night-shift-handover-argy.onrender.com/handover`

## Run locally

```sh
npm install
[ -f .env ] || cp .env.example .env   # set ANTHROPIC_API_KEY in .env
npm run dev
npm test
```

## Sample request

```sh
jq --rawfile prose data/night-logs.md \
  '{hotel, events, proseText: $prose, morningDate: "2026-05-30"}' data/events.json |
curl -s https://night-shift-handover-argy.onrender.com/handover \
  -H 'content-type: application/json' -d @-
```

See [DECISIONS.md](DECISIONS.md) for design notes and limits.
