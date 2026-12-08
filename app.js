const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sb = supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
let profile = null, run = null, tick = null, A = null, hist = [];

function view(id){ $$('main>section').forEach(s => s.hidden = s.id !== id); $('#warn').hidden = true; window.scrollTo(0,0); }
function toast(m, bad){ const t = $('#toast'); t.textContent = m; t.className = bad ? 'bad' : ''; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 6000); }
const ok = ({data, error}) => { if (error) throw error; return data; };
const guard = async fn => { try { return await fn(); } catch (e) { toast(e.message || String(e), true); } };
const pct = v => (v == null ? '-' : Number(v) + '%');
const fmt = s => String(Math.floor(s/60)).padStart(2,'0') + ':' + String(s%60).padStart(2,'0');
const tbl = (heads, rows) => `<div class="tw"><table><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr>${rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${heads.length}" class="meta">Nothing here yet.</td></tr>`}</table></div>`;

/* ---------- Authentication ---------- */
sb.auth.onAuthStateChange((_e, s) => setTimeout(() => boot(s), 0));
async function boot(s){
  if (!s) { profile = null; stopTimer(); $('#nav').hidden = true; return view('v-auth'); }
  if (profile && profile.id === s.user.id) return;
  const data = await guard(async () => ok(await sb.from('profiles').select('*').eq('id', s.user.id).single()));
  if (!data) return;
  profile = data; $('#nav').hidden = false; $('#who').textContent = profile.full_name;
  $('#adminBtn').hidden = profile.role !== 'admin'; home();
}
$('#login').onsubmit = e => { e.preventDefault(); const f = new FormData(e.target);
  guard(async () => { const { error } = await sb.auth.signInWithPassword({ email: f.get('email'), password: f.get('password') }); if (error) throw error; }); };
$('#reg').onsubmit = e => { e.preventDefault(); const f = new FormData(e.target);
  guard(async () => { const { data, error } = await sb.auth.signUp({ email: f.get('email'), password: f.get('password'), options: { data: { full_name: f.get('name') } } });
    if (error) throw error; if (!data.session) toast('Account created. Check your email to confirm, then log in.'); }); };
$('#out').onclick = () => sb.auth.signOut();
$('#homeBtn').onclick = () => home();
$('#adminBtn').onclick = () => admin('overview');

/* ---------- Student portal ---------- */
async function home(){
  if (run && !run.done) return toast('Finish your current quiz first.', true);
  view('v-home');
  await guard(async () => {
    const as = ok(await sb.from('assignments').select('assessment:assessments(*)').eq('student_id', profile.id));
    hist = ok(await sb.from('attempts').select('*,assessment:assessments(title)').eq('student_id', profile.id).not('submitted_at','is',null).order('submitted_at',{ascending:false}));
    const list = as.map(x => x.assessment).filter(a => a && a.active);
    $('#assigned').innerHTML = list.map(a => `<div class="card"><h3>${esc(a.title)}</h3><p class="meta">${esc(a.subject)} · ${a.question_count} questions · ${a.time_limit_min} min · pass ${a.pass_mark}%</p><p>${esc(a.description||'')}</p><button data-act="start" data-id="${a.id}">Start assessment</button></div>`).join('') || '<p class="meta">No assessments assigned yet.</p>';
    $('#history').innerHTML = tbl(['Date','Assessment','Score','Result',''], hist.map(h => [new Date(h.submitted_at).toLocaleString(), esc(h.assessment?.title), `${h.score}/${h.total} (${pct(h.percent)})`, `<span class="pill ${h.passed?'pass':'fail'}">${h.passed?'Passed':'Not passed'}</span>`,
      `<button class="ghost sm" data-act="review" data-id="${h.id}">Review</button> ${h.passed?`<button class="sm" data-act="cert" data-id="${h.id}">Certificate</button>`:''}`]));
  });
}

async function startQuiz(id){
  const d = await guard(async () => ok(await sb.rpc('start_attempt', { p_assessment: id })));
  if (!d) return;
  run = { id: d.attempt_id, qs: d.questions, ans: {}, i: 0, limit: d.time_limit_min, end: Date.now() + d.time_limit_min * 60000, warned: false, done: false };
  view('v-quiz'); drawQ(); clock(); tick = setInterval(clock, 500);
}
function stopTimer(){ if (tick) { clearInterval(tick); tick = null; } }
function clock(){
  const left = Math.max(0, Math.ceil((run.end - Date.now()) / 1000));
  $('#timer').textContent = fmt(left); $('#timer').classList.toggle('warn', left <= 300);
  if (run.limit > 5 && left <= 300 && left > 0 && !run.warned) { run.warned = true; $('#warn').hidden = false; setTimeout(() => $('#warn').hidden = true, 10000); }
  if (left === 0) finish(true);
}
function drawQ(){
  const q = run.qs[run.i], a = run.ans[q.id], n = run.qs.length;
  $('#prog').textContent = `Question ${run.i+1} of ${n}`; $('#fill').style.width = ((run.i+1)/n*100) + '%'; $('#qtext').textContent = q.text;
  $('#opts').innerHTML = q.options.map((t,i) => `<label class="opt${a===i?' sel':''}"><input type="radio" name="o" value="${i}"${a===i?' checked':''}><span>${esc(t)}</span></label>`).join('');
  $$('input[name=o]').forEach(r => r.onchange = () => { run.ans[q.id] = +r.value; drawQ(); });
  $('#prev').disabled = run.i === 0; $('#next').textContent = run.i === n-1 ? 'Submit quiz' : 'Next question'; $('#next').disabled = a == null;
}
$('#prev').onclick = () => { run.i--; drawQ(); };
$('#next').onclick = () => {
  if (run.i < run.qs.length - 1) { run.i++; return drawQ(); }
  const left = run.qs.length - Object.keys(run.ans).length;
  if (left && !confirm(`${left} question(s) unanswered. Submit anyway?`)) return;
  finish(false);
};
async function finish(auto){
  if (run.done) return; run.done = true; stopTimer();
  const d = await guard(async () => ok(await sb.rpc('submit_attempt', { p_attempt: run.id, p_answers: run.ans })));
  if (!d) { run.done = false; return; }
  showResult(d, run.id, auto);
}

function showResult(d, id, auto){
  const letters = 'ABCD';
  $('#v-result').innerHTML = `<div class="card"><p class="meta">${esc(d.title)}</p>${auto?'<p><strong>Time is up. Your test was ended and graded automatically.</strong></p>':''}
    <div class="score">${d.score} / ${d.total}</div><p>${pct(d.percent)} (pass mark ${d.pass_mark}%) · <span class="pill ${d.passed?'pass':'fail'}">${d.passed?'Passed':'Not passed'}</span></p>
    <p>${d.passed?'Congratulations! You can download your certificate.':'You did not reach the pass mark. Review the explanations and try again; you will get a new random set of questions.'}</p>
    <div class="actions">${d.passed?`<button data-act="cert" data-id="${id}">Download certificate</button>`:''}<button class="ghost" data-act="home">Back to my assessments</button></div></div>
    <h2>Review</h2>` + d.review.map((q,i) => `<div class="card rev"><div class="meta">Question ${i+1} · ${q.chosen===q.correct_index?'Correct, 1 point':(q.chosen==null?'Not answered, 0 points':'Incorrect, 0 points')}</div><h3>${esc(q.text)}</h3>` +
      q.options.map((t,j) => { const c = j===q.correct_index?'right':(j===q.chosen?'wrong':''), tag = j===q.correct_index?(j===q.chosen?'Your answer · Correct':'Correct answer'):(j===q.chosen?'Your answer':'');
        return `<div class="opt ${c}"><span>${letters[j]}. ${esc(t)}</span>${tag?`<span class="tag">${tag}</span>`:''}</div>`; }).join('') +
      `<div class="expl"><strong>Explanation:</strong> ${esc(q.explanation)}</div></div>`).join('');
  view('v-result');
}

/* ---------- Certificate (PDF) ---------- */
async function certificate(id){
  const d = await guard(async () => ok(await sb.rpc('get_review', { p_attempt: id })));
  if (!d || !d.passed) return;
  const p = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' }), c = 148.5, t = (s, y, size, style) => { p.setFont('times', style); p.setFontSize(size); p.text(s, c, y, { align: 'center' }); };
  p.setDrawColor(31,79,216); p.setLineWidth(2); p.rect(8,8,281,194); p.setLineWidth(.4); p.rect(13,13,271,184);
  t(CONFIG.ORG_NAME, 34, 16, 'normal'); t('Certificate of Achievement', 55, 38, 'bold'); t('This certifies that', 78, 16, 'normal');
  t(profile.full_name, 100, 34, 'bolditalic'); t('has successfully passed the assessment', 118, 16, 'normal');
  t(d.title, 134, 24, 'bold'); t(`Score: ${d.score}/${d.total} (${Number(d.percent)}%)`, 150, 14, 'normal');
  t('Date: ' + new Date(d.submitted_at).toLocaleDateString(), 162, 14, 'normal'); t('Certificate ID: ' + id, 188, 9, 'normal');
  p.save(`Certificate - ${d.title}.pdf`);
}

/* ---------- Administrator dashboard ---------- */
const summ = l => { const st = new Set(l.map(a => a.student_id)); return { n: l.length, students: st.size, avg: l.length ? +(l.reduce((s,a)=>s+Number(a.percent),0)/l.length).toFixed(1) : 0, rate: l.length ? +(l.filter(a=>a.passed).length/l.length*100).toFixed(1) : 0 }; };
async function loadA(){
  A = { profiles: ok(await sb.from('profiles').select('*').order('created_at',{ascending:false})),
        attempts: ok(await sb.from('attempts').select('*,profile:profiles(full_name,email),assessment:assessments(title)').not('submitted_at','is',null).order('submitted_at',{ascending:false}).limit(5000)),
        assessments: ok(await sb.from('assessments').select('*,questions(count)').order('created_at')) };
  A.students = A.profiles.filter(p => p.role === 'student');
}
async function admin(tab){
  if (profile.role !== 'admin') return;
  view('v-admin'); $$('#atabs button').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
  await guard(async () => {
    await loadA(); const T = summ(A.attempts), P = $('#apanel');
    if (tab === 'overview') P.innerHTML = `<div class="stats"><div class="stat"><b>${A.students.length}</b>Students</div><div class="stat"><b>${T.n}</b>Attempts</div><div class="stat"><b>${T.avg}%</b>Average score</div><div class="stat"><b>${T.rate}%</b>Pass rate</div></div>
      <div class="actions"><button data-act="export">Export to Excel</button></div><h2>Performance by assessment</h2>` +
      tbl(['Assessment','Attempts','Students','Avg score','Pass rate'], A.assessments.map(a => { const s = summ(A.attempts.filter(x => x.assessment_id === a.id)); return [esc(a.title), s.n, s.students, s.avg+'%', s.rate+'%']; }));
    if (tab === 'students') P.innerHTML = tbl(['Name','Email','Attempts','Best score','Passed','Registered'], A.students.map(s => { const l = A.attempts.filter(a => a.student_id === s.id); return [esc(s.full_name), esc(s.email), l.length, l.length ? Math.max(...l.map(a=>Number(a.percent)))+'%' : '-', l.filter(a=>a.passed).length, new Date(s.created_at).toLocaleDateString()]; }));
    if (tab === 'attempts') P.innerHTML = tbl(['Submitted','Student','Assessment','Score','%','Result'], A.attempts.map(a => [new Date(a.submitted_at).toLocaleString(), esc(a.profile?.full_name), esc(a.assessment?.title), `${a.score}/${a.total}`, pct(a.percent), a.passed?'Pass':'Fail']));
    if (tab === 'assessments') {
      const o = A.assessments.map(a => `<option value="${a.id}">${esc(a.title)}</option>`).join('');
      P.innerHTML = tbl(['Title','Subject','Questions in bank','Per attempt','Minutes','Pass %','Status',''], A.assessments.map(a => [esc(a.title), esc(a.subject), a.questions[0].count, a.question_count, a.time_limit_min, a.pass_mark, a.active?'Active':'Hidden',
        `<button class="sm ghost" data-act="assignall" data-id="${a.id}">Assign to all students</button> <button class="sm ghost" data-act="toggle" data-id="${a.id}" data-v="${a.active}">${a.active?'Hide':'Activate'}</button>`])) +
      `<details open><summary>Create assessment</summary><form id="fAss"><div class="row"><label>Title<input name="title" required></label><label>Subject<select name="subject">${['Excel','SQL','Python','Tableau','Power BI','Other'].map(s=>`<option>${s}</option>`).join('')}</select></label></div>
        <label>Description<input name="description"></label><div class="row"><label>Pass mark %<input type="number" name="pass_mark" value="70" min="1" max="100"></label><label>Minutes<input type="number" name="time" value="15" min="1"></label><label>Questions per attempt<input type="number" name="count" value="15" min="1"></label></div>
        <label><input type="checkbox" name="assign" checked style="display:inline;width:auto"> Assign to all current students</label><button class="primary">Create</button></form></details>
      <details><summary>Add a question</summary><form id="fQ"><label>Assessment<select name="aid">${o}</select></label><label>Question<textarea name="text" required></textarea></label>
        ${[1,2,3,4].map(n=>`<label>Option ${'ABCD'[n-1]}<input name="o${n}" required></label>`).join('')}<label>Correct option<select name="c"><option value="0">A</option><option value="1">B</option><option value="2">C</option><option value="3">D</option></select></label><label>Explanation<textarea name="expl" required></textarea></label><button class="primary">Add question</button></form></details>
      <details><summary>Bulk import questions</summary><form id="fImp"><label>Assessment<select name="aid">${o}</select></label>
        <label>One question per line: question | A | B | C | D | correct (1-4) | explanation<textarea name="rows" rows="8" required placeholder="What does VLOOKUP do?|Looks up a value in the first column|Sorts data|Adds numbers|Creates charts|1|VLOOKUP searches the first column of a range and returns a value from the same row."></textarea></label><button class="primary">Import</button></form></details>`;
    }
  });
}
const reload = tab => admin(tab);
const forms = {
  fAss: async f => { const a = ok(await sb.from('assessments').insert({ title: f.get('title'), subject: f.get('subject'), description: f.get('description'), pass_mark: +f.get('pass_mark'), time_limit_min: +f.get('time'), question_count: +f.get('count') }).select().single());
    if (f.get('assign')) await assign(a.id); toast('Assessment created. Now add questions.'); reload('assessments'); },
  fQ: async f => { ok(await sb.from('questions').insert({ assessment_id: f.get('aid'), text: f.get('text'), options: [1,2,3,4].map(n => f.get('o'+n)), correct_index: +f.get('c'), explanation: f.get('expl') })); toast('Question added.'); reload('assessments'); },
  fImp: async f => { const rows = f.get('rows').split('\n').map(l => l.trim()).filter(Boolean).map((l,i) => { const p = l.split('|').map(s => s.trim());
      if (p.length < 7 || !(+p[5] >= 1 && +p[5] <= 4)) throw new Error(`Line ${i+1}: expected 7 parts with a correct option of 1-4.`);
      return { assessment_id: f.get('aid'), text: p[0], options: p.slice(1,5), correct_index: +p[5]-1, explanation: p.slice(6).join('|') }; });
    ok(await sb.from('questions').insert(rows)); toast(rows.length + ' questions imported.'); reload('assessments'); }
};
document.addEventListener('submit', e => { if (forms[e.target.id]) { e.preventDefault(); const f = new FormData(e.target); guard(() => forms[e.target.id](f)); } });
async function assign(aid){ const rows = A.students.map(s => ({ student_id: s.id, assessment_id: aid })); if (rows.length) ok(await sb.from('assignments').upsert(rows, { onConflict: 'student_id,assessment_id' })); }

/* ---------- Excel export ---------- */
function exportXlsx(){
  const wb = XLSX.utils.book_new(), add = (rows, name) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), name);
  add(A.attempts.map(a => ({ Student: a.profile?.full_name, Email: a.profile?.email, Assessment: a.assessment?.title, Score: a.score, Total: a.total, Percent: Number(a.percent), Result: a.passed ? 'Pass' : 'Fail', Submitted: new Date(a.submitted_at).toLocaleString() })), 'Results');
  add(A.assessments.map(a => { const s = summ(A.attempts.filter(x => x.assessment_id === a.id)); return { Assessment: a.title, Attempts: s.n, Students: s.students, 'Average %': s.avg, 'Pass rate %': s.rate }; }), 'Cohort performance');
  add(A.students.map(s => { const l = A.attempts.filter(a => a.student_id === s.id); return { Name: s.full_name, Email: s.email, Attempts: l.length, 'Best %': l.length ? Math.max(...l.map(a => Number(a.percent))) : '', Passed: l.filter(a => a.passed).length }; }), 'Students');
  XLSX.writeFile(wb, 'assessment-report-' + new Date().toISOString().slice(0,10) + '.xlsx');
}

/* ---------- Click router ---------- */
const acts = {
  authtab: d => { $$('.tabs [data-act=authtab]').forEach(b => b.classList.toggle('on', b.dataset.t === d.t)); $('#login').hidden = d.t !== 'login'; $('#reg').hidden = d.t !== 'reg'; },
  start: d => startQuiz(d.id), home: () => home(), cert: d => certificate(d.id),
  review: async d => { const r = await guard(async () => ok(await sb.rpc('get_review', { p_attempt: d.id }))); if (r) showResult(r, d.id, false); },
  admin: d => admin(d.t), export: exportXlsx,
  assignall: d => guard(async () => { await assign(d.id); toast('Assigned to all students.'); }),
  toggle: d => guard(async () => { ok(await sb.from('assessments').update({ active: d.v !== 'true' }).eq('id', d.id)); reload('assessments'); })
};
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b && acts[b.dataset.act]) acts[b.dataset.act](b.dataset); });
