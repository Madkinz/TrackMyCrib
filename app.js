// Tool Crib — multi-company tool check-out app (Firebase).
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, signOut, updateProfile } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, collection, getDoc, onSnapshot, query, orderBy, limit,
  writeBatch, setDoc, updateDoc, deleteDoc, addDoc } from 'firebase/firestore';

const cfg = window.FIREBASE_CONFIG;
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
if (!cfg || !cfg.apiKey || String(cfg.apiKey).includes('PASTE')) {
  $('status').textContent = 'Setup not finished: paste your Firebase settings into config.js (see the setup guide).';
  throw new Error('Missing Firebase config');
}
const fb = initializeApp(cfg);
const auth = getAuth(fb);
let fs;
try { fs = initializeFirestore(fb, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); } catch (e) { fs = initializeFirestore(fb, {}); }

const CONDS = ['Good', 'Worn', 'Damaged'], RCONDS = ['Good', 'Worn', 'Damaged', 'Missing'], CHARGES = ['Full', '3/4', '1/2', '1/4', 'Dead'];
const ICON = {
  kit: '<path d="M3 9h18v10H3zM8 9V6h8v3M3 13h18"/>', out: '<path d="M4 12h12M12 7l5 5-5 5M20 4v16"/>',
  now: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>', hist: '<path d="M8 4h8v3H8zM6 5H5v16h14V5h-1M8 11h8M8 15h6"/>',
  over: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', inv: '<path d="M3 8l9-4 9 4-9 4zM3 8v8l9 4 9-4V8M12 12v8"/>',
  crew: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>'
};
const TABS = { boss: [['over', 'Overview'], ['crew', 'Foremen'], ['inv', 'Inventory'], ['now', 'Out now'], ['hist', 'History']],
  foreman: [['kit', 'My kit'], ['out', 'Check out'], ['now', 'Out now'], ['hist', 'History']] };
const VIEWS = ['auth', 'onboard', 'noacct', 'setup', 'kit', 'out', 'over', 'crew', 'inv', 'now', 'hist'];

// ---------- state ----------
let me = null, uid = null, cid = null, company = null, myMember = null;
let members = {}, roster = {}, claims = {}, items = [], asg = {}, cos = [];
let mode = 'foreman', view = 'kit', sel = null, editId = null, coCond = 'Good', coCharge = 'Full', editingJob = false;
let unsubs = [], loaded = new Set(), rmArm = null, pickArm = null;
const picked = new Set();
const isBoss = () => !!myMember && myMember.role === 'boss';
const C = (...p) => collection(fs, 'companies', cid, ...p);
const D = (...p) => doc(fs, 'companies', cid, ...p);

// ---------- helpers ----------
const toast = m => { const t = $('toast'); t.textContent = m; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 3000); };
const fmt = ms => { if (!ms) return ''; const d = new Date(ms); return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const ago = ms => { const m = Math.round((Date.now() - ms) / 60000); if (m < 60) return m + ' min'; const h = Math.round(m / 60); if (h < 48) return h + ' hr'; return Math.round(h / 24) + ' days'; };
const sod = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
function seg(el, opts, cur, on) { el.innerHTML = opts.map(o => `<button type="button" aria-pressed="${o === cur}" data-o="${esc(o)}">${esc(o)}</button>`).join(''); el.onclick = e => { const b = e.target.closest('button'); if (b) { on(b.dataset.o); seg(el, opts, b.dataset.o, on); } }; }
const modelOf = i => String(i.model || i.code || '');
const unitOf = i => i.unit || 1;
const L = i => modelOf(i) + ' #' + unitOf(i);
const sortCode = (a, b) => modelOf(a).localeCompare(modelOf(b), undefined, { numeric: true }) || unitOf(a) - unitOf(b);
const fname = id => id ? ((members[id] && members[id].name) || 'Former member') : '—';
const fjob = id => (members[id] && members[id].job) || '';
const openCo = id => cos.find(c => c.itemId === id && !c.returned);
function status(it) {
  const o = openCo(it.id); if (o) return { k: 'out', co: o };
  const last = cos.find(c => c.itemId === it.id);
  if (last && last.inCond === 'Missing' && (last.inAt || 0) > (it.foundAt || 0)) return { k: 'miss', co: last };
  if (asg[it.id] && asg[it.id].foreman) return { k: 'kit', f: asg[it.id].foreman };
  return { k: 'crib' };
}
const holder = it => { const s = status(it); return s.k === 'kit' ? s.f : (s.co && s.co.foreman) || (asg[it.id] && asg[it.id].foreman) || null; };
const live = () => items.filter(i => !i.retired);
const myRid = () => { const r = myMember && myMember.rosterId; return r && roster[r] && claims[r] && claims[r].uid === uid ? r : null; };
const uidForRoster = rid => (claims[rid] && members[claims[rid].uid]) ? claims[rid].uid : null;
const activeF = () => Object.keys(members).filter(id => { const m = members[id]; return (m.rosterId && claims[m.rosterId] && claims[m.rosterId].uid === id) ; });
function pill(it) {
  if (it.retired) return '<span class="pill p-ret">Retired</span>'; const s = status(it);
  if (s.k === 'out') return `<span class="pill p-out">Out · ${esc(s.co.worker)}</span>`;
  if (s.k === 'miss') return `<span class="pill p-miss">Missing</span> <span class="meta">last with ${esc(s.co.worker)}</span>`;
  if (s.k === 'kit') return `<span class="pill p-kit">${s.f === uid && mode === 'foreman' ? 'In my kit' : esc(fname(s.f)) + "'s kit"}</span>`;
  return '<span class="pill p-in">In crib</span>';
}
function fail(err) {
  console.warn(err); const c = err && err.code || '';
  if (c.includes('permission-denied')) toast("You don't have permission to do that.");
  else if (c.includes('unavailable')) toast('No connection. It will save when you are back online.');
  else toast('Could not save: ' + (err && err.message || 'unknown error'));
}
function show(v) { VIEWS.forEach(x => $('v-' + x).hidden = x !== v); }
function code() { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = crypto.getRandomValues(new Uint32Array(8)); let s = ''; for (let i = 0; i < 8; i++) s += a[r[i] % a.length]; return s.slice(0, 4) + '-' + s.slice(4); }
const normCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{4})(.+)$/, '$1-$2');

