# Vestry: actions to close before going live (pilot wave 1)

Last updated: 2026-11-19. Source of truth: this file in the repo (docs/go-live-checklist.md); the Project copy claude/go-live-checklist.md is retired once this is committed. One list of everything that must be done before the first pilot user gets an invite. Details and history for many items are in claude/digital-closet-open-questions.md. Tick an item only when it is done in PRODUCTION (DEV does not count).

Merge gate: GitHub pull request #4 (phase3a-onboarding -> main, DRAFT, 26 commits, tested head 38f7fa4) is merged ON go-live day, after sections A-C below are done. Merging deploys to production at once; the current production database does not have the new tables. New work branches from phase3a-onboarding; when a branch passes its test, phase3a-onboarding is moved forward to it so PR #4 always carries everything tested.

## A. Name, domain and email (new 2026-11-18)
- [ ] Final app name. Decide before Apple setup: the App Store name can change later, but the iPhone app ID (bundle identifier, e.g. com.<company>.<app>) can NEVER change once the app is uploaded. Do a quick trademark and App Store name search first.
- [ ] Buy the domain for the final name (also used for the privacy policy, terms and support pages).
- [ ] Connect the domain to the Vercel project as the production address. Needed for users to reach the app at all: Vercel Authentication currently protects every address except custom domains, so pilot users on a vercel.app address would hit Vercel's login wall (seen on Sharon's iPhone and in a private window, 2026-11-18). Alternative if no domain yet: set Vercel Deployment Protection to "Preview deployments only".
- [ ] Email sending service on that domain (proposal: Resend, free up to 3,000 emails/month). Verify the domain with the 3 DNS records it gives.
- [ ] Supabase custom SMTP (Authentication > SMTP Settings): sender name = app name, sender address on the domain. Today reset emails come from "Supabase", which looks like phishing, and Supabase's built-in email only reaches the team's own addresses, a few per hour.
- [ ] Branded email templates (Authentication > Email Templates): reset password, confirm email. Claude drafts the text once the name is final.
- [ ] Request-access approval email sent automatically ("You're in" + code + link), code still shown to Sharon as a backup. Today no email is sent: Sharon copies the message and sends it herself. Build once the email service exists.
- [ ] Rename "Digital Closet" in the app once the name is final.

## B. Production setup (in order)
- [ ] New Supabase Pro project in a US region (the current production project "Digital Closet production" is in Tokyo, ap-northeast-1, and has no users).
- [ ] Apply ALL migration files in supabase/migrations/ to the new project, in filename order, starting from 20261013130000_phase1_foundation.sql (19 files as of 2026-12-15, the last being 20261215130000_catalog_feedback.sql). main never received phases 1, 2a, 2b, 3a and 3b, so nothing can be assumed to exist.
- [ ] Run the preview test against production on an iPhone as well as a computer (invite sign-up, request access + approve + joined label, consent, intro questions, two-account check, delete + cancel, purge dry run) before any invite is sent.
- [ ] Production environment variables in Vercel: own CRON_SECRET (separate from preview), own CONSENT_HASH_KEY (new, kept in the password manager; losing it makes archived consent unmatchable), Supabase URL and keys of the NEW project, Anthropic key with a spend limit, PostHog key for production.
- [ ] Supabase Authentication > URL Configuration: Site URL and Redirect URLs for the production address (password reset links land there).
- [ ] Sign-ups OFF in Supabase (accounts only through invite codes). Stays off for good: no "first N users without a code".
- [ ] Sharon's production account (sharongol1231@gmail.com): admin flag on, email confirmed, 3 personal invite codes issued. The only account that gets codes by hand.
- [ ] Merge pull request #4 (Sharon, in GitHub), then confirm the production deploy is ready.
- [ ] Before wave 1: admin query or view listing product_catalog rows by removed_count (highest first, with brand, style code, colour, source page and picture link), so a wrong shared match can be checked and corrected by hand. Rows are never deleted automatically.
- [ ] First wave: Sharon creates founder codes with admin-cap or approves waiting-list requests, and sends the codes personally.
- [ ] Upgrade Vercel to Pro before the pilot: Hobby is for non-commercial use and allows 12 functions (9 API files as of 2026-12-16: access, admin-cap, admin-requests, chat, items, label, lookup-item, purge, user; other addresses are rewrites in vercel.json).
- [ ] Purge dry run on production after deploy; confirm the nightly job runs.
- [ ] Rate limits on login and AI routes (request-access already limited to 5 per network per hour); backups on.
- [ ] Old Tokyo production project: pause or delete after the new one is live (it holds no users).
- [ ] Photo link settings in production (app_settings, SQL editor): web_images stays "off" until the lawyer answers (then "pilot" or "all"); lookup_user_daily 30; lookup_global_daily_credits 1000 (a warning in the Vercel logs, lookups are not stopped). Confirm the daily /api/lookup-deferred cron (04:00 UTC) runs after deploy.
- [ ] Choose the Firecrawl plan before the pilot; set the real price per credit in the lookup cost constant (testing uses the free allowance and a placeholder $0.005/credit). Check the plan's price per credit keeps a 6-credit item under $0.01 (on Hobby it may not).

