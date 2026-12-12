// Vestry / Digital Closet: two-account isolation test (Phase 1)
// Run from the repo root:  node scripts/rls-two-account-test.mjs
//
// SAFETY: refuses to run unless every Supabase URL / key in .env.local
// belongs to the DEV project. Creates two temporary test users in dev and
// deletes them (and all test data) at the end. Never prints key values.

import { readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const DEV_REF = 'bkjcipqkmohpjezkybvh';
const BUCKET = 'closet-private';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function die(msg) {
  console.error('\nSTOPPED: ' + msg + '\n');
  process.exit(2);
}

// ---------- load .env.local (no extra packages needed) ----------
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
  if (values.length > 1) die(`More than one different value for the Supabase ${label}: ${names.join(', ')}. Tell Claude these variable names.`);
  console.log(`Using ${label} from variable: ${names[0]}`);
  return { value: values[0], names };
}

const url = pickOne('URL', /SUPABASE.*URL/i);
const anon = pickOne('anon/public key', /(ANON|PUBLISHABLE)/i);
const service = pickOne('service-role/secret key', /(SERVICE_ROLE|SECRET_KEY)/i);

// ---------- dev-only guard ----------
if (!url.value.includes(DEV_REF)) die('The Supabase URL in .env.local is NOT the dev project. Refusing to run.');
for (const key of [anon.value, service.value]) {
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const ref = JSON.parse(Buffer.from(parts[1], 'base64url').toString()).ref;
      if (ref && ref !== DEV_REF) die('A key in .env.local belongs to a different project than dev. Refusing to run.');
    } catch { /* not a decodable JWT: fine for newer key formats */ }
  }
}
console.log('Dev-project guard passed.\n');

// ---------- helpers ----------
const mk = (key) => createClient(url.value, key, { auth: { persistSession: false, autoRefreshToken: false } });
let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (detail ? '   -> ' + detail : '')); }
}
const emptyOrError = (r) => !!r.error || (Array.isArray(r.data) && r.data.length === 0);

const admin = mk(service.value);
const stamp = Date.now();
const password = randomUUID() + 'Aa1!';
const createdUsers = [];
const seededCatalog = [];
const seededArchetypes = [];
const storagePaths = [];
const createdItems = [];
const createdBatches = [];