// ---------- sign in ----------
const authMsg = e => {
  const c = (e && e.code) || '';
  return c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found') ? 'Email or password is wrong.'
    : c.includes('email-already-in-use') ? 'That email already has an account. Tap Sign in.'
    : c.includes('weak-password') ? 'Use at least 6 characters for the password.'
    : c.includes('popup') ? 'The Google window was closed or blocked. Try again.'
    : c.includes('unauthorized-domain') ? 'This website address is not allowed yet. Add it under Firebase → Authentication → Settings → Authorized domains.'
    : (e && e.message) || 'Sign-in failed.';
};
$('gSignIn').onclick = async () => {
  $('authErr').textContent = '';
  const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
  try { await signInWithPopup(auth, p); }
  catch (e) { if (String(e.code).includes('popup-blocked')) { try { await signInWithRedirect(auth, p); } catch (e2) { $('authErr').textContent = authMsg(e2); } } else $('authErr').textContent = authMsg(e); }
};
$('emailForm').onsubmit = async e => { e.preventDefault(); $('authErr').textContent = '';
  try { await signInWithEmailAndPassword(auth, $('eMail').value.trim(), $('ePass').value); } catch (er) { $('authErr').textContent = authMsg(er); } };
$('eUp').onclick = async () => { $('authErr').textContent = ''; const em = $('eMail').value.trim(), pw = $('ePass').value;
  if (!em || pw.length < 6) { $('authErr').textContent = 'Enter your email and a password of at least 6 characters.'; return; }
  try { await createUserWithEmailAndPassword(auth, em, pw); } catch (er) { $('authErr').textContent = authMsg(er); } };
$('eReset').onclick = async () => { const em = $('eMail').value.trim(); if (!em) { $('authErr').textContent = 'Type your email first.'; return; }
  try { await sendPasswordResetEmail(auth, em); $('authErr').textContent = 'Password reset email sent.'; } catch (er) { $('authErr').textContent = authMsg(er); } };
$('signOut').onclick = () => { $('acctMenu').hidden = true; signOut(auth); };
$('acctBtn').onclick = () => { const m = $('acctMenu'); m.hidden = !m.hidden; $('acctBtn').setAttribute('aria-expanded', String(!m.hidden)); };
document.addEventListener('click', e => { if (!e.target.closest('#acct')) $('acctMenu').hidden = true; });

// ---------- start / join a company ----------
const params = new URLSearchParams(location.search);
if (params.get('join')) $('jCode').value = normCode(params.get('join'));
$('newCoForm').onsubmit = async e => { e.preventDefault(); $('newCoErr').textContent = '';
  const name = $('ncName').value.trim(), myName = $('ncMe').value.trim(); if (!name || !myName) return;
  const newCid = doc(collection(fs, 'companies')).id, jc = code(), b = writeBatch(fs);
  b.set(doc(fs, 'companies', newCid), { name, ownerUid: uid, joinCode: jc, createdAt: Date.now() });
  b.set(doc(fs, 'companies', newCid, 'members', uid), { role: 'boss', name: myName, email: me.email || '', rosterId: '', job: '', joinedAt: Date.now() });
  b.set(doc(fs, 'joinCodes', jc), { companyId: newCid, active: true, createdAt: Date.now() });
  b.set(doc(fs, 'users', uid), { companyId: newCid });
  try { await b.commit(); toast(name + ' is set up. Add your tools next.'); enterCompany(newCid); }
  catch (er) { $('newCoErr').textContent = 'Could not create the company: ' + (er.message || er.code); }
};
$('joinForm').onsubmit = async e => { e.preventDefault(); $('joinErr').textContent = '';
  const jc = normCode($('jCode').value); $('jCode').value = jc;
  try {
    const snap = await getDoc(doc(fs, 'joinCodes', jc));
    if (!snap.exists() || !snap.data().active) { $('joinErr').textContent = "That code didn't work. Check it with your boss."; return; }
    const newCid = snap.data().companyId, b = writeBatch(fs);
    b.set(doc(fs, 'companies', newCid, 'members', uid), { role: 'foreman', name: me.displayName || me.email || 'Foreman', email: me.email || '', rosterId: '', job: '', joinCode: jc, joinedAt: Date.now() });
    b.set(doc(fs, 'users', uid), { companyId: newCid });
    await b.commit();
    history.replaceState(null, '', location.pathname);
    enterCompany(newCid);
  } catch (er) { $('joinErr').textContent = er.code && er.code.includes('permission') ? "That code didn't work. Check it with your boss." : 'Could not join: ' + (er.message || er.code); }
};

// ---------- auth state ----------
onAuthStateChanged(auth, async u => {
  stopListening(); me = u; uid = u ? u.uid : null; cid = null; myMember = null; company = null;
  $('acct').hidden = !u; $('modeSw').hidden = true; $('jobChip').hidden = true; $('tabs').innerHTML = '';
  $('brand').textContent = 'Tool Crib';
  if (!u) { $('status').hidden = true; show('auth'); return; }
  $('acctName').textContent = (u.displayName || u.email || 'Account').split(' ')[0];
  $('acctInfo').textContent = 'Signed in as ' + (u.email || u.displayName || '');
  $('status').hidden = false; $('status').textContent = 'Loading your company…';
  try {
    const us = await getDoc(doc(fs, 'users', uid));
    const c = us.exists() && us.data().companyId;
    if (c && !params.get('join')) return enterCompany(c);
    onboard(c && params.get('join') ? 'You already belong to a company. Joining a new one moves you to it.' : '');
  } catch (e) { onboard(''); }
});
function onboard(msg) { $('status').hidden = true; $('obMsg').textContent = msg; $('ncMe').value = (me && me.displayName) || ''; show('onboard'); }

