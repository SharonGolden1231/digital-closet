// Vestry / Digital Closet: database guard test (Phase 1)
// Run from the repo root:  node scripts/db-guards-test.mjs
//
// Proves the rules that live INSIDE the database hold even for server code:
// consent trigger, image/emoji/path rules, no auto-accepted matches,
// the 14-day account-deletion grace period (lock + purge lists),
// and that deleting a user removes all of their rows.
//
// SAFETY: refuses to run unless the URL in .env.local is the DEV project.
// Creates two temporary users and test rows in dev, then removes them.
// Never prints key values.

import { readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const DEV_REF = 'bkjcipqkmohpjezkybvh';

function die(msg) {
  console.error('\nSTOPPED: ' + msg + '\n');
  process.exit(2);
}

if (!existsSync('.env.local')) die('.env.local not found. Run this from the repo root (C:\\dev\\digital-closet).');
const env = {};
for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (!m) continue;
  let v = m[2];
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[m[1]] = v;
}
function pickOne(label, re) {
  const names = Object.keys(env).filter((k) => re.test(k) && env[k]);
  const values = [...new Set(names.map((k) => env[k]))];
  if (values.length === 0) die(`No variable for the Supabase ${label} found in .env.local.`);
  if (values.length > 1) die(`More than one different value for the Supabase ${label}: ${names.join(', ')}.`);
  console.log(`Using ${label} from variable: ${names[0]}`);
  return values[0];
}
const url = pickOne('URL', /SUPABASE.*URL/i);
const service = pickOne('service-role/secret key', /(SERVICE_ROLE|SECRET_KEY)/i);
const anon = pickOne('anon/public key', /(ANON|PUBLISHABLE)/i);
if (!url.includes(DEV_REF)) die('The Supabase URL in .env.local is NOT the dev project. Refusing to run.');
console.log('Dev-project guard passed.\n');

const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (detail ? '   -> ' + detail : '')); }
}
const rejects = async (name, q, re) => {
  const r = await q;
  check(name, !!r.error && (!re || re.test(r.error.message)),
        r.error ? `rejected for the wrong reason: ${r.error.message}` : 'was accepted but should have been rejected');
};
const accepts = async (name, q) => {
  const r = await q;
  check(name, !r.error, r.error?.message);
  return r.data;
};

const stamp = Date.now();
const users = [];
const catalogIds = [];
let aId = null;

const password = randomUUID() + 'Aa1!';
const emails = {};
const mkClient = (key) => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

