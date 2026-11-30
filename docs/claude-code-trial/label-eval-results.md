# Label read v2: model comparison

Generated: 2026-11-30T15:19:02.677Z · 19 items (20 photos) · answer key `scripts/label-eval/expected.json` (corrected 2026-11-30) · prompt fingerprint `c77ee2de33` · Brief A section 4.
Prices per million tokens (input / output), checked 2026-11-30: claude-opus-4-5 $5.00 / $25.00 · claude-sonnet-5-5 $2.00 / $10.00 · claude-haiku-5-5 $0.10 / $0.50.

Scored runs (current prompt, raw replies in `scripts/label-eval/raw-outputs.json`): claude-opus-4-5 ×1, claude-sonnet-5-5 ×3, claude-haiku-5-5 ×3 · 133 calls · $1.6305.
Every row is scored on exactly what `api/label-read.ts` returns: the model reply, the server status rules, and the server checks (barcode check digit; barcode/style-code colour cross-check). Photos shrunk like the app does (longest side 2000 px, JPEG 85%). temperature 0 on claude-opus-4-5; the 5.5 models reject a temperature setting, so they run at their default and vary between runs.

Escalation row: claude-haiku-5-5 first; claude-opus-4-5's result for the same item is used instead only when Haiku's result has other codes but no style code and no valid barcode, or a barcode conflict. Never escalated: brand_only, care_only, not_a_tag. Each Haiku run is combined with the claude-opus-4-5 run (from the saved runs, no extra calls). Cost per item = Haiku's cost + claude-opus-4-5's cost on escalated items.

Scoring: compare ignoring case and spaces; a field expected empty that comes back filled = invented (counts as wrong); `skip` fields are not scored. Accuracy = average across runs, with the range (lowest–highest run) for the two lookup keys. "Wrong barcodes" = a barcode returned after the checks that is not the right one (missing barcodes are not counted here).

## Summary

| Model | Runs | barcode | style_code | color_code | size_printed | status | Invented (per run) | Wrong barcodes after checks (per run) | Errors: no valid reply (per run) | Escalated | Avg time / item | Avg cost / item |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| claude-opus-4-5 | 1 | 84% (of 19) | 94% (of 17) | 100% (of 16) | 100% (of 11) | 89% (of 19) | 0 | 0 | 0 | – | 5.9 s | $0.0267 |
| claude-sonnet-5-5 | 3 | 86% (84%–89%, of 19) | 88% (88%–88%, of 17) | 94% (of 16) | 94% (of 11) | 70% (of 19) | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 1 / 1 | – | 3.5 s | $0.0184 |
| claude-haiku-5-5 | 3 | 89% (89%–89%, of 19) | 80% (71%–88%, of 17) | 94% (of 16) | 100% (of 11) | 82% (of 19) | 0 / 0 / 1 | 0 / 1 / 0 | 0 / 0 / 0 | – | 6.6 s | $0.0013 |
| escalation (haiku → opus) | 3 | 89% (89%–89%, of 19) | 84% (71%–94%, of 17) | 94% (of 16) | 100% (of 11) | 86% (of 19) | 0 / 0 / 1 | 0 / 1 / 0 | 0 / 0 / 0 | 18% of items | 7.6 s | $0.0059 |

## Recommendation

**Keep claude-opus-4-5**: no cheaper option meets the rule. claude-sonnet-5-5: style_code 88% vs 94%, color_code 94% vs 100%, size_printed 94% vs 100%, 2 reply(ies) not valid JSON across runs; claude-haiku-5-5: style_code 80% vs 94%, color_code 94% vs 100%, 1 invented value(s) across runs; escalation (haiku → opus): style_code 84% vs 94%, color_code 94% vs 100%, 1 invented value(s) across runs.

Rule (Brief A): the cheapest model with equal or better accuracy than today's (claude-opus-4-5) on style_code, color_code, barcode and size, and zero invented values. Applied to average accuracy across runs. claude-opus-4-5 ran once, so its numbers carry the same run-to-run uncertainty as a single run of the others.