async function newUser(tag) {
  const email = `rls-test-${tag}-${stamp}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error('createUser failed: ' + error.message);
  createdUsers.push(data.user.id);
  const client = mk(anon.value);
  const s = await client.auth.signInWithPassword({ email, password });
  if (s.error) throw new Error('sign-in failed: ' + s.error.message);
  return { id: data.user.id, client, token: s.data.session.access_token };
}

// Calls api/lookup-item.ts in-process (scripts/lookup-eval/call-lookup.ts via
// tsx) as the given user. Paid-service keys are blanked: no paid call possible.
function callLookup(token, itemId) {
  const out = execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', 'tsx', 'scripts/lookup-eval/call-lookup.ts'], {
    env: {
      ...process.env,
      SUPABASE_URL: url.value,
      SUPABASE_SERVICE_ROLE_KEY: service.value,
      SUPABASE_PUBLISHABLE_KEY: anon.value,
      VITE_SUPABASE_PUBLISHABLE_KEY: anon.value,
      REQUIRE_AI_CONSENT: '0',
      FIRECRAWL_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      LOOKUP_TEST_TOKEN: token,
      LOOKUP_TEST_ITEM: itemId,
    },
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  const line = out.trim().split(/\r?\n/).pop();
  return JSON.parse(line).status;
}

// Calls the PATCH of api/items.ts in-process (scripts/call-items-patch.ts via
// tsx) as the given user, with the given JSON body. Returns the HTTP status.
function callItemsPatch(token, body, method = 'PATCH') {
  const out = execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', 'tsx', 'scripts/call-items-patch.ts'], {
    env: {
      ...process.env,
      SUPABASE_URL: url.value,
      SUPABASE_SERVICE_ROLE_KEY: service.value,
      SUPABASE_PUBLISHABLE_KEY: anon.value,
      VITE_SUPABASE_PUBLISHABLE_KEY: anon.value,
      REQUIRE_AI_CONSENT: '0',
      FIRECRAWL_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      ITEMS_TEST_TOKEN: token,
      ITEMS_TEST_BODY: JSON.stringify(body),
      ITEMS_TEST_METHOD: method,
    },
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  const line = out.trim().split(/\r?\n/).pop();
  return JSON.parse(line).status;
}

async function seed(table, row) {
  const r = await admin.from(table).insert(row).select().single();
  if (r.error) throw new Error(`seed ${table} failed: ${r.error.message}`);
  return r.data;
}

try {
  const A = await newUser('a');
  const B = await newUser('b');
  const anonClient = mk(anon.value);

  // ---------- seed user A's data (server side) ----------
  const catalog = await seed('product_catalog', { brand: 'RLS-TEST', style_code: String(stamp), name: 'rls test' });
  seededCatalog.push(catalog.id);
  const archetype = await seed('archetypes', { category: 'test', subcategory: 'test', variant: 'rls-' + stamp, base_image_path: 'test/test.png' });
  seededArchetypes.push(archetype.id);
  const consent = await seed('consent_records', { user_id: A.id, consent_type: 'selfie_analysis', policy_version: 'test', granted: true });
  const item = await seed('closet_items', { user_id: A.id, name: 'A item', ingestion_channel: 'manual', display_image_source: 'user_original' });
  const path = `${A.id}/${item.id}/test.png`;
  await seed('item_images', { item_id: item.id, user_id: A.id, storage_path: path, image_type: 'photo' });
  await seed('match_attempts', { user_id: A.id, brand: 'RLS-TEST', decode_ok: true });
  await seed('events', { user_id: A.id, event_type: 'rls_test' });
  await seed('color_profiles', { user_id: A.id, skin_tone: 'test', consent_record_id: consent.id });
  const up = await A.client.storage.from(BUCKET).upload(path, PNG, { contentType: 'image/png' });
  if (up.error) throw new Error('A upload to own folder failed: ' + up.error.message);
  storagePaths.push(path);

  const ownTables = ['closet_items', 'item_images', 'match_attempts', 'events', 'consent_records', 'color_profiles'];

  console.log('--- 1. Sanity: A can see own data (proves the test itself works) ---');
  for (const t of ownTables) {
    const r = await A.client.from(t).select('*');
    check(`A reads own ${t}`, !r.error && r.data.length === 1, r.error?.message ?? `rows=${r.data?.length}`);
  }
  const ap = await A.client.from('profiles').select('*');
  check('A reads own profile (created automatically at sign-up)', !ap.error && ap.data.length === 1 && ap.data[0].id === A.id);
  const ar = await A.client.from('archetypes').select('*').eq('id', archetype.id);
  check('Signed-in user can read shared archetypes', !ar.error && ar.data.length === 1);
  const ad = await A.client.storage.from(BUCKET).download(path);
  check('A downloads own file', !ad.error, ad.error?.message);

  console.log('\n--- 2. B cannot read A ---');
  for (const t of ownTables) {
    const r = await B.client.from(t).select('*');
    check(`B sees none of A's ${t}`, !r.error && r.data.length === 0, r.error?.message ?? `rows=${r.data?.length}`);
  }
  const bp = await B.client.from('profiles').select('*');
  check("B sees only own profile, not A's", !bp.error && bp.data.length === 1 && bp.data[0].id === B.id);
  check('B cannot read product_catalog', emptyOrError(await B.client.from('product_catalog').select('*')));

  console.log('\n--- 3. Not logged in (anon) sees nothing ---');
  for (const t of [...ownTables, 'profiles', 'product_catalog', 'archetypes']) {
    check(`anon sees nothing in ${t}`, emptyOrError(await anonClient.from(t).select('*')));
  }

  console.log('\n--- 4. Writes: B cannot touch A, and browsers cannot write server-only tables ---');
  const insB = await B.client.from('closet_items').insert({ user_id: B.id, name: 'B item', ingestion_channel: 'manual', display_image_source: 'user_original' }).select();
  if (insB.data?.length) createdItems.push(...insB.data.map((r) => r.id));
  check('B can insert own closet item from the browser (owner write, 20261110120000)', !insB.error, insB.error?.message);
  const insAsA = await B.client.from('closet_items').insert({ user_id: A.id, name: 'forged', ingestion_channel: 'manual', display_image_source: 'user_original' });
  check("B cannot insert an item into A's closet", !!insAsA.error);

  await B.client.from('closet_items').update({ name: 'HACKED' }).eq('id', item.id);
  let cur = await admin.from('closet_items').select('name').eq('id', item.id).single();
  check("B cannot rename A's item", cur.data?.name === 'A item', `name=${cur.data?.name}`);

  await B.client.from('closet_items').delete().eq('id', item.id);
  cur = await admin.from('closet_items').select('id').eq('id', item.id);
  check("B cannot delete A's item", cur.data?.length === 1);

  await A.client.from('closet_items').update({ name: 'SELF-EDIT' }).eq('id', item.id);
  cur = await admin.from('closet_items').select('name').eq('id', item.id).single();
  check('A can edit own item from the browser (owner write, 20261110120000)', cur.data?.name === 'SELF-EDIT', `name=${cur.data?.name}`);

  await A.client.from('closet_items').delete().eq('id', item.id);
  cur = await admin.from('closet_items').select('id').eq('id', item.id);
  check('A cannot delete own item from the browser (server-only by design)', cur.data?.length === 1);

  const bWrites = [
    ['events', { user_id: B.id, event_type: 'forged' }],
    ['consent_records', { user_id: B.id, consent_type: 'storage', policy_version: 'x', granted: true }],
    ['match_attempts', { user_id: B.id, decode_ok: true }],
    ['archetypes', { category: 'x', subcategory: 'x', variant: 'x', base_image_path: 'x' }],
    ['product_catalog', { brand: 'forged' }],
  ];
  for (const [t, row] of bWrites) {
    const r = await B.client.from(t).insert(row);
    check(`browser cannot insert into ${t}`, !!r.error);
  }

  const pilot = await B.client.from('profiles').update({ web_image_pilot: true }).eq('id', B.id);
  const pilotNow = await admin.from('profiles').select('web_image_pilot').eq('id', B.id).single();
  check('user cannot switch on own web_image_pilot flag', !!pilot.error || pilotNow.data?.web_image_pilot === false);
  const dn = await B.client.from('profiles').update({ display_name: 'Bee' }).eq('id', B.id);
  const dnNow = await admin.from('profiles').select('display_name').eq('id', B.id).single();
  check('user can edit own display_name', !dn.error && dnNow.data?.display_name === 'Bee', dn.error?.message);
  await B.client.from('profiles').update({ display_name: 'HACKED' }).eq('id', A.id);
  const aName = await admin.from('profiles').select('display_name').eq('id', A.id).single();
  check("B cannot change A's display_name", aName.data?.display_name !== 'HACKED');

  console.log('\n--- 5. Storage isolation ---');
  const bd = await B.client.storage.from(BUCKET).download(path);
  check("B cannot download A's file", !!bd.error);
  const bl = await B.client.storage.from(BUCKET).list(`${A.id}/${item.id}`);
  check("B cannot list A's folder", !!bl.error || bl.data.length === 0);
  const bu = await B.client.storage.from(BUCKET).upload(`${A.id}/${item.id}/evil.png`, PNG, { contentType: 'image/png' });
  check("B cannot upload into A's folder", !!bu.error);
  await B.client.storage.from(BUCKET).remove([path]);
  const still = await admin.storage.from(BUCKET).download(path);
  check("B cannot delete A's file", !still.error);
  const an = await anonClient.storage.from(BUCKET).download(path);
  check('anon cannot download A\'s file', !!an.error);
  const pub = admin.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  const resp = await fetch(pub);
  check('bucket is private (public URL does not serve the file)', resp.status !== 200, `status=${resp.status}`);
  const ownPath = `${B.id}/${randomUUID()}/ok.png`;
  const bOk = await B.client.storage.from(BUCKET).upload(ownPath, PNG, { contentType: 'image/png' });
  if (!bOk.error) storagePaths.push(ownPath);
  check('B can upload into own folder (positive control)', !bOk.error, bOk.error?.message);
  const bBad = await B.client.storage.from(BUCKET).upload(`${B.id}/${randomUUID()}/x.txt`, Buffer.from('hello'), { contentType: 'text/plain' });
  check('non-image file types are rejected', !!bBad.error);
  const bClient = await B.client.storage.from(BUCKET).remove([ownPath]);
  const ownStill = await admin.storage.from(BUCKET).download(ownPath);
  check('browser cannot delete even own files (deletion is server-side)', !ownStill.error);

  console.log('\n--- 6. Batch upload: batches, server-only item fields, catalog ---');
  const aBatch = await seed('batches', { user_id: A.id, mode: 'tags' });
  createdBatches.push(aBatch.id);

  const bReadsA = await B.client.from('batches').select('*').eq('id', aBatch.id);
  check("B cannot read A's batches", !bReadsA.error && bReadsA.data.length === 0, bReadsA.error?.message ?? `rows=${bReadsA.data?.length}`);
  await B.client.from('batches').update({ item_count: 5, completed_at: new Date().toISOString() }).eq('id', aBatch.id);
  const aBatchNow = await admin.from('batches').select('item_count, completed_at').eq('id', aBatch.id).single();
  check("B cannot update A's batch", aBatchNow.data?.item_count === 0 && aBatchNow.data?.completed_at === null,
    `item_count=${aBatchNow.data?.item_count} completed_at=${aBatchNow.data?.completed_at}`);
  const bInsAsA = await B.client.from('batches').insert({ user_id: A.id, mode: 'tags' }).select();
  if (bInsAsA.data?.length) createdBatches.push(...bInsAsA.data.map((r) => r.id));
  check("B cannot insert a batch for A", !!bInsAsA.error);

  const bBatch = await B.client.from('batches').insert({ user_id: B.id, mode: 'tags' }).select().single();
  if (bBatch.data) createdBatches.push(bBatch.data.id);
  check('B can create own batch (positive control)', !bBatch.error, bBatch.error?.message);

  const emojiItem = { user_id: B.id, name: 'B batch item', ingestion_channel: 'manual', display_image_source: 'emoji', emoji: 'x', category: 'tops', color_hex: '#112233', is_complete: false };
  const linkOk = await B.client.from('closet_items').insert({ ...emojiItem, batch_id: bBatch.data?.id }).select().single();
  if (linkOk.data) createdItems.push(linkOk.data.id);
  check("(a) B inserts a valid item linked to B's own batch", !linkOk.error, linkOk.error?.message);
  const linkBad = await B.client.from('closet_items').insert({ ...emojiItem, batch_id: aBatch.id }).select();
  if (linkBad.data?.length) createdItems.push(...linkBad.data.map((r) => r.id));
  check("(b) B cannot link an item to A's batch (closet_items_batch_id_user_id_fkey)",
    !!linkBad.error && /closet_items_batch_id_user_id_fkey/.test(linkBad.error.message),
    linkBad.error ? `rejected for the wrong reason: ${linkBad.error.message}` : 'was accepted but should have been rejected');

  const bItemId = linkOk.data?.id;
  for (const [col, val] of [['review_status', 'accepted'], ['match_level', 'exact']]) {
    const upd = await B.client.from('closet_items').update({ [col]: val }).eq('id', bItemId);
    const now = await admin.from('closet_items').select(col).eq('id', bItemId).single();
    check(`B cannot set ${col} on own item (update)`, !!upd.error && now.data?.[col] === null,
      upd.error ? `${col}=${now.data?.[col]}` : 'update was accepted');
    const ins = await B.client.from('closet_items').insert({ ...emojiItem, [col]: val }).select();
    if (ins.data?.length) createdItems.push(...ins.data.map((r) => r.id));
    check(`B cannot set ${col} on own item (insert)`, !!ins.error);
  }

  check('A cannot read product_catalog', emptyOrError(await A.client.from('product_catalog').select('*')));
  check('B cannot read product_catalog', emptyOrError(await B.client.from('product_catalog').select('*')));

  console.log('\n--- 7. Reference lookup and value sources (Brief B) ---');
  const bLookup = callLookup(B.token, item.id);
  check("B cannot call lookup-item on A's item (403/404)", bLookup === 403 || bLookup === 404, `status=${bLookup}`);
  const aStatusNow = await admin.from('closet_items').select('review_status').eq('id', item.id).single();
  check("B's lookup call left A's item untouched", aStatusNow.data?.review_status === null, `review_status=${aStatusNow.data?.review_status}`);

  for (const col of ['brand_source', 'category_source']) {
    await B.client.from('closet_items').update({ [col]: 'user' }).eq('id', item.id);
    const now = await admin.from('closet_items').select(col).eq('id', item.id).single();
    check(`B cannot change ${col} on A's item`, now.data?.[col] === null, `${col}=${now.data?.[col]}`);
    const own = await A.client.from('closet_items').update({ [col]: 'user' }).eq('id', item.id);
    const ownNow = await admin.from('closet_items').select(col).eq('id', item.id).single();
    check(`A can record ${col} = 'user' on own item (positive control)`, !own.error && ownNow.data?.[col] === 'user', own.error?.message);
    const bad = await A.client.from('closet_items').update({ [col]: 'web' }).eq('id', item.id);
    const badNow = await admin.from('closet_items').select(col).eq('id', item.id).single();
    check(`${col} outside label/product_page/user/guess is refused`, !!bad.error && badNow.data?.[col] === 'user',
      bad.error ? `${col}=${badNow.data?.[col]}` : 'update was accepted');
  }

  console.log('\n--- 8. Brand edit (owner edits brand, B cannot) ---');
  const brandOf = async () => (await admin.from('closet_items').select('brand, brand_source').eq('id', item.id).single()).data;
  const before = await brandOf();
  await B.client.from('closet_items').update({ brand: 'B forged' }).eq('id', item.id);
  check("B cannot change brand on A's item (direct)", (await brandOf())?.brand === before?.brand, `brand=${(await brandOf())?.brand}`);
  const bPatch = callItemsPatch(B.token, { id: item.id, brand: 'B forged' });
  const afterB = await brandOf();
  check("B cannot change brand on A's item (PATCH /api/items → 404)", bPatch === 404 && afterB?.brand === before?.brand,
    `status=${bPatch} brand=${afterB?.brand}`);
  const aPatch = callItemsPatch(A.token, { id: item.id, brand: 'RLS Brand' });
  const afterA = await brandOf();
  check("A can edit own item's brand; brand_source = 'user'", aPatch === 200 && afterA?.brand === 'RLS Brand' && afterA?.brand_source === 'user',
    `status=${aPatch} brand=${afterA?.brand} source=${afterA?.brand_source}`);
  const aEmpty = callItemsPatch(A.token, { id: item.id, brand: '  ' });
  const afterEmpty = await brandOf();
  check("Empty brand is stored as 'Unknown' (brand_source 'user')", aEmpty === 200 && afterEmpty?.brand === 'Unknown' && afterEmpty?.brand_source === 'user',
    `status=${aEmpty} brand=${afterEmpty?.brand} source=${afterEmpty?.brand_source}`);
  const aUnknown = callItemsPatch(A.token, { id: item.id, brand: 'UNKNOWN' });
  check("'UNKNOWN' (any case) is stored as 'Unknown'", aUnknown === 200 && (await brandOf())?.brand === 'Unknown',
    `status=${aUnknown} brand=${(await brandOf())?.brand}`);

  // Accepting a lookup's brand suggestion ("Found: X. Use it?") is the same
  // PATCH with the suggested brand. A's item now has brand_source 'user'.
  const beforeAccept = await brandOf();
  const bAccept = callItemsPatch(B.token, { id: item.id, brand: 'Suggested Co' });
  const afterBAccept = await brandOf();
  check("B cannot accept a brand suggestion on A's item (404, brand and source unchanged)",
    bAccept === 404 && afterBAccept?.brand === beforeAccept?.brand && afterBAccept?.brand_source === beforeAccept?.brand_source,
    `status=${bAccept} brand=${afterBAccept?.brand} source=${afterBAccept?.brand_source}`);
  const aAccept = callItemsPatch(A.token, { id: item.id, brand: 'Suggested Co' });
  const afterAAccept = await brandOf();
  check("A can accept a brand suggestion on own item (positive control)",
    aAccept === 200 && afterAAccept?.brand === 'Suggested Co' && afterAAccept?.brand_source === 'user',
    `status=${aAccept} brand=${afterAAccept?.brand} source=${afterAAccept?.brand_source}`);

  // New item (POST /api/items): category_source is stored only as allowed.
  console.log('\n--- 9. Category source on a new item (POST /api/items) ---');
  const postItem = (extra) => {
    const id = randomUUID();
    createdItems.push(id);
    const status = callItemsPatch(A.token, { id, name: 'RLS care-only item', category: 'Top', sub_category: 'Sweater', channel: 'tag', colors: ['Brown'], ...extra }, 'POST');
    return { id, status };
  };
  const srcOf = async (id) => (await admin.from('closet_items').select('category_source, user_id').eq('id', id).maybeSingle()).data;
  const pUser = postItem({ category_source: 'user' });
  const rUser = await srcOf(pUser.id);
  check("A's new item saved with category_source 'user' (confirmed in Save without brand)",
    pUser.status === 200 && rUser?.category_source === 'user' && rUser?.user_id === A.id, `status=${pUser.status} source=${rUser?.category_source}`);
  const pPage = postItem({ category_source: 'product_page' });
  const rPage = await srcOf(pPage.id);
  check("Client cannot set category_source 'product_page' (stored as null)",
    pPage.status === 200 && rPage && rPage.category_source === null, `status=${pPage.status} source=${rPage?.category_source}`);
  const pLabel = postItem({ category_source: 'label', channel: 'manual' });
  const rLabel = await srcOf(pLabel.id);
  check("'label' is not accepted from a manual item (stored as null)",
    pLabel.status === 200 && rLabel && rLabel.category_source === null, `status=${pLabel.status} source=${rLabel?.category_source}`);
  // What the app now sends for a Camera item saved without a type change.
  const pCam = postItem({ channel: 'camera', category_source: 'guess', name: 'RLS camera item' });
  const rCam = await srcOf(pCam.id);
  check("New Camera item saved with category_source 'guess' (lookup's guessed-type rule applies)",
    pCam.status === 200 && rCam?.category_source === 'guess', `status=${pCam.status} source=${rCam?.category_source}`);

  // Garment fit (fit column) and body measurements (fit object) in one POST:
  // both are kept (garment fit is sent as garment_fit).
  const pFit = postItem({ garment_fit: 'Slim', fit: { height_cm: 170, chest_cm: null, waist_cm: null, hip_cm: null, source: 'label' } });
  const rFit = (await admin.from('closet_items').select('fit, fit_height_cm').eq('id', pFit.id).maybeSingle()).data;
  check("POST keeps garment fit and body measurements together",
    pFit.status === 200 && rFit?.fit === 'Slim' && Number(rFit?.fit_height_cm) === 170, `status=${pFit.status} fit=${rFit?.fit} height=${rFit?.fit_height_cm}`);

  // Garment fit edited on the item card (PATCH garment_fit).
  console.log('\n--- 10. Garment fit edit (owner edits fit, B cannot) ---');
  const fitOf = async () => (await admin.from('closet_items').select('fit, fit_source').eq('id', pFit.id).single()).data;
  const fitBefore = await fitOf();
  const bFit = callItemsPatch(B.token, { id: pFit.id, garment_fit: 'Oversized' });
  check("B cannot change fit on A's item (404, unchanged)", bFit === 404 && (await fitOf())?.fit === fitBefore?.fit,
    `status=${bFit} fit=${(await fitOf())?.fit}`);
  const aFit = callItemsPatch(A.token, { id: pFit.id, garment_fit: 'Relaxed' });
  const fitAfter = await fitOf();
  check("A can edit own item's garment fit (fit_source untouched: it is for body measurements)",
    aFit === 200 && fitAfter?.fit === 'Relaxed' && fitAfter?.fit_source === fitBefore?.fit_source,
    `status=${aFit} fit=${fitAfter?.fit} fit_source=${fitAfter?.fit_source}`);
  const aClear = callItemsPatch(A.token, { id: pFit.id, garment_fit: '' });
  check("Empty garment fit clears it", aClear === 200 && (await fitOf())?.fit === null, `status=${aClear} fit=${(await fitOf())?.fit}`);
} catch (e) {
  fail++;
  console.log('\nFAIL  Test could not complete: ' + e.message);
} finally {
  console.log('\n--- Cleanup ---');
  try { if (storagePaths.length) await admin.storage.from(BUCKET).remove(storagePaths); } catch {}
  try { if (createdItems.length) await admin.from('closet_items').delete().in('id', createdItems); } catch {}
  try { if (createdBatches.length) await admin.from('batches').delete().in('id', createdBatches); } catch {}
  try { if (seededCatalog.length) await admin.from('product_catalog').delete().in('id', seededCatalog); } catch {}
  try { if (seededArchetypes.length) await admin.from('archetypes').delete().in('id', seededArchetypes); } catch {}
  for (const id of createdUsers) {
    const r = await admin.auth.admin.deleteUser(id);
    console.log(r.error ? `Could not delete test user ${id}: ${r.error.message}` : `Deleted test user ${id}`);
  }
  console.log(`\nRESULT: ${pass} passed, ${fail} failed.`);
  console.log(fail === 0 ? 'ALL PASSED. Safe to treat Test 2 as passed.' : 'FAILURES FOUND. Do NOT merge. Send the output to Claude.');
  process.exit(fail === 0 ? 0 : 1);
}