function stopListening() { unsubs.forEach(f => f()); unsubs = []; loaded = new Set(); members = {}; roster = {}; claims = {}; items = []; asg = {}; cos = []; }
async function enterCompany(c) {
  stopListening(); cid = c;
  try {
    const m = await getDoc(D('members', uid));
    if (!m.exists()) { cid = null; return onboard('You no longer have access to that company. Ask your boss for a new join code.'); }
    myMember = m.data();
  } catch (e) { cid = null; return onboard('You no longer have access to that company. Ask your boss for a new join code.'); }
  mode = isBoss() ? 'boss' : 'foreman'; view = TABS[mode][0][0];
  const err = e => { console.warn(e); $('status').hidden = false; $('status').textContent = String(e.code).includes('permission') ? 'You no longer have access to this company.' : 'Lost connection. Changes will sync when you are back online.'; };
  const ready = k => { loaded.add(k); if (loaded.size >= 7) $('status').hidden = true; layout(); };
  const mapSnap = (k, set) => s => { const o = {}; s.forEach(d => o[d.id] = d.data()); set(o); ready(k); };
  unsubs.push(onSnapshot(doc(fs, 'companies', cid), s => { company = s.data() || null; $('brand').textContent = company ? company.name : 'Tool Crib'; ready('co'); }, err));
  unsubs.push(onSnapshot(C('members'), mapSnap('m', o => { members = o; myMember = o[uid] || null; if (!myMember) { onboard('You were removed from this company.'); stopListening(); } }), err));
  unsubs.push(onSnapshot(C('roster'), mapSnap('r', o => roster = o), err));
  unsubs.push(onSnapshot(C('claims'), mapSnap('cl', o => claims = o), err));
  unsubs.push(onSnapshot(C('assign'), mapSnap('a', o => asg = o), err));
  unsubs.push(onSnapshot(C('items'), s => { items = s.docs.map(d => ({ id: d.id, ...d.data() })); ready('i'); }, err));
  unsubs.push(onSnapshot(query(C('checkouts'), orderBy('outAt', 'desc'), limit(1000)), s => { cos = s.docs.map(d => ({ id: d.id, ...d.data() })); ready('c'); }, err));
}

// ---------- layout ----------
function setMode(m) { mode = m; document.querySelectorAll('#modeSw button').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === m)); view = TABS[m][0][0]; layout(); }
function layout() {
  if (!cid || !myMember) return;
  $('modeSw').hidden = true; // bosses only see the boss screens
  if (!isBoss() && mode === 'boss') { mode = 'foreman'; view = 'kit'; }
  let gate = null;
  if (loaded.has('r') && loaded.has('cl') && loaded.has('m') && mode === 'foreman') {
    if (isBoss()) { if (!myMember.job || editingJob) gate = 'setup'; }
    else if (!myRid()) gate = 'noacct';
    else if (!myMember.job || editingJob) gate = 'setup';
  }
  const out = cos.filter(c => !c.returned && (mode === 'boss' || c.foreman === uid));
  $('tabs').innerHTML = gate ? '' : TABS[mode].map(([v, t]) => `<button role="tab" data-v="${v}" aria-selected="${v === view}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[v]}</svg>${t}${v === 'now' ? `<span class="n">${out.length}</span>` : ''}</button>`).join('');
  show(gate || view);
  $('jobChip').hidden = mode !== 'foreman' || !!gate || !myMember.job;
  if (myMember.job) $('jobChip').innerHTML = `Job: <b>${esc(myMember.job)}</b> · change`;
  if (gate === 'setup') { if (!$('fName').value) $('fName').value = myMember.name || ''; if (!$('fJob').value) $('fJob').value = myMember.job || ''; $('fName').readOnly = !isBoss(); }
  if (gate === 'noacct') renderPick();
  render();
}
$('tabs').onclick = e => { const b = e.target.closest('button'); if (b) { view = b.dataset.v; layout(); } };
$('modeSw').onclick = e => { const b = e.target.closest('button'); if (b) setMode(b.dataset.m); };
$('jobChip').onclick = () => { editingJob = true; $('fJob').value = ''; layout(); $('fJob').focus(); };

// ---------- pick your foreman name ----------
function renderPick() {
  const taken = new Set(Object.keys(claims)), open = Object.entries(roster).filter(([rid]) => !taken.has(rid)).sort((a, b) => String(a[1].name).localeCompare(String(b[1].name)));
  $('naBody').textContent = open.length ? 'Tap your name. It gets linked to your login so only you can use it.' : 'There are no open foreman names yet. Ask your boss to add you on the Foremen tab. This page updates by itself.';
  $('pickList').innerHTML = open.map(([rid, r]) => `<button class="btn ${pickArm === rid ? '' : 'sec'}" type="button" data-pick="${esc(rid)}" style="text-align:left;min-height:56px;font-size:16px">${pickArm === rid ? "Tap again to confirm: I'm " + esc(r.name) : `<b>${esc(r.name)}</b> <span class="meta">· ${esc(r.job || 'no job set')}</span>`}</button>`).join('');
}
$('pickList').onclick = async e => { const b = e.target.closest('[data-pick]'); if (!b) return; const rid = b.dataset.pick;
  if (pickArm !== rid) { pickArm = rid; renderPick(); return; }
  const r = roster[rid]; b.disabled = true;
  const bt = writeBatch(fs);
  bt.set(D('claims', rid), { uid, at: Date.now() });
  bt.update(D('members', uid), { rosterId: rid, name: r.name, job: r.job || '', updatedAt: Date.now() });
  try { await bt.commit(); pickArm = null; toast('Welcome, ' + r.name); view = 'kit'; }
  catch (er) { pickArm = null; toast(String(er.code).includes('permission') ? 'Someone already picked that name.' : 'Could not save. Try again.'); renderPick(); }
};
$('setupForm').onsubmit = async e => { e.preventDefault(); const job = $('fJob').value.trim(), name = $('fName').value.trim(); if (!job) return;
  try { await updateDoc(D('members', uid), isBoss() ? { name: name || myMember.name, job, updatedAt: Date.now() } : { job, updatedAt: Date.now() }); editingJob = false; toast('Job set: ' + job); view = 'kit'; layout(); } catch (er) { fail(er); } };

