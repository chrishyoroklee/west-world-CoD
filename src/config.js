// The public leaderboard is optional. Fill in both values to switch it on in a build you host yourself, after running
// supabase/schema.sql in the project (README, "A public leaderboard").
//
// SUPABASE_KEY is the project's publishable (anon) key. It is meant to be public: what it may do is fixed by the
// database's own rules. Never put the service_role / secret key here, or anywhere else in this repository.
const SUPABASE_URL = '';
const SUPABASE_KEY = '';

// a page can also supply them at run time: <script>window.DUSTFALL_CONFIG = { supabaseUrl: '…', supabaseKey: '…' }</script>
const over = (typeof window !== 'undefined' && window.DUSTFALL_CONFIG) || {};
export const supabaseUrl = String(over.supabaseUrl || SUPABASE_URL).replace(/\/+$/, '');
export const supabaseKey = String(over.supabaseKey || SUPABASE_KEY);
