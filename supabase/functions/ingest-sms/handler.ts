import '../_shared/transaction-parser.js';

interface ParsedTransaction {
  name: string;
  amount: number;
  type: 'income' | 'expense';
  category: string;
  date: string;
  ref: string | null;
}

interface Parser {
  parseTransactionText(text: string, options: { today: string }): { items: ParsedTransaction[]; skipped: number };
  isDuplicateTransaction(item: ParsedTransaction, existing: Array<Record<string, unknown>>): boolean;
}

// deno-lint-ignore no-explicit-any
type SupabaseLike = any;

const parser = (globalThis as unknown as { FreedomFiParser: Parser }).FreedomFiParser;

const MAX_BODY_BYTES = 20_000;
const TOKEN_PATTERN = /^[a-f0-9]{48}$/;
const TEXT_KEYS = ['text', 'message', 'msg', 'body', 'content', 'sms'];
const UNIQUE_VIOLATION = '23505';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-freedomfi-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

function pickText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return data.map(pickText).filter(Boolean).join('\n\n');
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    for (const key of TEXT_KEYS) {
      if (typeof record[key] === 'string') return record[key] as string;
    }
  }
  return '';
}

export function extractText(raw: string, contentType: string): string {
  const trimmed = raw.trim();
  if (contentType.includes('application/json') || /^[{[]/.test(trimmed)) {
    try {
      return pickText(JSON.parse(trimmed)).trim();
    } catch {
      // Not JSON after all; fall through to other formats.
    }
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(trimmed);
    for (const key of TEXT_KEYS) {
      const value = params.get(key);
      if (value) return value.trim();
    }
    return '';
  }
  return trimmed;
}

export function todayIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

function readToken(req: Request, url: URL): string {
  return (url.searchParams.get('token') || req.headers.get('x-freedomfi-token') || '').trim().toLowerCase();
}

export function createHandler(getClient: () => SupabaseLike) {
  return async function handle(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (req.method !== 'POST') return json(405, { error: 'Send forwarded messages with POST.' });

    const url = new URL(req.url);
    const token = readToken(req, url);
    if (!TOKEN_PATTERN.test(token)) return json(401, { error: 'Missing or invalid forwarding token.' });

    const declaredLength = Number(req.headers.get('content-length') || 0);
    if (declaredLength > MAX_BODY_BYTES) return json(413, { error: 'Message too large.' });
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { error: 'Message too large.' });

    const supabase = getClient();
    try {
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('id, timezone')
        .eq('forward_token', token)
        .maybeSingle();
      if (profileError) throw profileError;
      if (!profile) return json(401, { error: 'Missing or invalid forwarding token.' });

      const text = extractText(raw, req.headers.get('content-type') || '');
      if (!text) return json(400, { error: 'No message text found. Send JSON like {"text": "..."} or plain text.' });

      const { items, skipped } = parser.parseTransactionText(text, { today: todayIn(profile.timezone) });
      if (!items.length) return json(200, { added: 0, duplicates: 0, skipped });

      const dates = [...new Set(items.map((i) => i.date))];
      const refs = [...new Set(items.map((i) => i.ref).filter(Boolean))] as string[];
      const columns = 'id, name, amount, type, date, ref';

      const byDate = await supabase.from('transactions').select(columns).eq('user_id', profile.id).in('date', dates);
      if (byDate.error) throw byDate.error;
      let existing: Array<Record<string, unknown>> = byDate.data || [];
      if (refs.length) {
        const byRef = await supabase.from('transactions').select(columns).eq('user_id', profile.id).in('ref', refs);
        if (byRef.error) throw byRef.error;
        existing = existing.concat(byRef.data || []);
      }
      existing = existing.map((row) => ({ ...row, amount: Number(row.amount) }));

      let added = 0;
      let duplicates = 0;
      for (const item of items) {
        if (parser.isDuplicateTransaction(item, existing)) {
          duplicates++;
          continue;
        }
        const row = {
          user_id: profile.id,
          name: item.name,
          amount: item.amount,
          type: item.type,
          category: item.category,
          date: item.date,
          ref: item.ref,
          source: 'sms',
        };
        const { error } = await supabase.from('transactions').insert(row);
        if (error) {
          if (error.code === UNIQUE_VIOLATION) {
            duplicates++;
            continue;
          }
          throw error;
        }
        existing.push(row);
        added++;
      }

      return json(200, { added, duplicates, skipped });
    } catch (error) {
      console.error('ingest-sms failed', error);
      return json(500, { error: 'Could not save the message. It will be retried.' });
    }
  };
}