// ---------- render ----------
function render() {
  $('stamp').textContent = 'Job: ' + (fjob(uid) || '—') + ' · time stamp ' + fmt(Date.now()) + ' (automatic)';
  const uniq = f => [...new Set(cos.map(c => c[f]).filter(Boolean).concat(f === 'jobsite' ? Object.values(members).map(x => x.job).concat(Object.values(roster).map(x => x.job)) : []))].filter(Boolean).slice(0, 80);
  $('workers').innerHTML = uniq('worker').map(w => `<option value="${esc(w)}">`).join('');
  $('jobs').innerHTML = uniq('jobsite').map(w => `<option value="${esc(w)}">`).join('');
  if (mode === 'foreman') { renderKit(); renderCo(); } else { renderOver(); renderCrew(); renderInv(); }
  renderNow(); renderHist();
}
function renderKit() {
  const kit = live().filter(i => holder(i) === uid).sort(sortCode);
  $('kitList').innerHTML = kit.length ? `<table class="stack"><thead><tr><th>Item</th><th>Status</th><th></th></tr></thead><tbody>${kit.map(i => { const s = status(i);
    return `<tr><td><b>${esc(L(i))}</b> ${esc(i.name)}</td><td>${pill(i)}</td><td>${s.k === 'kit' ? `<button class="btn sec" data-back="${esc(i.id)}">Send back to crib</button>` : ''}</td></tr>`; }).join('')}</tbody></table>
    <p class="meta">Items out with a worker or marked missing stay in your kit until they're sorted out.</p>` : '<div class="empty">Your kit is empty. Take tools from the crib to get started.</div>';
  const q = $('cribQ').value.trim().toLowerCase();
  const crib = live().filter(i => status(i).k === 'crib').sort(sortCode);
  for (const id of [...picked]) if (!crib.find(i => i.id === id)) picked.delete(id);
  const shown = crib.filter(i => !q || (L(i) + ' ' + i.name + ' ' + i.type).toLowerCase().includes(q));
  $('cribList').innerHTML = shown.length ? shown.map(i => `<label><input type="checkbox" data-id="${esc(i.id)}"${picked.has(i.id) ? ' checked' : ''}><span><b>${esc(L(i))}</b> ${esc(i.name)}</span></label>`).join('') : `<div class="empty" style="grid-column:1/-1">${crib.length ? 'No match.' : 'Nothing in the crib right now.'}</div>`;
  $('takeBtn').disabled = !picked.size; $('takeBtn').textContent = picked.size ? `Take ${picked.size} into my kit` : 'Take selected';
}
function renderCo() {
  const avail = live().filter(i => { const s = status(i); return s.k === 'kit' && s.f === uid; }).sort(sortCode);
  if (sel && !avail.find(i => i.id === sel)) sel = null;
  const pk = $('pick'), np = $('noPick');
  if (avail.length) {
    const g = ['Tool', 'Battery', 'Charger', 'Other'].map(t => [t, avail.filter(i => (i.type || 'Other') === t)]).filter(x => x[1].length);
    pk.innerHTML = `<option value="">Select from ${avail.length} in your kit…</option>` + g.map(([t, l]) => `<optgroup label="${esc(t === 'Battery' ? 'Batteries' : t + 's')} (${l.length})">${l.map(i => `<option value="${esc(i.id)}"${i.id === sel ? ' selected' : ''}>${esc(L(i))} — ${esc(i.name)}</option>`).join('')}</optgroup>`).join('');
    pk.hidden = false; np.hidden = true;
  } else { pk.hidden = true; np.hidden = false; np.textContent = live().some(i => holder(i) === uid) ? 'Everything in your kit is already out with workers.' : 'Your kit is empty. Take tools from the crib on the My kit tab first.'; }
  const si = items.find(i => i.id === sel); $('coChargeWrap').hidden = !(si && si.type === 'Battery');
  $('coBtn').disabled = !sel;
  const mine = cos.filter(c => !c.returned && c.foreman === uid);
  $('miniOut').innerHTML = mine.length ? `<table class="stack"><thead><tr><th>Item</th><th>Worker</th><th>Since</th></tr></thead><tbody>${mine.slice(0, 12).map(c => `<tr><td><b>${esc(c.itemCode)}</b> ${esc(c.itemName)}</td><td>${esc(c.worker)}</td><td class="nw">${esc(ago(c.outAt))} ago</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nothing out with your crew.</div>';
}
function renderOver() {
  const L2 = live(), st = L2.map(status), n = k => st.filter(s => s.k === k).length;
  $('stats').innerHTML = [['Total items', L2.length], ['In crib', n('crib')], ['In foreman kits', n('kit')], ['Out with workers', n('out')], ['Missing', n('miss')]].map(([l, v]) => `<div class="stat${l === 'Missing' && v ? ' alarm' : ''}"><div class="meta">${l}</div><div class="big">${v}</div></div>`).join('');
  const ids = [...new Set(activeF().concat(Object.values(asg).map(a => a.foreman)).filter(Boolean))];
  const waiting = Object.entries(roster).filter(([rid]) => !uidForRoster(rid)), so = sod();
  $('fcards').innerHTML = ids.map(id => {
    const held = L2.filter(i => holder(i) === id), out = held.filter(i => status(i).k === 'out'), miss = held.filter(i => status(i).k === 'miss');
    const late = out.filter(i => status(i).co.outAt < so), gone = !activeF().includes(id);
    return `<div class="fcard${miss.length || late.length || gone ? ' bad' : ''}"><h3>${esc(fname(id))}${gone ? ' <span class="pill p-miss">No longer active</span>' : ''}</h3><div class="meta">Job: ${esc(fjob(id) || 'not set')}</div>
      <div class="nums"><div><b>${held.length}</b>responsible for</div><div><b>${out.length}</b>with workers</div><div><b${miss.length ? ' style="color:var(--red)"' : ''}>${miss.length}</b>missing</div></div>
      ${miss.map(i => `<div class="meta"><span class="pill p-miss">Missing</span> ${esc(L(i))} ${esc(i.name)} · last with ${esc(status(i).co.worker)}</div>`).join('')}
      ${late.map(i => `<div class="meta"><span class="pill p-late">Not back</span> ${esc(L(i))} · ${esc(status(i).co.worker)} since ${esc(fmt(status(i).co.outAt))}</div>`).join('')}</div>`; }).join('')
    + waiting.map(([, r]) => `<div class="fcard"><h3>${esc(r.name)}</h3><div class="meta">Job: ${esc(r.job || 'not set')}</div><p class="meta" style="margin-top:10px"><span class="pill p-out">Hasn't joined yet</span></p></div>`).join('')
    + (ids.length || waiting.length ? '' : '<div class="empty">No foremen yet. Add them on the Foremen tab.</div>');
}
function renderCrew() {
  $('joinCode').textContent = (company && company.joinCode) || '—';
  const list = Object.entries(roster).sort((a, b) => String(a[1].name).localeCompare(String(b[1].name)));
  $('crewTable').innerHTML = !list.length ? '<div class="empty">No foreman names yet. Add one above.</div>' : `<table class="stack"><thead><tr><th>Name</th><th>Job</th><th>Status</th><th>Tools</th><th></th></tr></thead><tbody>${list.map(([rid, r]) => {
    const fu = uidForRoster(rid), held = fu ? live().filter(i => holder(i) === fu).length : 0, em = fu && members[fu].email;
    return `<tr><td><b>${esc(r.name)}</b></td><td>${esc((fu && fjob(fu)) || r.job || '—')}</td><td>${fu ? `<span class="pill p-in">Claimed</span>${em ? ` <span class="meta">by ${esc(em)}</span>` : ''}` : '<span class="pill p-out">Not claimed yet</span>'}</td><td>${held}</td><td><div class="row" style="gap:6px">${fu ? `<button class="btn sec" data-unlink="${esc(rid)}">${rmArm === 'u' + rid ? 'Tap again to unlink' : 'Unlink login'}</button>` : ''}<button class="btn sec" data-rm="${esc(rid)}">${rmArm === rid ? 'Tap again to remove' : 'Remove'}</button></div></td></tr>`; }).join('')}</tbody></table>
    <p class="meta">Wrong person picked a name? Use <b>Unlink login</b> and the name opens up again.</p>`;
  const ppl = Object.entries(members).sort((a, b) => (a[1].role === 'boss' ? 0 : 1) - (b[1].role === 'boss' ? 0 : 1) || String(a[1].name).localeCompare(String(b[1].name)));
  const owner = company && company.ownerUid;
  $('peopleTable').innerHTML = `<table class="stack"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th></th></tr></thead><tbody>${ppl.map(([id, m]) => `<tr><td><b>${esc(m.name)}</b>${id === uid ? ' <span class="meta">(you)</span>' : ''}</td><td>${esc(m.email)}</td><td>${m.role === 'boss' ? (id === owner ? 'Owner' : 'Boss') : 'Foreman'}</td><td>${id === owner || id === uid ? '' : `<div class="row" style="gap:6px"><button class="btn sec" data-role="${esc(id)}">${m.role === 'boss' ? 'Make foreman' : 'Make boss'}</button><button class="btn sec" data-kick="${esc(id)}">${rmArm === 'k' + id ? 'Tap again to remove' : 'Remove access'}</button></div>`}</td></tr>`).join('')}</tbody></table>`;
}
let bcoOpen = false;
function renderInv() {
  if (bcoOpen) return;
  const q = $('invQ').value.trim().toLowerCase();
  const list = items.filter(i => !q || (L(i) + ' ' + i.name + ' ' + i.type + ' ' + (i.serial || '') + ' ' + fname(holder(i))).toLowerCase().includes(q)).sort(sortCode);
  if (!list.length) { $('invTable').innerHTML = `<div class="empty">${items.length ? 'No match.' : 'Inventory is empty. Add your first tool above.'}</div>`; return; }
  const fids = activeF();
  $('invTable').innerHTML = `<table class="stack"><thead><tr><th>Model / unit</th><th>Item</th><th>Serial</th><th>Status</th><th>Assigned to</th><th></th></tr></thead><tbody>${list.map(i => { const s = status(i); const movable = !i.retired && (s.k === 'crib' || s.k === 'kit'); const cur = s.k === 'kit' ? s.f : '';
    const mv = movable ? `<select data-move="${esc(i.id)}"><option value="">Crib</option>${fids.map(f => `<option value="${esc(f)}"${f === cur ? ' selected' : ''}>${esc(fname(f))}</option>`).join('')}</select>` : `<span class="meta">${esc(holder(i) ? fname(holder(i)) : '—')}</span>`;
    return `<tr><td class="nw"><b>${esc(L(i))}</b></td><td>${esc(i.name)} <span class="meta">${esc(i.type)}</span>${i.notes ? `<div class="meta">${esc(i.notes)}</div>` : ''}</td><td>${esc(i.serial || '')}</td><td>${pill(i)}</td><td>${mv}</td><td><div class="row" style="gap:6px">${s.k === 'crib' && !i.retired ? `<button class="btn sec" data-bco="${esc(i.id)}">Check out</button>` : ''}${s.k === 'miss' ? `<button class="btn sec" data-found="${esc(i.id)}">Found it</button>` : ''}<button class="btn sec" data-edit="${esc(i.id)}">Edit</button><button class="btn sec" data-retire="${esc(i.id)}">${i.retired ? 'Restore' : 'Retire'}</button></div></td></tr>`; }).join('')}</tbody></table>`;
}
function renderNow() {
  const out = cos.filter(c => !c.returned && (mode === 'boss' || c.foreman === uid)), so = sod();
  $('nowTitle').textContent = mode === 'boss' ? 'Everything out with workers' : 'Out with my crew';
  $('outTags').innerHTML = out.length ? out.map(c => { const late = c.outAt < so, can = c.foreman === uid || isBoss();
    return `<div class="tag${late ? ' late' : ''}"><div class="big">${esc(c.itemCode)}</div><div>${esc(c.itemName)}</div>
    <p style="margin:8px 0 2px"><b>${esc(c.worker)}</b>${c.jobsite ? ' · ' + esc(c.jobsite) : ''}</p>
    ${mode === 'boss' ? `<div class="meta">Foreman: ${esc(fname(c.foreman))}</div>` : ''}
    <div class="meta">Out ${esc(fmt(c.outAt))} (${esc(ago(c.outAt))})${late ? ' · <span class="pill p-late">Not back yet</span>' : ''}</div>
    <div class="meta">Went out: ${esc(c.outCond)}${c.outCharge ? ' · charge ' + esc(c.outCharge) : ''}${c.outNotes ? ' · ' + esc(c.outNotes) : ''}</div>
    <div data-ret style="margin-top:12px">${can ? `<button class="btn" type="button" data-open="${esc(c.id)}" style="width:100%">Return</button>` : ''}</div></div>`; }).join('') : '<div class="empty">Nothing is out with workers right now.</div>';
}
function renderHist() {
  const q = $('hQ').value.trim().toLowerCase();
  const list = cos.filter(c => (mode === 'boss' || c.foreman === uid) && (!q || [c.worker, c.itemCode, c.itemName, c.jobsite, c.outCond, c.inCond, fname(c.foreman)].join(' ').toLowerCase().includes(q)));
  if (!list.length) { $('histTable').innerHTML = '<div class="empty">No check-outs yet.</div>'; return; }
  $('histTable').innerHTML = `<table class="stack"><thead><tr><th>Item</th><th>Worker</th>${mode === 'boss' ? '<th>Foreman</th>' : ''}<th>Job</th><th>Out</th><th>Cond. out</th><th>Returned</th><th>Cond. back</th><th>Notes</th></tr></thead><tbody>${list.slice(0, 400).map(c => {
    const back = c.returned ? esc(fmt(c.inAt)) : '<span class="pill p-out">Still out</span>';
    const ib = c.returned ? `<span class="pill ${c.inCond === 'Missing' || c.inCond === 'Damaged' ? 'p-miss' : 'p-in'}">${esc(c.inCond)}</span>${c.inCharge ? ' ' + esc(c.inCharge) : ''}` : '';
    return `<tr><td class="nw"><b>${esc(c.itemCode)}</b> <span class="meta">${esc(c.itemName)}</span></td><td>${esc(c.worker)}</td>${mode === 'boss' ? `<td>${esc(fname(c.foreman))}</td>` : ''}<td>${esc(c.jobsite || '')}</td><td class="nw">${esc(fmt(c.outAt))}</td><td>${esc(c.outCond)}${c.outCharge ? ' · ' + esc(c.outCharge) : ''}</td><td class="nw">${back}</td><td>${ib}</td><td>${esc([c.outNotes, c.inNotes].filter(Boolean).join(' / '))}</td></tr>`; }).join('')}</tbody></table>`;
}

