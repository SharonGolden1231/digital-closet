# Label read v2: model comparison

Generated: 2026-11-30T20:38:33.651Z · 19 items (20 photos) · answer key `scripts/label-eval/expected.json` (corrected 2026-11-30) · prompt fingerprint `4ec58fa779` · Brief A section 4.
Prices per million tokens (input / output), checked 2026-11-30: claude-opus-4-5 $5.00 / $25.00 · claude-sonnet-5-5 $2.00 / $10.00 · claude-haiku-5-5 $0.10 / $0.50.

Scored runs (current prompt, raw replies in `scripts/label-eval/raw-outputs.json`): claude-opus-4-5 ×1, claude-sonnet-5-5 ×0, claude-haiku-5-5 ×0 · 19 calls · $0.5203. 7 saved run(s) made with an older prompt are not scored.
Every row is scored on exactly what `api/label-read.ts` returns: the model reply, the server status rules, and the server checks (barcode check digit; barcode/style-code colour cross-check). Photos shrunk like the app does (longest side 2000 px, JPEG 85%). temperature 0 on claude-opus-4-5; the 5.5 models reject a temperature setting, so they run at their default and vary between runs.

Escalation row: claude-haiku-5-5 first; claude-opus-4-5's result for the same item is used instead only when Haiku's result has other codes but no style code and no valid barcode, or a barcode conflict. Never escalated: brand_only, care_only, not_a_tag. Each Haiku run is combined with the claude-opus-4-5 run (from the saved runs, no extra calls). Cost per item = Haiku's cost + claude-opus-4-5's cost on escalated items.

Scoring: compare ignoring case and spaces; a field expected empty that comes back filled = invented (counts as wrong); `skip` fields are not scored. Accuracy = average across runs, with the range (lowest–highest run) for the two lookup keys. "Wrong barcodes" = a barcode returned after the checks that is not the right one (missing barcodes are not counted here).

## Summary

| Model | Runs | barcode | style_code | color_code | size_printed | status | Invented (per run) | Wrong barcodes after checks (per run) | Errors: no valid reply (per run) | Escalated | Avg time / item | Avg cost / item |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| claude-opus-4-5 | 1 | 84% (of 19) | 94% (of 17) | 100% (of 16) | 100% (of 11) | 89% (of 19) | 0 | 0 | 0 | – | 5.0 s | $0.0274 |

## Recommendation

**Keep claude-opus-4-5**: no cheaper option meets the rule. .

Rule (Brief A): the cheapest model with equal or better accuracy than today's (claude-opus-4-5) on style_code, color_code, barcode and size, and zero invented values. Applied to average accuracy across runs. claude-opus-4-5 ran once, so its numbers carry the same run-to-run uncertainty as a single run of the others.

## Barcodes rejected by the checks

Not returned as `barcode`: the digits went to `barcode_unverified` and `barcode` was added to `conflicts`. Reason: check digit failed, or a valid barcode carrying the style code's MODEL+FABRIC at positions 2–8 that is not 14 digits long.

| Model | Run | Item | Digits read | Expected | Reason |
|---|---|---|---|---|---|
| claude-opus-4-5 | 1 | 3963 | 0668855716023 (13 digits) | 06688555716023 | check digit |
| claude-opus-4-5 | 1 | 3968 | 3628022620001 (13 digits) | 36280226200018 | check digit |
| claude-opus-4-5 | 1 | 3975 | 0573154872101 (13 digits) | 05731548721014 | length (not 14 digits) |

## Misses by item (after checks)

Each cell: number of runs wrong, then what was returned (· separates runs). Empty cell = right in every run.

| Item | Field | Expected | claude-opus-4-5 |
|---|---|---|---|
| 3958 | status | ok | 1/1: partial |
| 3963 | barcode | 06688555716023 | 1/1: (empty) |
| 3964 | style_code | 122897 or RPVT 01-04-41574-SP25 | 1/1: 01-04-41574-SP25 |
| 3968 | barcode | 36280226200018 | 1/1: (empty) |
| 3971 | status | ok | 1/1: partial |
| 3975 | barcode | 05731548721014 | 1/1: (empty) |

## Per run

| Model | Run | brand | style_code | color_code | barcode | size_printed | status | Invented | Wrong barcodes | Escalated | Cost / item |
|---|---|---|---|---|---|---|---|---|---|---|---|
| claude-opus-4-5 | 1 | 18/18 | 16/17 | 16/16 | 16/19 | 11/11 | 17/19 | 0 | 0 | – | $0.0274 |