## C. Legal and store (with the lawyer)
- [ ] Privacy policy and terms published on the domain (AI use, analytics, measurements, consent archive retention, waiting-list emails of non-users, subprocessors: Supabase, Vercel, Anthropic, Firecrawl, PostHog EU, email provider).
- [ ] Waiting list: how long to keep emails of people who were declined or never joined (proposal: delete after 12 months; Sharon can delete any request at once today). The form says "we only use your email to send you an invite; ask us to remove it at any time": needs a support address once the domain exists.
- [ ] Review the AI consent wording and the body measurements consent wording in the app.
- [ ] Web pictures shown by link only (never stored on our servers): rights position for retailer, resale and brand photos; privacy of loading third-party pictures in the app (the user's phone contacts the source site, which sees the IP address). Name it in the privacy policy.
- [ ] Apple Developer enrollment (individual or company decided first).
- [ ] App Store privacy "nutrition label", demo login for Apple's reviewer, screenshots.
- [ ] Sign in with Apple alongside Google (store requirement once Google sign-in exists).
- [ ] GS1 membership (GS1 Israel) for registry API brand lookup from barcodes: price it; not used in the pilot.

## D. Pilot operations
- [ ] First wave size (release cap) and the rule for raising it (Sharon approves).
- [ ] Monthly AI budget and measured cost per onboarded user.
- [ ] Support channel: where users report problems and who answers.
- [ ] Error monitoring and a daily cost report.
- [ ] Pilot dashboard in PostHog for the success criteria (30+ items in 7 days, recommendation + feedback in week 2, positive feedback share, week-3 return). Filter out Sharon's and any test accounts.
- [ ] "New version available — tap to refresh" notice, so fixes reach people who keep the app open (found 2026-11-18: an open tab keeps running the old version after a release). Small; before wave 1.
- [ ] Admin Invites view: every invite code (founder codes from admin-cap, approved requests, personal invites between users) with who created it, when, used or not, and by which account. Needed once codes start moving between users. Today only the Requests tab shows codes (approved requests only).
- Note for Sharon: in the Requests tab use Decline for a "no"; Delete removes the request and its email permanently (use it when someone asks to be removed).

## E. Product work still to ship before wave 1
- [ ] Batch upload (tag + camera), perfect-fit flag, seconds-per-item tracking. Design approved 2026-11-30: docs/design/batch-upload.md.
- [ ] Home screen looks from day one + always-on stylist chat.
- [ ] Tag-to-picture search (after the lawyer answers on web images).
- [ ] Recommendations from the real closet, "wear this", wear log, outfit feedback.
- [ ] iPhone app wrapper (Capacitor) and TestFlight build.
- [ ] Not-a-tag → Use Camera must carry the same photo into the camera flow (found in the 2026-11-30 preview test).

## F. Tag lookup – picture-matching logic (decide before go-live: keep / change)
Status: proposed in the tag lookup test (2026-11-29), not built, not approved.
Search order when matching a tag to a product picture:
1. Exact reference (model/fabric/colour; size removed), sold or out-of-stock pages count
2. Same model, other fabric or wash
3. Same brand, similar item found from the description – shown as "Similar style from [brand]"
4. No match → "No picture found": take a photo of this item only, or save without a picture (Tags mode never asks for a garment photo otherwise)
5. Other brand's similar item – hidden information for styling only, never shown as the item
Rules to confirm:
- Item data (reference, colour, size) always comes from the tag and photo, never from the picture
- Store the match level (A exact / B other colour / C same model name / D similar) and the evidence (picture source + source that proves the match)
- Two matching links: compare features; if identical, use the cleanest photo and keep the reference link as proof
- 2+ candidates: show all of them, the user chooses
- Search the brand's home market and largest store first, never only the user's country
- Inditex brands: build the product address from the barcode (section + model + fabric code, colorId)
- Check every link opens and has a picture before saving it
- Videos (TikTok/Instagram reels): reference link only, never a picture source
- Blocked: .ir domains and torob.com; never get around a site's anti-bot protection
- Web pictures are shown by link to the source, never stored; weekly link check; icon fallback and "Picture no longer available — take a photo?" when a link breaks; pictures load without sending the referring page
- Cost cap per item (decided 2026-11-30): max 6 Firecrawl credits (was 5; raised 2026-12-03 so rule 9 and search 2 can both run) + 2 small-model calls; plain page reads only (no question/JSON formats); cache and direct routes (e.g. Inditex barcode → product address) before any search; cost recorded per call in match_attempts.cost_usd. Cap 6 kept (Sharon 2026-12-03): vs cap 5, +15 credits for +2 pictures (7 vs 5 pictures; 9.14 vs 9.80 credits per picture).
- Automatic lookup (feat/photo-link, Sharon 2026-12-15): every Tag Scan save with a style code or barcode starts the lookup on the server after the save answers. Pictures off: only when the brand is missing ("Unknown", "ITX") or the category is a guess. Over 30 lookups per user per UTC day the item is 'deferred' and the daily cron runs it the next day. Credits per lookup in match_attempts.credits. Only exact / other colour (labelled) / same model pictures are offered; "similar" is not offered. Shared catalog (product_catalog): checked before any search, a hit costs 0 credits; only strict matches are written (exact, barcode or reference found on the page; verified_by); a person accepting a suggestion never writes it; removals of a catalog picture are counted per row (removed_count), rows are never deleted automatically: check rows with a high count. Brands normalized from company names ("PULL & BEAR ESPAÑA S.A." → Pull&Bear; "ITX" → no brand + Inditex route); a typed brand is stored as typed and compared normalized.
- Brand and category sources: label | product_page | user | guess; product page may fill brand and replace a guessed category only for exact / other colour / same model matches (decided 2026-11-30).
Open questions:
- Decided 2026-11-30: Tags mode does not ask for a garment photo; full design in docs/design/batch-upload.md
- Lawyer: web images (retailer, resale, Instagram), other brands' photos, brand authenticity-code checks (Certilogo)
- Do we keep step 5 at all?
- REVISIT BEFORE GO-LIVE (Sharon 2026-11-30): how often the second, description-based search is needed, and how often the cost cap ends an item as "No picture found" when a second search might have found it. Measure on the preview test; if the share is material, raise the cap or change the search order.
- Search engine coverage (Sharon 2026-12-01): Firecrawl's search index misses pages Google has (e.g. Vince V803679902 on Poshmark, a 'noindex' page). Track misses with scripts/lookup-eval/misses.ts; Sharon checks them manually on Google; decide on a Google-based search API for the code search before go-live, based on how many Google finds we miss.
- Renumbered products (Sharon 2026-12-03): when a brand sells the same product under a new reference, treat it as same model with a note 'brand changed the code', only if the name, garment type and fabric composition all match. Collect examples via the misses list (renumbered column), then decide.
- Search results drift (2026-12-03): the same queries returned different pages on 12-01 and 12-03, and 3964 Aritzia and 3971 AEO lost their pictures. Track via the misses list; input to the Google search API decision.
- Revisit label model before go-live: Opus (pilot) vs Haiku with escalation, on pilot match_attempts data (2026-11-30: Opus 94% style code vs Haiku 80%, $0.027 vs $0.0013 per item).

## In progress (not yet tested on preview)
- 2026-11-19: Closet "By category" view (Claude Code trial), branch trial/closet-buckets: 7 commits, type check + build pass, nothing under api/ or supabase/. Replaces the old Folders view. Puffer Jacket -> Coats, Blazer -> Jackets, unplaced items -> Needs review at the top. NOT browser-tested yet. Branch problem: it was created from phase3b-request-access (74df24e), which is 2 commits BEHIND phase3a-onboarding (missing bfb5d13 Joined label and 38f7fa4 country dropdown). Must take in phase3a-onboarding before the preview test, then the preview checklist in docs/claude-code-trial/bucket-view-brief.md incl. two-account check. Then fill the trial log.
- 2026-11-19: fix/require-category (1fe31d4): Camera/Tag Scan ask for a category when it is missing; no more silent "Top". Same branch problem (from phase3b-request-access). Not browser-tested.
- Taxonomy v2 decisions (Sharon 11-22): categories unchanged; new sub-categories Sweater, Cardigan, Knit Vest (Top) and Joggers (Bottom), also in the Manual Add list; folders Knitwear & Cardigans (sweater coat goes here) and Sweatshirts & Joggers (any hoodie, incl. zip hoodie labeled Outerwear). Brief: docs/claude-code-trial/taxonomy-v2-brief.md. Classifier prompts changed, so the preview test includes a regression check on old item types.
- 2026-11-22: taxonomy v2 + folder fixes on trial/closet-buckets passed Sharon's preview test (new folders, regression check, Manual Add, empty closet), except two findings:
  - Multi-item photo (trench coat with accessories on it) got "which piece do you want to add first?" with no way to answer. Decision: classify the main garment and ignore small items on it; only when 2+ pieces are equally prominent, ask to photograph one at a time. Prompt fix in api/classify-item.ts, brief docs/claude-code-trial/multi-item-fix-brief.md. A real "pick which item" choice belongs to batch upload.
  - Duplicates: scanning the same item twice saves it twice. Decision: don't block (people own identical items); detect and ask "You already have this, add another?". Needs the tag reference/barcode stored per item (database column), so it is designed inside the batch upload proposal.
- 2026-11-23 DONE on trial/closet-buckets (not yet in PR #4): re-classify an item. "Change type" in the item panel, same picker as Manual Add, item moves to its new folder, AI original answer kept for override-rate tracking, PostHog item_reclassified (categories only). Server: PATCH in api/items.ts with the user's own token; existing owner-only update policy, no migration. Sharon's tests passed: two-account (B cannot change A's item), signed-out refused, move + reload, change and back, emoji update, cancel, iPhone picker, PostHog event without names. api/ lock restored afterwards (.claude/settings.json).
- 2026-11-23 DONE on trial/closet-buckets, Sharon's preview tests passed: fix/require-category merged in (b516f26); Tag Scan refuses non-tag photos (AI decides first, server returns no classification for "not_a_tag", app box "This doesn't look like a clothing tag" with Use Camera); never invent tag data; confirm screen of Camera and Tag Scan always offers Change category/type; Tag Scan marks categories not printed on the label with "Low confidence: please confirm the category"; changing the type before saving renames the item to brand + colour + type (2cca233); PostHog category_changed_before_save (no names).
- FINDING 2026-11-23: the app has NEVER looked tags up online (checked every version of api/tag-scan.ts since 2026-06-07). It reads the label, decodes Inditex colour and size codes from built-in tables, and otherwise guesses the garment type; "online search" only produced a Google Shopping link for the user. Do not present the pilot "99% decoding" figure as online tag decoding until it's clear what it measured.
- Sharon's rules for the reference lookup (next big brief, core of the concept): search brand site, Google, eBay, Amazon, Pinterest; accept only an exact reference match; if nothing is found the AI may guess and the picker is always shown; build assuming legal approval, web images behind a production-off flag, no go-live without the lawyer's confirmation; reference/barcode stored per item (also for duplicate detection); cache found references so repeat items cost nothing. Before building: free hit-rate test in the chat with 20-30 real tags, then a few-dollar test on the preview to measure cost per scan.
- Open, small: renaming after "Change type" on an already-saved item (needs api/items.ts).
- NEXT (recommended before batch upload): consolidate Release 1. Move phase3a-onboarding forward to include trial/closet-buckets (and fix/require-category after the Part C clash check), then one full test of the combined app on preview + DEV: two-account isolation, storage isolation, 250-item load test, iPhone. Then batch upload design proposal (incl. duplicate detection via stored tag reference/barcode, and picking an item from multi-item photos).
- After the trial: delete the dead Folders code in ClosetGrid; check taxonomy.ts rules still used by the stylist OutfitBoard.

## Done (tested on preview + DEV, waiting for go-live)
- 2026-11-18: Requests tab extras: "Joined" / "Approved · not joined yet" label, country dropdown on the request form (most common first), code box closes after copy, on filter change or when the person joins. Server tests and Sharon's preview test passed. Test data removed. Included in PR #4.
- 2026-11-18: Phase 3b request access (waiting list): DEV database and server tests passed; Sharon's preview test passed (request form, all answers visible to admin, approve shows the code, joining with the code works, Requests and Logs tabs hidden for a normal user). Included in PR #4.
- 2026-11-18: Phase 3a onboarding (invite sign-up, AI consent, intro questions, Settings, forgot/change password, invite bar, admin-only Logs, analytics). Sharon's preview test passed.
- 2026-11-17: Phase 2b accounts (invites, cap, deletion lock, purge with photo deletion, keyed-hash consent archive). Preview test passed.

## Testing notes
- Before merging anything that touches supabase/ or api/: run scripts/rls-two-account-test.mjs and scripts/db-guards-test.mjs against DEV; both must pass in full. (Found 2026-11-30: 3 checks had been failing unnoticed since mid-November.)
- Preview addresses are protected by Vercel: a private window or a phone must sign in to Vercel once (Sharon's usual method) before the app loads. This is not the app's login.
- Normal browser windows share one app login; use a private window or a second browser (Edge) for the second test person.
- After a new build, reload open windows with Ctrl+F5, or they keep running the old version.

## Decided
- 2026-11-18: No invite-code backfill; earlier accounts are test accounts. Production has no users today.
- 2026-11-18: Only Sharon's admin account gets 3 personal invite codes by hand. The first, net-new users come in through founder codes or approved waiting-list requests.
- 2026-11-18: No "first N users without a code" (would require public sign-ups and gives up control over who joins). Request access (waiting list with admin approval) instead.
- 2026-11-18: Pull request #4 stays a draft until go-live day; new work branches from the newest tested branch until then.