// ---------- foreman actions ----------
$('cribQ').oninput = renderKit;
$('cribList').onchange = e => { const c = e.target.closest('input[data-id]'); if (!c) return; c.checked ? picked.add(c.dataset.id) : picked.delete(c.dataset.id); $('takeBtn').disabled = !picked.size; $('takeBtn').textContent = picked.size ? `Take ${picked.size} into my kit` : 'Take selected'; };
$('takeBtn').onclick = async () => { const ids = [...picked]; $('takeBtn').disabled = true; let n = 0, skip = 0;
  for (const id of ids) { const it = items.find(i => i.id === id); if (!it || status(it).k !== 'crib') { skip++; continue; }
    try { await setDoc(D('assign', id), { foreman: uid, at: Date.now() }); n++; } catch (er) { if (String(er.code).includes('permission')) skip++; else { fail(er); break; } } }
  picked.clear(); toast(n + ' added to your kit' + (skip ? ` · ${skip} already taken by someone else` : '')); render(); };
$('kitList').onclick = async e => { const b = e.target.closest('[data-back]'); if (!b) return; const it = items.find(i => i.id === b.dataset.back);
  if (status(it).k !== 'kit') return; b.disabled = true; try { await deleteDoc(D('assign', it.id)); toast(L(it) + ' sent back to the crib'); } catch (er) { fail(er); b.disabled = false; } };
