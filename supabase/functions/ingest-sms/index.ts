import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { createHandler } from './handler.ts';

const handler = createHandler(() =>
  createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
);

Deno.serve(handler);
