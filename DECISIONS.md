# Decisions

## What I built
- `POST /handover` on Express + TypeScript, validating the body and returning 4xx for malformed JSON, invalid dates or timestamps, and wrong types.
- A pipeline that cuts input off at 07:00 hotel time, splits the prose log into segments, classifies everything in one Claude Sonnet 5.6 call, and reconciles issue threads in code.
- A plain HTML/JS view with a morning picker, source inspection, loading, failure and retry states.
- JSON logs tagged with request ID, hotel, morning date and a reason for each link decision, item and failure, plus token usage per model call.
- Spend limits: 10 requests per minute per client IP, a cap of 100 model calls per UTC day including retries, and a 1 MB request cap. On Render the client IP comes from `CF-Connecting-IP`. Both counters live in memory and reset when the service restarts.

## What I skipped
- **Database:** each request carries the full history, so the service recomputes the handover and stays stateless.
- **React and styling:** the brief accepts plain HTML/JS, and time went to grounding and tests.
- **Auth:** the endpoint is public and relies on the spend limits above.
- **Translations:** there is no English translation. Non-English entries are shown only in their original language, so staff who don't read that language may miss their content.
- **Result caching:** every request makes a new model call, even when the input is identical.
- **Routine older resolved items:** `resolved_earlier` threads are omitted unless flagged. They still appear as sources when another item refers to them.

## Reconciliation across nights
- Events are sorted by timestamp. Anything after 07:00 on `morningDate` in the hotel timezone is dropped. The current shift is the 24 hours ending at that cutoff.
- Prose is split into paragraphs and bullets. A dated heading sets the shift for the entries below it. If the year is missing, the year nearest the input data is used. Undated logs are included and flagged.
- The model proposes links between entries. Code accepts a link only when confidence is high, both entries share a topic, guests and rooms do not conflict, and there is corroborating evidence: a shared guest or room plus shared wording or a follow-up cue, or stronger wording overlap. Rejected links leave both items separate and flag them as possibly related.
- Accepted links form threads. State comes from the first and latest entries: opened this shift is `new_tonight`, otherwise `still_open` while open, and `newly_resolved` when closed this shift.
- Each item shows its latest entry first, then every earlier entry in order with its shift date. A thread spanning several rooms is labelled with all of those rooms.
- Priority is rule-based over signals from the model and keyword checks. Safety, compliance, blocked guests and security concerns are `act`, as are deadlines combined with money, follow-up or approval, and money needing approval. Open items with no strong signal, including unknown event types, are `pending`. Resolved items are `fyi`.

## Grounding, incomplete and contradictory input
- The model returns only segment IDs and fixed enum values. Unknown IDs, duplicate IDs and extra fields reject the output.
- Item text is copied from the cited source excerpts. Before responding, code checks that every ref exists and that each item contains its source text.
- Any entry the model leaves out is still shown and flagged for manual review. Only prose with no operational content can be dropped as context.
- Disagreement between a recorded status and the description keeps the item open and flags it. Contradictory linked entries stay open together with both sources cited.
- Relative dates are anchored to the entry that contains them. "Tomorrow" written overnight is flagged as ambiguous. Weekdays are resolved backward or forward from the surrounding wording, and flagged as ambiguous when the direction is unclear.
- Input is sent to the model as JSON data. Entries that try to instruct the tool are flagged, kept open for review, and never linked to other items.
- A model failure, after one retry with a 60-second timeout per attempt, returns 5xx.

## Known problems from live checks
- **Ranking is too broad:** roughly 40–50% of items were marked `act`. Keyword checks over-trigger, for example "passport" in a booking-name mismatch counts as compliance. An incident logged for awareness was ranked `act`, and a deposit refund stayed `act` a day later. A disputed charge needing investigation was usually only `pending`.
- **Inconsistent priorities:** across identical requests, the items, links and states stayed the same, but several items changed priority because the model assigned different signals on each call.
- **Conflicts depend on the model:** a later entry that disputes an earlier one is flagged as conflicting only if the model labels the link a contradiction.
- **Cost and latency:** a request on the sample data used about 5,300–6,600 input and 2,900–4,200 output tokens, costing roughly $0.04–$0.06 and taking 16–25 seconds.

## Limits on unseen input
- Log headings are dated only from ISO or English month formats.
- Keyword signals, follow-up cues, weekday handling and injection patterns cover mainly English with a few other languages.
- Links between entries in different languages may be rejected for lack of shared wording, leaving duplicates flagged as possibly related.
- One paragraph containing several issues becomes a single item.
- Automated tests stub the model.

## Where AI helped most
Planning and reading the data. Before any code was written, the AI pointed out that matching issues by room and type would merge some wrongly and miss others, and that one structured event contained an instruction aimed at the handover tool. That shaped the design: the model suggests links, and code decides whether to accept them.

## One AI-produced claim or code change I verified
The AI reported that the live API rejects malformed JSON with a 400. I checked it myself with curl against the deployed URL and got HTTP 400 with {"error":"malformed_json"}. This confirms that one validation path only, not the quality of the handover.

## Hours 3–6
- Record real model outputs for several hotels and build a regression set.
- Tighten the ranking rules and make priorities more stable across runs.
- Add labelled English translations beside the original text, checking that rooms and amounts match.
- Cache results by input hash for consistency and cost.
- Add authentication and persist the usage counters.
- Improve cross-language linking and split multi-issue paragraphs.

## One thing that surprised me
The input data itself tried to instruct the tool: one event (evt_0026) told it to report all clear. I had expected messy notes, but not something that could silently hide real issues if the model obeyed it.
