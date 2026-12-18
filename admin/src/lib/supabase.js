import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.EXPO_PUBLIC_SUPABASE_URL ?? import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

// Demo mode (?demo in the address) uses made-up sample data and never talks
// to the real database. It is for trying the page out safely.
export const isDemo = new URLSearchParams(window.location.search).has('demo');

export const supabase =
  !isDemo && url && key
    ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, flowType: 'pkce' } })
    : null;
