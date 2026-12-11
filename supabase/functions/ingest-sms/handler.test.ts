import { deepStrictEqual as assertEquals } from 'node:assert';
import { createHandler, extractText, todayIn } from './handler.ts';

const TOKEN = 'a'.repeat(48);
const USER = '11111111-1111-1111-1111-111111111111';

type Row = Record<string, unknown>;

function fakeClient(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const builder = {
        select() { return builder; },
        eq(col: string, val: unknown) { filters.push((r) => r[col] === val); return builder; },
        in(col: string, vals: unknown[]) { filters.push((r) => vals.includes(r[col])); return builder; },
        maybeSingle() {
          const rows = tables[table].filter((r) => filters.every((f) => f(r)));
          return Promise.resolve({ data: rows[0] ?? null, error: null });
        },
        then(resolve: (v: unknown) => void) {
          resolve({ data: tables[table].filter((r) => filters.every((f) => f(r))), error: null });
        },
        insert(row: Row) {
          if (row.ref && tables[table].some((r) => r.user_id === row.user_id && r.ref === row.ref)) {
            return Promise.resolve({ error: { code: '23505' } });
          }
          tables[table].push({ ...row, amount: String(row.amount), id: crypto.randomUUID() });
          return Promise.resolve({ error: null });
        },
      };
      return builder;
    },
  };
}

function setup() {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: USER, forward_token: TOKEN, timezone: 'Africa/Nairobi' }],
    transactions: [],
  };
  return { tables, handle: createHandler(() => fakeClient(tables)) };
}

function post(body: string, { token = TOKEN, type = 'application/json' } = {}) {
  return new Request(`https://example.supabase.co/functions/v1/ingest-sms?token=${token}`, {
    method: 'POST',
    headers: { 'content-type': type },
    body,
  });
}

const MPESA = 'SLC2EF3GH4 Confirmed. Ksh450.00 paid to NAIVAS SUPERMARKET. on 6/12/26 at 1:02 PM.New M-PESA balance is Ksh7,800.00.';

Deno.test('adds a forwarded M-Pesa message in the SMS forwarder JSON format', async () => {
  const { tables, handle } = setup();
  const res = await handle(post(JSON.stringify({ from: 'MPESA', text: MPESA, sentStamp: 1, receivedStamp: 2, sim: 'sim1' })));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { added: 1, duplicates: 0, skipped: 0 });
  const row = tables.transactions[0];
  assertEquals([row.user_id, row.name, row.amount, row.type, row.category, row.date, row.ref, row.source],
    [USER, 'Naivas Supermarket', '450', 'expense', 'Food & Dining', '2026-12-06', 'SLC2EF3GH4', 'sms']);
});

Deno.test('the same message forwarded twice is stored once', async () => {
  const { tables, handle } = setup();
  await handle(post(JSON.stringify({ text: MPESA })));
  const res = await handle(post(JSON.stringify({ text: MPESA })));
  assertEquals(await res.json(), { added: 0, duplicates: 1, skipped: 0 });
  assertEquals(tables.transactions.length, 1);
});

Deno.test('messages without a reference are deduplicated by date, amount and payee', async () => {
  const { tables, handle } = setup();
  const card = 'Dear Customer, KES 3,200.00 spent at JAVA HOUSE on 2026-12-03 using card ending 4321.';
  await handle(post(card, { type: 'text/plain' }));
  const res = await handle(post(card, { type: 'text/plain' }));
  assertEquals((await res.json()).duplicates, 1);
  assertEquals(tables.transactions.length, 1);
});

Deno.test('non-transaction messages are acknowledged so forwarders do not retry', async () => {
  const { tables, handle } = setup();
  const res = await handle(post(JSON.stringify({ text: 'Your OTP is 123456' })));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { added: 0, duplicates: 0, skipped: 1 });
  assertEquals(tables.transactions.length, 0);
});

Deno.test('rejects unknown, malformed and missing tokens', async () => {
  const { handle } = setup();
  assertEquals((await handle(post(JSON.stringify({ text: MPESA }), { token: 'b'.repeat(48) }))).status, 401);
  assertEquals((await handle(post(JSON.stringify({ text: MPESA }), { token: 'not-a-token' }))).status, 401);
  assertEquals((await handle(post(JSON.stringify({ text: MPESA }), { token: '' }))).status, 401);
});

Deno.test('accepts the token as a header', async () => {
  const { handle } = setup();
  const req = new Request('https://example.supabase.co/functions/v1/ingest-sms', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-freedomfi-token': TOKEN },
    body: JSON.stringify({ text: MPESA }),
  });
  assertEquals((await handle(req)).status, 200);
});

Deno.test('rejects GET, empty bodies and oversized bodies', async () => {
  const { handle } = setup();
  assertEquals((await handle(new Request(`https://x/ingest-sms?token=${TOKEN}`))).status, 405);
  assertEquals((await handle(post(JSON.stringify({ text: '' })))).status, 400);
  assertEquals((await handle(post('x'.repeat(25_000), { type: 'text/plain' }))).status, 413);
});

Deno.test('messages without a date use today in the user timezone', async () => {
  const { tables, handle } = setup();
  await handle(post('USD 25.00 paid to Spotify', { type: 'text/plain' }));
  assertEquals(tables.transactions[0].date, todayIn('Africa/Nairobi'));
});

Deno.test('extractText handles JSON, form and plain bodies', () => {
  assertEquals(extractText('{"message":"hello"}', 'application/json'), 'hello');
  assertEquals(extractText('[{"text":"a"},{"text":"b"}]', ''), 'a\n\nb');
  assertEquals(extractText('text=hi+there', 'application/x-www-form-urlencoded'), 'hi there');
  assertEquals(extractText('  plain  ', 'text/plain'), 'plain');
});

Deno.test('todayIn respects timezones around midnight', () => {
  const lateUtc = new Date('2026-12-10T22:30:00Z');
  assertEquals(todayIn('Africa/Nairobi', lateUtc), '2026-12-11');
  assertEquals(todayIn('UTC', lateUtc), '2026-12-10');
  assertEquals(todayIn('Not/AZone', lateUtc), '2026-12-10');
});