## Barcodes rejected by the checks

Not returned as `barcode`: the digits went to `barcode_unverified` and `barcode` was added to `conflicts`. Reason: check digit failed, or a valid barcode carrying the style code's MODEL+FABRIC at positions 2–8 that is not 14 digits long.

| Model | Run | Item | Digits read | Expected | Reason |
|---|---|---|---|---|---|
| claude-opus-4-5 | 1 | 3963 | 0668855716023 (13 digits) | 06688555716023 | check digit |
| claude-opus-4-5 | 1 | 3968 | 3628022620001 (13 digits) | 36280226200018 | check digit |
| claude-opus-4-5 | 1 | 3975 | 0573154872101 (13 digits) | 05731548721014 | length (not 14 digits) |
| claude-sonnet-5-5 | 1 | 3963 | 0668855716023 (13 digits) | 06688555716023 | check digit |
| claude-sonnet-5-5 | 1 | 3968 | 3628022620018 (13 digits) | 36280226200018 | check digit |
| claude-sonnet-5-5 | 2 | 3963 | 0668855716023 (13 digits) | 06688555716023 | check digit |
| claude-sonnet-5-5 | 2 | 3968 | 3628022620018 (13 digits) | 36280226200018 | check digit |
| claude-sonnet-5-5 | 3 | 3963 | 0668855716023 (13 digits) | 06688555716023 | check digit |
| claude-sonnet-5-5 | 3 | 3968 | 3628022620018 (13 digits) | 36280226200018 | check digit |
| claude-haiku-5-5 | 1 | 3963 | 0668855716023 (13 digits) | 06688555716023 | check digit |
| claude-haiku-5-5 | 1 | 3968 | 3628022620018 (13 digits) | 36280226200018 | check digit |
| claude-haiku-5-5 | 2 | 3963 | 0668855716023 (13 digits) | 06688555716023 | check digit |
| claude-haiku-5-5 | 3 | 3963 | 0668855716023 (13 digits) | 06688555716023 | check digit |
| claude-haiku-5-5 | 3 | 3968 | 3628022620018 (13 digits) | 36280226200018 | check digit |

## Misses by item (after checks)

Each cell: number of runs wrong, then what was returned (· separates runs). Empty cell = right in every run.