seg($('coCond'), CONDS, coCond, v => coCond = v); seg($('coCharge'), CHARGES, coCharge, v => coCharge = v);
$('pick').onchange = e => { sel = e.target.value || null; renderCo(); };
$('coForm').onsubmit = async e => { e.preventDefault();
  const it = items.find(i => i.id === sel), worker = $('worker').value.trim();
  if (!it) { toast('Pick a tool first'); return; } if (!worker) { toast("Enter the worker's name"); $('worker').focus(); return; }
  if (openCo(it.id)) { toast(L(it) + ' is already out'); return; }
  $('coBtn').disabled = true;
  try { await addDoc(C('checkouts'), { itemId: it.id, itemCode: L(it), itemName: it.name, itemType: it.type, worker, foreman: uid, jobsite: fjob(uid),
      outAt: Date.now(), outCond: coCond, outCharge: it.type === 'Battery' ? coCharge : '', outNotes: $('coNotes').value.trim(), outBy: uid, returned: false });
    toast(L(it) + ' checked out to ' + worker); sel = null; $('coNotes').value = ''; render(); } catch (er) { fail(er); } finally { $('coBtn').disabled = !sel; } };

// ---------- return ----------
$('outTags').onclick = async e => {
  const o = e.target.closest('[data-open]');
  if (o) { const c = cos.find(x => x.id === o.dataset.open), box = o.parentElement, bat = c.itemType === 'Battery';
    box.innerHTML = `<label>Condition coming back</label><div class="seg" data-rc></div>${bat ? '<div data-chw><label>Battery charge</label><div class="seg" data-rch></div></div>' : ''}<label>Notes</label><input data-rn placeholder="Optional"><div class="row" style="margin-top:12px"><button class="btn" type="button" data-save="${esc(c.id)}">Mark returned</button><button class="btn sec" type="button" data-cancel>Cancel</button></div>`;
    box._c = 'Good'; box._ch = 'Full';
    seg(box.querySelector('[data-rc]'), RCONDS, 'Good', v => { box._c = v; const w = box.querySelector('[data-chw]'); if (w) w.hidden = v === 'Missing'; });
    if (bat) seg(box.querySelector('[data-rch]'), CHARGES, 'Full', v => box._ch = v); return; }
  if (e.target.closest('[data-cancel]')) { renderNow(); return; }
  const s = e.target.closest('[data-save]');
  if (s) { const box = s.closest('[data-ret]'), c = cos.find(x => x.id === s.dataset.save); s.disabled = true;
    try { await updateDoc(D('checkouts', c.id), { returned: true, inAt: Date.now(), inCond: box._c, inCharge: c.itemType === 'Battery' && box._c !== 'Missing' ? box._ch : '', inNotes: box.querySelector('[data-rn]').value.trim(), inBy: uid });
      toast(c.itemCode + (box._c === 'Missing' ? ' marked MISSING — the boss will see it' : ' back in the kit')); } catch (er) { fail(er); s.disabled = false; } }
};

// ---------- boss: foremen & people ----------
$('copyLink').onclick = async () => { const link = location.origin + location.pathname + '?join=' + encodeURIComponent((company && company.joinCode) || '');
  try { await navigator.clipboard.writeText(link); toast('Invite link copied. Text it to your foremen.'); } catch (e) { prompt('Copy this invite link:', link); } };
