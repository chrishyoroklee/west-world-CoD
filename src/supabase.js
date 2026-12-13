// The few Supabase calls the ledger needs, made with fetch. No SDK.
//  - an anonymous sign-in the first time a run starts (the browser keeps that account's tokens and renews them)
//  - reading the board, which needs no account
//  - the three functions in supabase/schema.sql that open a run, report each loop and close it
const KEY = 'dustfall.session';

export function supabase(url, key) {
  let session = null, pending = null;
  try { session = JSON.parse(localStorage.getItem(KEY)) || null; } catch (e) { session = null; }
  if (session && session.url !== url) session = null; // tokens belong to one project

  async function call(path, { method = 'GET', body, token } = {}) {
    const res = await fetch(url + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { apikey: key, Authorization: 'Bearer ' + (token || key), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    });
    const text = await res.text(); let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok) {
      const err = new Error((data && (data.message || data.msg || data.error_description)) || 'HTTP ' + res.status);
      err.status = res.status; err.code = data && (data.code || data.error_code); throw err;
    }
    return data;
  }
  function keep(d) {
    if (!d || !d.access_token || !d.user) throw new Error('No session returned');
    session = { url, access_token: d.access_token, refresh_token: d.refresh_token, expires_at: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600), user_id: d.user.id };
    try { localStorage.setItem(KEY, JSON.stringify(session)); } catch (e) { /* storage unavailable: the account lasts for this visit */ }
    return session;
  }
  // a live session: the stored one, renewed if it is about to lapse, or a new anonymous account
  function ensure(force) {
    if (!force && session && session.expires_at - 60 > Date.now() / 1000) return Promise.resolve(session);
    if (!pending) {
      pending = (async () => {
        if (session && session.refresh_token) {
          try { return keep(await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: session.refresh_token } })); }
          catch (e) { if (!(e.status >= 400 && e.status < 500)) throw e; session = null; } // the account is gone; start another
        }
        return keep(await call('/auth/v1/signup', { method: 'POST', body: { data: {}, gotrue_meta_security: {} } }));
      })().finally(() => { pending = null; });
    }
    return pending;
  }
  async function rpc(fn, args) {
    let s = await ensure();
    try { return await call('/rest/v1/rpc/' + fn, { method: 'POST', body: args || {}, token: s.access_token }); }
    catch (e) { if (e.status !== 401) throw e; s = await ensure(true); return call('/rest/v1/rpc/' + fn, { method: 'POST', body: args || {}, token: s.access_token }); }
  }
  const cols = 'user_id,handle,score,wave,kills,acc';
  return {
    userId: () => (session ? session.user_id : null),
    top: (n) => call(`/rest/v1/dustfall_scores?select=${cols}&order=score.desc,updated_at.asc&limit=${n}`),
    mine: () => (session ? call(`/rest/v1/dustfall_scores?select=${cols}&user_id=eq.${encodeURIComponent(session.user_id)}`) : Promise.resolve([])),
    startRun: () => rpc('dustfall_start_run'),
    reportWave: (run, wave, score, kills) => rpc('dustfall_report_wave', { run, wave, score, kills }),
    finishRun: (run, r, handle) => rpc('dustfall_finish_run', { run, score: r.score, wave: r.wave, kills: r.kills, shots: r.shots, hits: r.hits, handle }),
    setHandle: (handle) => rpc('dustfall_set_handle', { handle }),
  };
}