| Item | Field | Expected | claude-opus-4-5 | claude-sonnet-5-5 | claude-haiku-5-5 | escalation (haiku → opus) |
|---|---|---|---|---|---|---|
| 3958 | style_code | ML041-Z293S or ML041-Z2935 |  |  | 2/3: ML041-Z293 · ML041-Z293 | 2/3: ML041-Z293 · ML041-Z293 |
| 3958 | status | ok | 1/1: partial | 3/3: partial · partial · partial |  |  |
| 3959 | style_code | AM0781 |  | 3/3: (empty) · (empty) · (empty) | 3/3: (empty) · (empty) · (empty) | 1/3: (empty) |
| 3959 | status | partial |  | 3/3: care_only · care_only · care_only | 3/3: unreadable · care_only · unreadable | 1/3: care_only |
| 3961 | style_code | 6HYP18 YNPNZ or 6HYP18 |  |  | 1/3: (empty) | 1/3: (empty) |
| 3961 | color_code | (empty) |  |  | 1/3: YNPNZ | 1/3: YNPNZ |
| 3961 | status | ok |  |  | 1/3: brand_only | 1/3: brand_only |
| 3962 | brand | (empty) |  | 2/3: (error) · (error) |  |  |
| 3962 | color_code | 99 |  | 3/3: (empty) · (error) · (error) | 2/3: (empty) · (empty) | 2/3: (empty) · (empty) |
| 3962 | barcode | 8445791512981 |  | 2/3: (error) · (error) |  |  |
| 3962 | size_printed | 34 |  | 2/3: (error) · (error) |  |  |
| 3962 | status | partial |  | 2/3: (error) · (error) |  |  |
| 3963 | barcode | 06688555716023 | 1/1: (empty) | 3/3: (empty) · (empty) · (empty) | 3/3: (empty) · (empty) · (empty) | 3/3: (empty) · (empty) · (empty) |
| 3964 | style_code | 122897 or RPVT 01-04-41574-SP25 | 1/1: 01-04-41574-SP25 |  |  |  |
| 3965 | style_code | SG 29.2.248.03 or 29.2.248.03 |  | 3/3: (empty) · (empty) · (empty) | 3/3: (empty) · (empty) · (empty) | 3/3: (empty) · (empty) · (empty) |
| 3965 | status | partial |  | 3/3: brand_only · brand_only · brand_only | 3/3: brand_only · brand_only · brand_only | 3/3: brand_only · brand_only · brand_only |
| 3967 | status | brand_only |  | 3/3: unreadable · unreadable · unreadable |  |  |
| 3968 | barcode | 36280226200018 | 1/1: (empty) | 3/3: (empty) · (empty) · (empty) | 3/3: (empty) · 3680226200018 · (empty) | 3/3: (empty) · 3680226200018 · (empty) |
| 3969 | brand | Saisei |  |  | 3/3: Salsel · Salsel · Salsel | 3/3: Salsel · Salsel · Salsel |
| 3971 | status | ok | 1/1: partial | 3/3: brand_only · brand_only · brand_only | 3/3: unreadable · unreadable · unreadable | 3/3: partial · partial · partial |
| 3973+3974 | style_code | V803679902 |  |  | 1/3: V803697902 | 1/3: V803697902 |
| 3975 | barcode | 05731548721014 | 1/1: (empty) |  |  |  |

## Per run

| Model | Run | brand | style_code | color_code | barcode | size_printed | status | Invented | Wrong barcodes | Escalated | Cost / item |
|---|---|---|---|---|---|---|---|---|---|---|---|
| claude-opus-4-5 | 1 | 18/18 | 16/17 | 16/16 | 16/19 | 11/11 | 17/19 | 0 | 0 | – | $0.0267 |
| claude-sonnet-5-5 | 1 | 18/18 | 15/17 | 15/16 | 17/19 | 11/11 | 14/19 | 0 | 0 | – | $0.0180 |
| claude-sonnet-5-5 | 2 | 17/18 | 15/17 | 15/16 | 16/19 | 10/11 | 13/19 | 0 | 0 | – | $0.0188 |
| claude-sonnet-5-5 | 3 | 17/18 | 15/17 | 15/16 | 16/19 | 10/11 | 13/19 | 0 | 0 | – | $0.0186 |
| claude-haiku-5-5 | 1 | 17/18 | 15/17 | 15/16 | 17/19 | 11/11 | 16/19 | 0 | 0 | – | $0.0013 |
| claude-haiku-5-5 | 2 | 17/18 | 12/17 | 16/16 | 17/19 | 11/11 | 15/19 | 0 | 1 | – | $0.0013 |
| claude-haiku-5-5 | 3 | 17/18 | 14/17 | 14/16 | 17/19 | 11/11 | 16/19 | 1 | 0 | – | $0.0013 |
| escalation (haiku → opus) | 1 | 17/18 | 16/17 | 15/16 | 17/19 | 11/11 | 17/19 | 0 | 0 | 21% | $0.0068 |
| escalation (haiku → opus) | 2 | 17/18 | 12/17 | 16/16 | 17/19 | 11/11 | 15/19 | 0 | 1 | 11% | $0.0040 |
| escalation (haiku → opus) | 3 | 17/18 | 15/17 | 14/16 | 17/19 | 11/11 | 17/19 | 1 | 0 | 21% | $0.0068 |

Items escalated to claude-opus-4-5, per Haiku run: run 1: 3959, 3963, 3968, 3971 · run 2: 3963, 3971 · run 3: 3959, 3963, 3968, 3971