$('newCode').onclick = async () => { if (rmArm !== 'code') { rmArm = 'code'; $('newCode').textContent = 'Tap again: old code stops working'; setTimeout(() => { if (rmArm === 'code') { rmArm = null; $('newCode').textContent = 'New code'; } }, 4000); return; }
  rmArm = null; $('newCode').textContent = 'New code'; const old = company.joinCode, jc = code();
  try { await setDoc(doc(fs, 'joinCodes', jc), { companyId: cid, active: true, createdAt: Date.now() }); await updateDoc(doc(fs, 'companies', cid), { joinCode: jc });
    if (old) await deleteDoc(doc(fs, 'joinCodes', old)).catch(() => {}); toast('New join code: ' + jc); } catch (er) { fail(er); } };
$('crewForm').onsubmit = async e => { e.preventDefault(); const name = $('cName').value.trim(), job = $('cJob').value.trim(); if (!name || !job) return;
  if (Object.values(roster).some(r => String(r.name).toLowerCase() === name.toLowerCase())) { toast(name + ' is already on the list'); return; }
  try { await addDoc(C('roster'), { name, job, createdAt: Date.now() }); $('crewForm').reset(); toast(name + ' added. Send him the invite link.'); } catch (er) { fail(er); } };
const arm = (key, fn) => { if (rmArm !== key) { rmArm = key; renderCrew(); setTimeout(() => { if (rmArm === key) { rmArm = null; renderCrew(); } }, 4000); return false; } rmArm = null; return true; };
$('crewTable').onclick = async e => {
  const u = e.target.closest('[data-unlink]'), r = e.target.closest('[data-rm]');
  if (u) { const rid = u.dataset.unlink; if (!arm('u' + rid)) return; const fu = uidForRoster(rid);
    try { const b = writeBatch(fs); b.delete(D('claims', rid)); if (fu) b.update(D('members', fu), { rosterId: '' }); await b.commit(); toast(roster[rid].name + ' is open to be picked again'); } catch (er) { fail(er); } return; }
  if (r) { const rid = r.dataset.rm; if (!arm(rid)) return; const fu = uidForRoster(rid), nm = roster[rid].name, held = fu ? live().filter(i => holder(i) === fu).length : 0;
    try { const b = writeBatch(fs); b.delete(D('roster', rid)); if (claims[rid]) b.delete(D('claims', rid)); if (fu) b.update(D('members', fu), { rosterId: '' }); await b.commit();
      toast(nm + ' removed' + (held ? ` · ${held} tools still listed under him — reassign them on the Inventory tab` : '')); } catch (er) { fail(er); } }
};
$('peopleTable').onclick = async e => {
  const ro = e.target.closest('[data-role]'), k = e.target.closest('[data-kick]');
  if (ro) { const id = ro.dataset.role, nr = members[id].role === 'boss' ? 'foreman' : 'boss';
    try { await updateDoc(D('members', id), { role: nr }); toast(members[id].name + ' is now a ' + nr); } catch (er) { fail(er); } return; }
  if (k) { const id = k.dataset.kick; if (!arm('k' + id)) return; const m = members[id];
    try { const b = writeBatch(fs); if (m.rosterId && claims[m.rosterId] && claims[m.rosterId].uid === id) b.delete(D('claims', m.rosterId)); b.delete(D('members', id)); await b.commit(); toast(m.name + ' no longer has access'); } catch (er) { fail(er); } }
};

// ---------- boss: inventory ----------
function qtyUI() { const q = parseInt($('iQty').value) || 1, ed = !!editId;
  $('qtyWrap').hidden = ed; $('unitWrap').hidden = !ed; $('serialWrap').hidden = !ed && q > 1;
  $('qtyHint').textContent = ed ? "Change the unit number only if it doesn't match what's painted on the tool." : q > 1 ? 'Adds ' + q + ' separate units, numbered after any you already have. Add serial numbers later with Edit.' : 'Each one gets its own unit number (#1, #2, #3…). Paint or engrave that number on the tool.'; }
$('iQty').oninput = qtyUI;

