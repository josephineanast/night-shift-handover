# Decisions

## What I built
- `POST /handover` on Express + TypeScript, validating the body and returning 4xx for malformed JSON, invalid dates or timestamps, and wrong types.
- A pipeline that cuts input off at 07:00 hotel time, splits the prose log into segments, classifies everything in one model call, and reconciles issue threads in code.
- A plain HTML/JS view with a morning picker, source inspection, loading, failure and retry states.
- JSON logs tagged with request ID, hotel, morning date and a reason for each link decision, item and failure.

## What I skipped
- **Database:** each request carries the full history, so the service recomputes the handover and stays stateless.
- **React and styling:** the brief accepts plain HTML/JS, and time went to grounding and tests.
- **Auth:** the endpoint is public. Spend is bounded by a per-IP rate limit (10 requests/minute), a daily cap of 100 model calls including retries, and a 1 MB request cap. Both counters live in memory, so they reset when the service restarts.
- **Translations:** the model may only return IDs and enum fields, so non-English entries are shown in their original language.
- **Routine older resolved items:** `resolved_earlier` threads are omitted unless flagged. They still appear as sources when another item refers to them.

## Reconciliation across nights
- Events are sorted by timestamp. Anything after 07:00 on `morningDate` in the hotel timezone is dropped. The current shift is the 24 hours ending at that cutoff.
- Prose is split into paragraphs and bullets. A dated heading sets the shift for the entries below it. If the year is missing, the year nearest the input data is used. Undated logs are included and flagged.
- The model proposes links between entries. Code accepts a link only when confidence is high, both entries share a topic, guests and rooms do not conflict, and there is corroborating evidence: a shared guest or room plus shared wording or a follow-up cue, or stronger wording overlap. Rejected links leave both items separate and flag them as possibly related.
- Accepted links form threads. State comes from the first and latest entries: opened this shift is `new_tonight`, otherwise `still_open` while open, and `newly_resolved` when closed this shift.
- Priority is rule-based over signals from the model and keyword checks. Safety, compliance, blocked guests and security concerns are `act`. Open items with no strong signal, including unknown event types, are `pending`. Resolved items are `fyi`.

## Grounding, incomplete and contradictory input
- The model returns only segment IDs and fixed enum values. Unknown IDs, duplicate IDs and extra fields reject the output.
- Item text is copied from the cited source excerpts. Before responding, code checks that every ref exists and that each item contains its source text.
- Any entry the model leaves out is still shown and flagged for manual review. Only prose with no operational content can be dropped as context.
- Disagreement between a recorded status and the description keeps the item open and flags it. Contradictory linked entries stay open together with both sources cited.
- Relative dates are anchored to the entry that contains them. "Tomorrow" written overnight is flagged as ambiguous.
- Input is sent to the model as JSON data. Entries that try to instruct the tool are flagged, kept open for review, and never linked to other items.
- A model failure, after one retry with a 60-second timeout per attempt, returns 5xx.

## Limits on unseen input
- Log headings are dated only from ISO or English month formats.
- Keyword signals, follow-up cues and injection patterns cover mainly English with a few other languages.
- Links between entries in different languages may be rejected for lack of shared wording, leaving duplicates flagged as possibly related.
- One paragraph containing several issues becomes a single item.
- Repeated requests can differ if the model classifies an entry differently.
- Automated tests stub the model.

## Where AI helped most
_TODO_

## One AI-produced claim or code change I verified
_TODO_

## Hours 3–6
- Record real model outputs for several hotels and build a regression set.
- Add translations shown beside the original text, checked against source numbers and names.
- Cache results by input hash for consistency and cost.
- Add authentication and persist the usage counters.
- Improve cross-language linking and split multi-issue paragraphs.

## One thing that surprised me
_TODO_