async function newUser(tag) {
  const email = `guard-test-${tag}-${stamp}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error('createUser failed: ' + error.message);
  users.push(data.user.id);
  emails[data.user.id] = email;
  return data.user.id;
}

async function login(id) {
  const c = mkClient(anon);
  const s = await c.auth.signInWithPassword({ email: emails[id], password });
  if (s.error) throw new Error('sign-in failed: ' + s.error.message);
  return c;
}

try {
  const A = await newUser('a');
  const B = await newUser('b');
  aId = A;

  console.log('--- 1. Selfie consent guard ---');
  const c1 = await admin.from('consent_records').insert({ user_id: A, consent_type: 'selfie_analysis', policy_version: 'test', granted: false }).select().single();
  await rejects('color profile refused when consent was never granted',
    admin.from('color_profiles').insert({ user_id: A, skin_tone: 'x', consent_record_id: c1.data.id }), /consent/i);
  const c2 = await admin.from('consent_records').insert({ user_id: A, consent_type: 'selfie_analysis', policy_version: 'test', granted: true }).select().single();
  await accepts('color profile accepted once consent is granted',
    admin.from('color_profiles').insert({ user_id: A, skin_tone: 'x', consent_record_id: c2.data.id }));
  await admin.from('consent_records').insert({ user_id: A, consent_type: 'selfie_analysis', policy_version: 'test', granted: false });
  await rejects('color profile cannot be changed after consent is withdrawn',
    admin.from('color_profiles').update({ skin_tone: 'y' }).eq('user_id', A), /consent/i);
  await rejects("another user's consent cannot back a color profile",
    admin.from('color_profiles').insert({ user_id: B, skin_tone: 'x', consent_record_id: c2.data.id }));
  await rejects('unknown consent type refused',
    admin.from('consent_records').insert({ user_id: A, consent_type: 'marketing', policy_version: 'test', granted: true }));

  console.log('\n--- 2. Item rules (web image, emoji, archetype) ---');
  const cat = await admin.from('product_catalog').insert({ brand: 'GUARD-TEST', style_code: String(stamp) }).select().single();
  catalogIds.push(cat.data.id);
  const base = { user_id: A, ingestion_channel: 'manual' };
  await rejects('web image refused without a catalog match',
    admin.from('closet_items').insert({ ...base, display_image_source: 'web_catalog' }));
  await rejects('web image refused when the match is not user-confirmed',
    admin.from('closet_items').insert({ ...base, display_image_source: 'web_catalog', catalog_id: cat.data.id, match_status: 'no_match' }));
  const goodItem = await accepts('web image accepted with a user-confirmed match',
    admin.from('closet_items').insert({ ...base, display_image_source: 'web_catalog', catalog_id: cat.data.id, match_status: 'confirmed' }).select().single());
  await rejects('emoji refused when marked complete',
    admin.from('closet_items').insert({ ...base, display_image_source: 'emoji', emoji: 'x', category: 'tops', color_hex: '#112233', is_complete: true }));
  await rejects('emoji refused without a color swatch',
    admin.from('closet_items').insert({ ...base, display_image_source: 'emoji', emoji: 'x', category: 'tops' }));
  await rejects('emoji refused without a category',
    admin.from('closet_items').insert({ ...base, display_image_source: 'emoji', emoji: 'x', color_hex: '#112233' }));
  await accepts('emoji accepted with category, color and incomplete flag',
    admin.from('closet_items').insert({ ...base, display_image_source: 'emoji', emoji: 'x', category: 'tops', color_hex: '#112233', is_complete: false }));
  await rejects('archetype image refused without an archetype',
    admin.from('closet_items').insert({ ...base, display_image_source: 'archetype' }));
  await rejects('invalid color value refused',
    admin.from('closet_items').insert({ ...base, display_image_source: 'user_original', color_hex: 'red' }));

  console.log('\n--- 2b. Brand / category sources (20261201120000_value_sources) ---');
  for (const col of ['brand_source', 'category_source']) {
    for (const v of ['label', 'product_page', 'user', 'guess']) {
      await accepts(`${col} = '${v}' accepted`,
        admin.from('closet_items').insert({ ...base, display_image_source: 'user_original', [col]: v }));
    }
    await rejects(`${col} outside the four sources refused`,
      admin.from('closet_items').insert({ ...base, display_image_source: 'user_original', [col]: 'web' }), /check constraint/i);
    await rejects(`${col} refuses a wrong case ('Label')`,
      admin.from('closet_items').insert({ ...base, display_image_source: 'user_original', [col]: 'Label' }), /check constraint/i);
  }

  console.log('\n--- 2c. Photo link (20261215120000_photo_link) ---');
  const tagItem = await accepts('tag item for suggestions',
    admin.from('closet_items').insert({ ...base, ingestion_channel: 'tag', display_image_source: 'emoji', emoji: 'x', category: 'Top', color_hex: '#112233', is_complete: false, style_code: '4239/311' }).select().single());
  const tagId = tagItem?.id;
  const pic = { item_id: tagId, user_id: A, kind: 'picture', image_url: 'https://img.example.com/a.jpg', source_url: 'https://www.example.com/p/1', site: 'example.com' };
  const sugOk = await accepts('picture suggestion accepted (same_model, https)',
    admin.from('lookup_suggestions').insert({ ...pic, match_level: 'same_model' }).select().single());
  await accepts('picture suggestion accepted (other_colour)', admin.from('lookup_suggestions').insert({ ...pic, match_level: 'other_colour' }));
  await accepts('picture suggestion accepted (exact)', admin.from('lookup_suggestions').insert({ ...pic, match_level: 'exact' }));
  await rejects("a 'similar' picture cannot be stored as a suggestion",
    admin.from('lookup_suggestions').insert({ ...pic, match_level: 'similar' }), /check constraint/i);
  await rejects('a picture suggestion needs a match level',
    admin.from('lookup_suggestions').insert({ ...pic }), /check constraint/i);
  await rejects('a picture suggestion needs its source link',
    admin.from('lookup_suggestions').insert({ ...pic, source_url: null, match_level: 'exact' }), /check constraint/i);
  await rejects('picture links must be https',
    admin.from('lookup_suggestions').insert({ ...pic, image_url: 'http://img.example.com/a.jpg', match_level: 'exact' }), /check constraint/i);
  await rejects('unknown suggestion kind refused',
    admin.from('lookup_suggestions').insert({ item_id: tagId, user_id: A, kind: 'type', value: 'Dress' }), /check constraint/i);
  await rejects('unknown suggestion status refused',
    admin.from('lookup_suggestions').insert({ ...pic, match_level: 'exact', status: 'auto_accepted' }), /check constraint/i);
  await rejects('a brand suggestion needs a value and no picture',
    admin.from('lookup_suggestions').insert({ item_id: tagId, user_id: A, kind: 'brand', image_url: 'https://img.example.com/a.jpg' }), /check constraint/i);
  await accepts('brand suggestion accepted', admin.from('lookup_suggestions').insert({ item_id: tagId, user_id: A, kind: 'brand', value: 'Pull&Bear' }));
  await rejects("a suggestion cannot belong to someone other than the item's owner",
    admin.from('lookup_suggestions').insert({ ...pic, user_id: B, match_level: 'exact' }));
  await rejects('web picture refused while the suggestion is not linked / match not confirmed',
    admin.from('closet_items').update({ display_image_source: 'web_catalog' }).eq('id', tagId));
  await rejects('web picture refused with a linked suggestion but no confirmed match',
    admin.from('closet_items').update({ display_image_source: 'web_catalog', picture_suggestion_id: sugOk?.id }).eq('id', tagId));
  await accepts('web picture accepted with a linked suggestion and a confirmed match',
    admin.from('closet_items').update({ display_image_source: 'web_catalog', picture_suggestion_id: sugOk?.id, match_status: 'confirmed' }).eq('id', tagId));
  const bItem = await accepts("B's item (for the owner-pair check)",
    admin.from('closet_items').insert({ user_id: B, ingestion_channel: 'manual', display_image_source: 'user_original' }).select().single());
  await rejects("an item cannot link another user's suggestion (closet_items_picture_suggestion_fkey)",
    admin.from('closet_items').update({ picture_suggestion_id: sugOk?.id }).eq('id', bItem?.id), /closet_items_picture_suggestion_fkey/);
  await accepts("review_status 'deferred' accepted", admin.from('closet_items').update({ review_status: 'deferred' }).eq('id', bItem?.id));
  await rejects('unknown review_status refused', admin.from('closet_items').update({ review_status: 'later' }).eq('id', bItem?.id), /check constraint/i);
  await rejects('negative credits refused', admin.from('match_attempts').insert({ user_id: A, decode_ok: true, credits: -1 }), /check constraint/i);
  await accepts('credits logged on a lookup row', admin.from('match_attempts').insert({ user_id: A, decode_ok: true, credits: 6 }));
  const today = await admin.rpc('lookup_credits_today');
  check('lookup_credits_today counts today\'s credits (server key)', !today.error && Number(today.data) >= 6, today.error?.message ?? `credits=${today.data}`);
  await rejects("app_settings web_images refuses an unknown value",
    admin.from('app_settings').update({ value: 'maybe' }).eq('key', 'web_images'), /check constraint/i);
  await rejects("app_settings lookup_user_daily refuses a negative number",
    admin.from('app_settings').update({ value: -5 }).eq('key', 'lookup_user_daily'), /check constraint/i);
  await rejects("app_settings lookup_user_daily refuses text",
    admin.from('app_settings').update({ value: 'thirty' }).eq('key', 'lookup_user_daily'), /check constraint/i);
  const ws = await admin.from('app_settings').select('key, value').in('key', ['web_images', 'lookup_user_daily', 'lookup_global_daily_credits']);
  const wsMap = Object.fromEntries((ws.data ?? []).map((r) => [r.key, r.value]));
  check('lookup settings present (web_images, lookup_user_daily, lookup_global_daily_credits)',
    !ws.error && 'web_images' in wsMap && 'lookup_user_daily' in wsMap && 'lookup_global_daily_credits' in wsMap, ws.error?.message ?? JSON.stringify(wsMap));
  const aBrowser = await login(A);
  check('a signed-in browser cannot call lookup_credits_today', !!(await aBrowser.rpc('lookup_credits_today')).error);
  // A's tag item keeps its accepted web picture: section 7 proves deleting the
  // user still removes it and its suggestions.

  console.log('\n--- 3. Catalog images need provenance ---');
  await rejects('catalog image refused without source and retrieval time',
    admin.from('product_catalog').insert({ brand: 'GUARD-TEST', style_code: stamp + 'b', image_url: 'https://example.com/a.jpg' }));
  const c = await accepts('catalog image accepted with provenance',
    admin.from('product_catalog').insert({ brand: 'GUARD-TEST', style_code: stamp + 'c', image_url: 'https://example.com/a.jpg', source_url: 'https://example.com/p', retrieved_at: new Date().toISOString() }).select().single());
  if (c) catalogIds.push(c.id);

  console.log('\n--- 3b. Shared catalog: verified entries, no user photos (20261215130000_catalog_feedback) ---');
  const prov = { source_url: 'https://example.com/p', retrieved_at: new Date().toISOString() };
  await rejects('catalog refuses a picture from our own storage (no user photo in the shared table)',
    admin.from('product_catalog').insert({ brand: 'GUARD-TEST', style_code: stamp + 'd', image_url: 'https://bkjcipqkmohpjezkybvh.supabase.co/storage/v1/object/public/x/a.jpg', ...prov }));
  await rejects('catalog verified_by must be barcode or reference',
    admin.from('product_catalog').insert({ brand: 'GUARD-TEST', style_code: stamp + 'e', verified_by: 'similar' }));
  await rejects('catalog removed_count cannot be negative',
    admin.from('product_catalog').insert({ brand: 'GUARD-TEST', style_code: stamp + 'f', removed_count: -1 }));
  const v = await accepts('verified catalog row accepted (reference), removed_count starts at 0',
    admin.from('product_catalog').insert({ brand: 'GUARD-TEST', style_code: stamp + 'g', image_url: 'https://example.com/g.jpg', verified_by: 'reference', ...prov }).select().single());
  if (v) {
    catalogIds.push(v.id);
    check('new catalog row has removed_count 0', v.removed_count === 0, String(v.removed_count));
    check('catalog rows carry no user id column', !Object.keys(v).some((k) => /user/i.test(k)), Object.keys(v).join(','));
  }
  await rejects('a suggestion cannot point at a catalog row that does not exist',
    admin.from('lookup_suggestions').insert({ item_id: goodItem?.id, user_id: A, kind: 'picture', image_url: 'https://e.com/a.jpg', source_url: 'https://e.com/p', match_level: 'exact', catalog_id: randomUUID() }));

  console.log('\n--- 3c. A deferred run for user A never reads or writes user B\'s items or suggestions ---');
  // Same code for A and B (a catalog hit is possible for both). The real
  // runAutoLookup ("deferred", as the daily cron) runs for A in-process with
  // the service key; paid keys blanked, network blocked except DEV Supabase.
  const dCode = `DG${stamp}`;
  const dCat = await accepts('verified catalog row for the deferred test',
    admin.from('product_catalog').insert({ brand: 'DG Cat', style_code: dCode, color_code: '101', image_url: `https://img.rls-test.example/dg${stamp}.jpg`, source: 'example.com', verified_by: 'reference', ...prov }).select().single());
  if (dCat) catalogIds.push(dCat.id);
  const deferredItem = (user) => ({ user_id: user, name: 'deferred test', ingestion_channel: 'tag', display_image_source: 'emoji', emoji: '👚', category: 'Outerwear', color_hex: '#112233', is_complete: false, brand: 'DG Cat', style_code: dCode, color_code: '101', category_source: 'guess', review_status: 'deferred' });
  const aDef = (await admin.from('closet_items').insert(deferredItem(A)).select().single()).data;
  const bDef = (await admin.from('closet_items').insert(deferredItem(B)).select().single()).data;
  if (!aDef || !bDef) throw new Error('deferred test items not created');
  await admin.from('lookup_suggestions').insert({ item_id: bDef.id, user_id: B, kind: 'brand', value: 'B pending' });
  const snapB = async () => JSON.stringify({
    item: (await admin.from('closet_items').select('*').eq('id', bDef.id).single()).data,
    sugg: (await admin.from('lookup_suggestions').select('*').eq('user_id', B).order('id')).data,
    attempts: (await admin.from('match_attempts').select('id').eq('user_id', B)).data,
  });
  const runDeferred = (user, item) => {
    const out = execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', 'tsx', 'scripts/lookup-eval/deferred-run.ts'], {
      env: { ...process.env, SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: service, FIRECRAWL_API_KEY: '', ANTHROPIC_API_KEY: '', DEFERRED_TEST_USER: user, DEFERRED_TEST_ITEM: item },
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    return JSON.parse(out.trim().split(/\r?\n/).filter((l) => l.startsWith('{"status"')).pop());
  };
  const bBefore = await snapB();
  const runA = runDeferred(A, aDef.id);
  check("A's deferred run finished with no outside call", runA.status === 'ok' && runA.outcome === 'done' && runA.blocked === 0, JSON.stringify(runA));
  const aSug = (await admin.from('lookup_suggestions').select('user_id, item_id, catalog_id').eq('item_id', aDef.id).eq('kind', 'picture')).data ?? [];
  check("A's deferred run wrote A's own suggestion (from the shared catalog)", aSug.length === 1 && aSug[0].user_id === A && aSug[0].catalog_id === dCat?.id, JSON.stringify(aSug));
  const aState = (await admin.from('closet_items').select('review_status').eq('id', aDef.id).single()).data;
  check("A's item is no longer deferred", aState?.review_status !== 'deferred', JSON.stringify(aState));
  check("A's deferred run left B's item, suggestions and lookup log unchanged (same code)", (await snapB()) === bBefore);
  const runCross = runDeferred(A, bDef.id); // A's id with B's item: refused
  check("A deferred run aimed at B's item does nothing", runCross.status === 'ok' && runCross.outcome !== 'done' && (await snapB()) === bBefore, JSON.stringify(runCross));
  const aWrites = (await admin.from('match_attempts').select('item_id').eq('user_id', A).eq('item_id', bDef.id)).data ?? [];
  const aOnB = (await admin.from('lookup_suggestions').select('id').eq('item_id', bDef.id).eq('user_id', A)).data ?? [];
  check("no lookup log or suggestion of A points at B's item", aWrites.length === 0 && aOnB.length === 0, `${aWrites.length} log rows, ${aOnB.length} suggestions`);

  console.log('\n--- 4. Image records ---');
  const itemId = goodItem?.id;
  await rejects('image path must start with USER_ID/ITEM_ID/',
    admin.from('item_images').insert({ item_id: itemId, user_id: A, storage_path: `${A}/wrong/a.jpg`, image_type: 'photo' }));
  await rejects("an image cannot be attached to someone else's item",
    admin.from('item_images').insert({ item_id: itemId, user_id: B, storage_path: `${B}/${itemId}/a.jpg`, image_type: 'photo' }));
  await accepts('valid image record accepted',
    admin.from('item_images').insert({ item_id: itemId, user_id: A, storage_path: `${A}/${itemId}/a.jpg`, image_type: 'photo' }));

  console.log('\n--- 5. Matches are never auto-accepted; events need a type ---');
  await rejects('"auto_accepted" is not a valid match decision',
    admin.from('match_attempts').insert({ user_id: A, decode_ok: true, user_decision: 'auto_accepted' }));
  await accepts('user "accepted" decision is valid',
    admin.from('match_attempts').insert({ user_id: A, decode_ok: true, user_decision: 'accepted' }));
  await rejects('event with empty type refused',
    admin.from('events').insert({ user_id: A, event_type: '' }));
  await accepts('valid event accepted',
    admin.from('events').insert({ user_id: A, event_type: 'guard_test', payload: { before: 1, after: 2 } }));

  console.log('\n--- 6. Account deletion grace period (14 days) ---');
  const aItem = goodItem?.id;
  const flag = (ts) => admin.from('profiles').update({ deletion_requested_at: ts }).eq('id', A);
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
  await accepts('deletion request can be recorded (server side)', flag(new Date().toISOString()));
  await rejects('locked account: no new closet items',
    admin.from('closet_items').insert({ ...base, display_image_source: 'user_original' }), /account_pending_deletion/);
  await rejects('locked account: no new image records',
    admin.from('item_images').insert({ item_id: aItem, user_id: A, storage_path: `${A}/${aItem}/b.jpg`, image_type: 'photo' }), /account_pending_deletion/);
  await rejects('locked account: no new match attempts',
    admin.from('match_attempts').insert({ user_id: A, decode_ok: true }), /account_pending_deletion/);
  await rejects('locked account: color profile cannot change',
    admin.from('color_profiles').update({ skin_tone: 'z' }).eq('user_id', A), /account_pending_deletion/);
  await accepts('locked account: consent withdrawal is still recorded',
    admin.from('consent_records').insert({ user_id: A, consent_type: 'storage', policy_version: 'test', granted: false }));
  await accepts('locked account: deletion events are still recorded',
    admin.from('events').insert({ user_id: A, event_type: 'account_deletion_requested' }));
  await accepts('color profile can be deleted immediately while locked',
    admin.from('color_profiles').delete().eq('user_id', A));

  const dueZero = await admin.rpc('accounts_due_for_purge', { grace: '0 seconds' });
  check('purge list includes the account when the grace period is 0',
    !dueZero.error && dueZero.data.some((r) => r.user_id === A), dueZero.error?.message);
  const dueFresh = await admin.rpc('accounts_due_for_purge');
  check('purge list does NOT include a request made just now (14-day default)',
    !dueFresh.error && !dueFresh.data.some((r) => r.user_id === A), dueFresh.error?.message);
  await flag(daysAgo(15));
  const dueOld = await admin.rpc('accounts_due_for_purge');
  check('purge list includes a request older than 14 days',
    !dueOld.error && dueOld.data.some((r) => r.user_id === A), dueOld.error?.message);
  await flag(daysAgo(13));
  const dueNot = await admin.rpc('accounts_due_for_purge');
  check('purge list does NOT include a request 13 days old',
    !dueNot.error && !dueNot.data.some((r) => r.user_id === A), dueNot.error?.message);

  await rejects('no new suggestions while the account is scheduled for deletion',
    admin.from('lookup_suggestions').insert({ item_id: tagId, user_id: A, kind: 'brand', value: 'Locked' }), /account_pending_deletion/);
  await accepts('restore clears the deletion flag', flag(null));
  await accepts('after restore, new items are accepted again',
    admin.from('closet_items').insert({ ...base, display_image_source: 'user_original' }));

  // Items: 7-day trash period since 20261115120000_items_purge_7_days.sql.
  await admin.from('closet_items').update({ deleted_at: daysAgo(8) }).eq('id', aItem);
  const itemsOld = await admin.rpc('items_due_for_purge');
  check('trash purge list includes an item deleted over 7 days ago',
    !itemsOld.error && itemsOld.data.some((r) => r.item_id === aItem), itemsOld.error?.message);
  await admin.from('closet_items').update({ deleted_at: daysAgo(6) }).eq('id', aItem);
  const itemsNew = await admin.rpc('items_due_for_purge');
  check('trash purge list does NOT include an item deleted 6 days ago',
    !itemsNew.error && !itemsNew.data.some((r) => r.item_id === aItem), itemsNew.error?.message);
  await admin.from('closet_items').update({ deleted_at: null }).eq('id', aItem);

  const aClient = await login(A);
  await aClient.from('profiles').update({ deletion_requested_at: new Date().toISOString() }).eq('id', A);
  const flagNow = await admin.from('profiles').select('deletion_requested_at').eq('id', A).single();
  check('a browser cannot set the deletion flag itself', flagNow.data?.deletion_requested_at === null);
  const rpcUser = await aClient.rpc('accounts_due_for_purge');
  check('a signed-in browser cannot call the purge list', !!rpcUser.error);
  const rpcAnon = await mkClient(anon).rpc('accounts_due_for_purge');
  check('a logged-out visitor cannot call the purge list', !!rpcAnon.error);
  const rpcItems = await aClient.rpc('items_due_for_purge');
  check('a signed-in browser cannot call the trash purge list', !!rpcItems.error);
} catch (e) {
  fail++;
  console.log('\nFAIL  Test could not complete: ' + e.message);
} finally {
  console.log('\n--- 7. Deleting a user removes all of their data, then cleanup ---');
  for (const id of users) {
    const r = await admin.auth.admin.deleteUser(id);
    console.log(r.error ? `Could not delete test user ${id}: ${r.error.message}` : `Deleted test user ${id}`);
  }
  if (aId) {
    for (const t of ['closet_items', 'item_images', 'match_attempts', 'events', 'consent_records', 'color_profiles', 'lookup_suggestions', 'profiles']) {
      const col = t === 'profiles' ? 'id' : 'user_id';
      const r = await admin.from(t).select('*', { count: 'exact', head: true }).eq(col, aId);
      check(`no ${t} rows left for the deleted user`, !r.error && r.count === 0, r.error?.message ?? `rows=${r.count}`);
    }
  }
  try { if (catalogIds.length) await admin.from('product_catalog').delete().in('id', catalogIds); } catch {}
  console.log(`\nRESULT: ${pass} passed, ${fail} failed.`);
  console.log(fail === 0 ? 'ALL PASSED. The database rules hold on dev.' : 'FAILURES FOUND. Send the output to Claude.');
  process.exit(fail === 0 ? 0 : 1);
}