// ---------- Milwaukee model # autofill ----------
let CATALOG = null, lastAuto = '';
const ckey = m => String(m || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
fetch('catalog.json').then(r => r.ok ? r.json() : null).then(j => { CATALOG = j; }).catch(() => {});
function catLookup(raw) {
  if (!CATALOG) return null; const k = ckey(raw); if (k.length < 5) return null;
  if (CATALOG[k]) return { model: CATALOG[k][0], name: CATALOG[k][1], type: CATALOG[k][2], exact: true };
  // Kit / other variant of a known tool: same 4-digit base, e.g. 2904-22 -> 2904-20
  const m = String(raw).toUpperCase().trim().match(/^(\d{4})-?(\w{2,})$/); if (!m || m[2] === '20') return null;
  const base = CATALOG[m[1] + '20']; if (!base) return null;
  const n = base[1].replace(/\s*\((Tool Only|Bare Tool)\)|\s+(Tool Only|Bare Tool)$/i, '').trim();
  return { model: m[1] + '-' + m[2], name: /kit/i.test(n) ? n : n + ' Kit', type: base[2], exact: false, from: base[0] };
}
function catSuggest(q) {
  if (!CATALOG || q.trim().length < 2) return [];
  const k = ckey(q), words = q.toLowerCase().split(/\s+/).filter(Boolean), out = [];
  for (const key in CATALOG) { const [m, n] = CATALOG[key];
    if ((k.length >= 2 && key.startsWith(k)) || words.every(w => n.toLowerCase().includes(w))) { out.push([m, n]); if (out.length >= 40) break; } }
  return out;
}
$('iCode').addEventListener('input', () => {
  const v = $('iCode').value, sug = catSuggest(v);
  $('models').innerHTML = sug.map(([m, n]) => `<option value="${esc(m)}">${esc(n)}</option>`).join('');
  const hit = catLookup(v), hint = $('autoHint');
  if (!hit) { if (lastAuto && $('iName').value === lastAuto) { $('iName').value = ''; lastAuto = ''; }
    if (!editId && !$('iName').value.trim()) $('iType').value = 'Tool';
    hint.textContent = CATALOG && ckey(v).length >= 6 ? 'Not in the Milwaukee list. Type your own description.' : ''; return; }
  if (!$('iName').value.trim() || $('iName').value === lastAuto) { $('iName').value = hit.name; lastAuto = hit.name; if (!editId) $('iType').value = hit.type; }
  hint.textContent = hit.exact ? '✓ Milwaukee ' + hit.model + ' found. Description filled in.' : 'Filled in from ' + hit.from + ' (same tool). Check the description.';
});
$('iName').addEventListener('input', () => { if ($('iName').value !== lastAuto) lastAuto = ''; });
function resetItemForm() { editId = null; lastAuto = ''; $('autoHint').textContent = ''; $('itemForm').reset(); $('iSave').textContent = 'Add item'; $('addTitle').textContent = 'Add to inventory'; $('iCancel').hidden = true; qtyUI(); }
$('iCancel').onclick = resetItemForm;
const sameModel = (i, m) => modelOf(i).toUpperCase() === m;
$('itemForm').onsubmit = async e => { e.preventDefault();
  const model = $('iCode').value.trim().toUpperCase(), name = $('iName').value.trim(); if (!model || !name) return;
  const base = { model, type: $('iType').value, name, notes: $('iNotes').value.trim() }; $('iSave').disabled = true;
  try { if (editId) { const unit = Math.max(1, parseInt($('iUnit').value) || 1);
      if (items.find(i => i.id !== editId && sameModel(i, model) && unitOf(i) === unit)) { toast(model + ' #' + unit + ' already exists. Pick another unit number.'); return; }
      await updateDoc(D('items', editId), { ...base, unit, code: model + ' #' + unit, serial: $('iSerial').value.trim() }); toast(model + ' #' + unit + ' updated');
    } else { const n = Math.min(50, Math.max(1, parseInt($('iQty').value) || 1));
      const next = items.filter(i => sameModel(i, model)).reduce((m, i) => Math.max(m, unitOf(i)), 0), b = writeBatch(fs);
      for (let k = 1; k <= n; k++) { const unit = next + k; b.set(doc(C('items')), { ...base, unit, code: model + ' #' + unit, serial: n === 1 ? $('iSerial').value.trim() : '', createdAt: Date.now() }); }
      await b.commit(); toast(n === 1 ? model + ' #' + (next + 1) + ' added' : n + ' × ' + model + ' added (#' + (next + 1) + '–#' + (next + n) + ')'); }
    resetItemForm(); } catch (er) { fail(er); } finally { $('iSave').disabled = false; } };
$('invQ').oninput = renderInv; $('hQ').oninput = renderHist;
$('invTable').onchange = async e => { const s = e.target.closest('[data-move]'); if (!s) return; const it = items.find(i => i.id === s.dataset.move);
  try { if (s.value) await setDoc(D('assign', it.id), { foreman: s.value, at: Date.now() }); else await deleteDoc(D('assign', it.id));
    toast(L(it) + ' → ' + (s.value ? fname(s.value) : 'crib')); } catch (er) { fail(er); } };
$('invTable').onclick = async e => {
  const bo = e.target.closest('[data-bco]');
  if (bo) { const it = items.find(x => x.id === bo.dataset.bco), cell = bo.closest('td'), bat = it.type === 'Battery'; bcoOpen = true;
    cell.innerHTML = `<div data-bbox style="min-width:240px"><label>Who's taking ${esc(L(it))}?</label><input data-bw list="workers" value="${esc(myMember.name || '')}"><label>Job</label><input data-bj list="jobs" placeholder="Optional"><label>Condition going out</label><div class="seg" data-bc></div>${bat ? '<label>Battery charge</label><div class="seg" data-bch></div>' : ''}<div class="row" style="margin-top:10px;gap:6px"><button class="btn" type="button" data-bsave="${esc(it.id)}">Check out</button><button class="btn sec" type="button" data-bcancel>Cancel</button></div></div>`;
    const box = cell.querySelector('[data-bbox]'); box._c = 'Good'; box._ch = 'Full';
    seg(box.querySelector('[data-bc]'), CONDS, 'Good', v => box._c = v); if (bat) seg(box.querySelector('[data-bch]'), CHARGES, 'Full', v => box._ch = v);
    box.querySelector('[data-bw]').focus(); return; }
  if (e.target.closest('[data-bcancel]')) { bcoOpen = false; renderInv(); return; }
  const bs = e.target.closest('[data-bsave]');
  if (bs) { const it = items.find(x => x.id === bs.dataset.bsave), box = bs.closest('[data-bbox]'), worker = box.querySelector('[data-bw]').value.trim();
    if (!worker) { toast('Enter who is taking it'); return; }
    if (status(it).k !== 'crib') { toast(L(it) + ' is no longer in the crib'); bcoOpen = false; renderInv(); return; }
    bs.disabled = true;
    try { await addDoc(C('checkouts'), { itemId: it.id, itemCode: L(it), itemName: it.name, itemType: it.type, worker, foreman: uid, jobsite: box.querySelector('[data-bj]').value.trim(),
        outAt: Date.now(), outCond: box._c, outCharge: it.type === 'Battery' ? box._ch : '', outNotes: '', outBy: uid, returned: false });
      toast(L(it) + ' checked out to ' + worker); bcoOpen = false; renderInv(); } catch (er) { fail(er); bs.disabled = false; } return; }
  const ed = e.target.closest('[data-edit]'), rt = e.target.closest('[data-retire]'), fd = e.target.closest('[data-found]');
  if (ed) { const i = items.find(x => x.id === ed.dataset.edit); editId = i.id; $('iCode').value = modelOf(i); $('iType').value = i.type; $('iName').value = i.name; $('iUnit').value = unitOf(i); $('iSerial').value = i.serial || ''; $('iNotes').value = i.notes || '';
    $('iSave').textContent = 'Save changes'; $('addTitle').textContent = 'Edit ' + L(i); $('iCancel').hidden = false; qtyUI(); $('addCard').scrollIntoView({ behavior: 'smooth' }); return; }
  try { if (rt) { const i = items.find(x => x.id === rt.dataset.retire); await updateDoc(D('items', i.id), { retired: !i.retired }); toast(L(i) + (i.retired ? ' restored' : ' retired')); }
    if (fd) { await updateDoc(D('items', fd.dataset.found), { foundAt: Date.now() }); toast('Marked found'); } } catch (er) { fail(er); } };

qtyUI();
setInterval(() => { if (!$('v-out').hidden) $('stamp').textContent = 'Job: ' + (fjob(uid) || '—') + ' · time stamp ' + fmt(Date.now()) + ' (automatic)'; }, 30000);
