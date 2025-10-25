/* script.js — AI Study Planner (frontend-only)
   Core: localStorage persistence, timetable generator, to-do, notes, exams, youtube search stub, AI chat fallback.
   IMPORTANT: To use OpenAI, add a secure backend proxy that accepts requests and stores your server-side key.
*/

(() => {
  // ---------- Configuration ----------
  // Optional: You can put a YouTube API key here to enable real search (client key works but mind quota/CORS).
  const YT_API_KEY = ""; // <-- put your YouTube Data API v3 key here (optional)
  // If you have an OpenAI backend proxy, set its URL here. Keep your OpenAI key on the server only.
  const OPENAI_PROXY = ""; // e.g., "https://your-server.com/api/openai-chat"

  // ---------- Utilities ----------
  const $ = (id) => document.getElementById(id);
  const qs = (s, el = document) => el.querySelector(s);
  const qsa = (s, el = document) => Array.from(el.querySelectorAll(s));
  const todayISO = () => (new Date()).toISOString().slice(0,10);

  // Storage keys
  const S = {
    TODO: "sp_todo_v1",
    NOTES: "sp_notes_v1",
    EXAMS: "sp_exams_v1",
    TT: "sp_tt_v1"
  };

  // ---------- App state ----------
  let state = {
    todos: [],
    notes: [],
    exams: [],
    timetable: {} // { Mon: [ {subject,hours} ], ... }
  };

  // ---------- Load/save ----------
  function loadState(){
    try {
      state.todos = JSON.parse(localStorage.getItem(S.TODO)) || [];
      state.notes = JSON.parse(localStorage.getItem(S.NOTES)) || [];
      state.exams = JSON.parse(localStorage.getItem(S.EXAMS)) || [];
      state.timetable = JSON.parse(localStorage.getItem(S.TT)) || {};
    } catch(e){ console.error("Load error", e); }
  }
  function saveState(){
    localStorage.setItem(S.TODO, JSON.stringify(state.todos));
    localStorage.setItem(S.NOTES, JSON.stringify(state.notes));
    localStorage.setItem(S.EXAMS, JSON.stringify(state.exams));
    localStorage.setItem(S.TT, JSON.stringify(state.timetable));
    renderAll();
  }

  // ---------- Routing (simple) ----------
  const pages = {
    dashboard: $("dashboard"),
    timetable: $("timetable"),
    todo: $("todo"),
    notes: $("notes"),
    exams: $("exams"),
    videos: $("videos"),
    ai: $("ai")
  };
  function showPage(name){
    Object.keys(pages).forEach(k => pages[k].classList.add('hidden'));
    pages[name].classList.remove('hidden');
    qsa('.nav-btn').forEach(b => b.classList.remove('active'));
    const btnMap = {
      dashboard: 'dashboardBtn',
      timetable: 'timetableBtn',
      todo: 'todoBtn',
      notes: 'notesBtn',
      exams: 'examsBtn',
      videos: 'videosBtn',
      ai: 'aiBtn'
    };
    $(btnMap[name])?.classList.add('active');
  }

  // ---------- Dashboard render ----------
  function renderDashboard(){
    // Today's plan (very simple: today's timetable items)
    const todayPlanEl = $("todayPlan");
    todayPlanEl.innerHTML = "";
    const today = new Date().toLocaleString('en-US', {weekday:'short'});
    const items = state.timetable[today] || [];
    if(items.length === 0) {
      todayPlanEl.innerHTML = `<li class="muted">No sessions set for ${today} — generate a timetable.</li>`;
    } else {
      items.forEach(it => {
        const li = document.createElement('li'); li.textContent = `${it.start || ''} ${it.subject} — ${it.duration || '1h'}`;
        todayPlanEl.appendChild(li);
      });
    }

    // stats
    $("statDone").textContent = state.todos.filter(t => t.done).length;
    $("statNotes").textContent = state.notes.length;
    $("statExams").textContent = state.exams.filter(e=> new Date(e.date) >= new Date()).length;

    // upcoming exams
    const upEx = $("upcomingExams"); upEx.innerHTML = "";
    const upcoming = state.exams.slice().sort((a,b)=> new Date(a.date)-new Date(b.date)).slice(0,5);
    if(upcoming.length===0) upEx.innerHTML = `<li class="muted">No exams scheduled</li>`;
    upcoming.forEach(ex=>{
      const li = document.createElement('li');
      li.innerHTML = `<strong>${ex.title}</strong> <div class="muted">${ex.date} • ${ex.subject||'—'}</div>`;
      upEx.appendChild(li);
    });

    const recNotes = $("recentNotes"); recNotes.innerHTML = "";
    state.notes.slice().reverse().slice(0,5).forEach(n => {
      const li = document.createElement('li');
      li.innerHTML = `<strong>${n.title||'Untitled'}</strong><div class="muted">${(n.body||'').slice(0,80)}${(n.body||'').length>80?'...':''}</div>`;
      recNotes.appendChild(li);
    });
  }

  // ---------- Timetable generator ----------
  function parseSubjects(text){
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const arr = [];
    for(const l of lines){
      const parts = l.split(':').map(s=>s.trim());
      const name = parts[0];
      const hours = Math.max( Number(parts[1]||1), 1 );
      arr.push({subject:name, hours});
    }
    return arr;
  }

  function generateTimetable(subjects, days, dailyHours){
    // Simple distribution: Convert weekly hours to session chunks (1h) and place across selected days balance
    const dayNames = days;
    const slots = {}; dayNames.forEach(d => slots[d] = []);
    let queue = [];
    subjects.forEach(s => {
      for(let i=0;i<s.hours;i++) queue.push({subject:s.subject});
    });
    // Distribute round-robin across days but check daily limit:
    const dayCapacity = {};
    dayNames.forEach(d=> dayCapacity[d] = dailyHours);
    let i = 0;
    while(queue.length){
      const day = dayNames[i % dayNames.length];
      if(dayCapacity[day] > 0){
        const task = queue.shift();
        slots[day].push({subject: task.subject, duration: '1h', start: null});
        dayCapacity[day]--;
      } else {
        // skip to next day
        i++;
        // If all days full but queue remains, append to last day (overflow)
        const allFull = dayNames.every(d=> dayCapacity[d] <= 0);
        if(allFull){
          slots[dayNames[0]].push({subject: queue.shift().subject, duration:'1h', start:null});
        }
      }
      i++;
      // safety break
      if(i>10000) break;
    }
    return slots;
  }

  function renderTimetableGrid(tt){
    const grid = $("ttGrid"); grid.innerHTML = "";
    const days = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
    days.forEach(d=>{
      const div = document.createElement('div'); div.className = 'day';
      div.innerHTML = `<h4>${d}</h4>`;
      const items = tt[d] || [];
      if(items.length===0) div.innerHTML += `<div class="muted">No sessions</div>`;
      items.forEach(it=>{
        const node = document.createElement('div'); node.className = 'tt-item';
        node.textContent = `${it.subject} • ${it.duration}`;
        div.appendChild(node);
      });
      grid.appendChild(div);
    });
  }

  // ---------- To-Do ----------
  function renderTodo(){
    const ul = $("todoList"); ul.innerHTML = "";
    if(state.todos.length===0) { ul.innerHTML = `<li class="muted">No tasks yet</li>`; return; }
    state.todos.forEach(t=>{
      const li = document.createElement('li');
      li.innerHTML = `
        <div class="left">
          <input type="checkbox" ${t.done?'checked':''} data-id="${t.id}" class="todo-check"/>
          <div>
            <div style="font-weight:600">${t.text}</div>
            <div class="muted small">${t.priority.toUpperCase()}</div>
          </div>
        </div>
        <div class="todo-actions">
          <button data-id="${t.id}" class="edit">Edit</button>
          <button data-id="${t.id}" class="del">Delete</button>
        </div>
      `;
      ul.appendChild(li);
    });
  }

  // ---------- Notes ----------
  let activeNoteId = null;
  function renderNotesList(){
    const ul = $("notesList"); ul.innerHTML = "";
    if(state.notes.length===0) { ul.innerHTML = `<li class="muted">No notes yet</li>`; return; }
    state.notes.slice().reverse().forEach(n=>{
      const li = document.createElement('li');
      li.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center">
        <div>
          <strong>${n.title||'Untitled'}</strong><div class="muted small">${(n.body||'').slice(0,80)}</div>
        </div>
        <div>
          <button data-id="${n.id}" class="openNote">Open</button>
        </div>
      </div>`;
      ul.appendChild(li);
    });
  }

  function openNote(id){
    const note = state.notes.find(n=> n.id === id);
    activeNoteId = id;
    $("noteTitle").value = note.title;
    $("noteBody").value = note.body;
  }

  function saveNote(){
    const title = $("noteTitle").value.trim();
    const body = $("noteBody").value.trim();
    if(activeNoteId){
      const note = state.notes.find(n=> n.id === activeNoteId);
      note.title = title; note.body = body; note.updated = new Date().toISOString();
    } else {
      const id = 'n_' + Date.now();
      state.notes.push({id,title,body,created: new Date().toISOString(), updated: new Date().toISOString()});
      activeNoteId = id;
    }
    saveState();
  }

  function deleteNote(){
    if(!activeNoteId) return alert('Open a note first');
    state.notes = state.notes.filter(n=> n.id !== activeNoteId);
    activeNoteId = null;
    $("noteTitle").value = ""; $("noteBody").value = "";
    saveState();
  }

  // Simple summarizer: picks sentences containing keywords or the first 2 sentences fallback
  function summarizeText(text){
    if(!text) return '';
    const sents = text.match(/[^\.!\?]+[\.!\?]+/g) || [text];
    const keywords = ['important','because','therefore','note','exam','definition','formula','example','use'];
    let hits = sents.filter(s => keywords.some(k => s.toLowerCase().includes(k)));
    if(hits.length === 0) hits = sents.slice(0, Math.min(3, sents.length));
    return hits.join(' ').trim();
  }

  // ---------- Exams ----------
  function renderExams(){
    const ul = $("examList"); ul.innerHTML = "";
    if(state.exams.length===0){ ul.innerHTML = `<li class="muted">No exams scheduled</li>`; return;}
    const sorted = state.exams.slice().sort((a,b)=> new Date(a.date) - new Date(b.date));
    sorted.forEach(ex=>{
      const diff = Math.max(0, Math.ceil((new Date(ex.date) - new Date()) / (1000*60*60*24)));
      const li = document.createElement('li');
      li.innerHTML = `<div>
          <strong>${ex.title}</strong>
          <div class="muted">${ex.date} • ${ex.subject||'—'}</div>
        </div>
        <div style="text-align:right">
          <div><strong>${diff}d</strong></div>
          <div style="margin-top:8px">
            <button data-id="${ex.id}" class="delExam">Delete</button>
          </div>
        </div>`;
      ul.appendChild(li);
    });
  }

  // ---------- Videos (YouTube) ----------
  async function searchYouTube(query){
    if(!YT_API_KEY) {
      // fallback: show helpful message and no results
      const info = document.createElement('div');
      info.className = 'muted';
      info.textContent = 'YouTube API key not set in script.js — add your API key to use live search.';
      return {items: [], info};
    }
    const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=9&q=${encodeURIComponent(query)}&key=${YT_API_KEY}`;
    const res = await fetch(url);
    if(!res.ok) throw new Error('YT fetch failed ' + res.status);
    const data = await res.json();
    return data;
  }

  function renderVideoResults(data, infoNode){
    const cont = $("videoResults");
    cont.innerHTML = "";
    if(infoNode) cont.appendChild(infoNode);
    if(!data || !data.items || data.items.length===0) { cont.innerHTML += `<div class="muted">No videos found</div>`; return; }
    data.items.forEach(it=>{
      const vidId = it.id.videoId;
      const card = document.createElement('div'); card.className = 'video-card';
      card.innerHTML = `<img src="${it.snippet.thumbnails.medium.url}" alt="${it.snippet.title}"/>
        <div style="font-weight:600">${it.snippet.title}</div>
        <div class="muted small">${it.snippet.channelTitle}</div>
        <div style="margin-top:8px"><a target="_blank" href="https://www.youtube.com/watch?v=${vidId}">Open on YouTube</a></div>
      `;
      cont.appendChild(card);
    });
  }

  // ---------- AI Chat (fallback + proxy stub) ----------
  async function handleAIQuestion(q){
    appendChat('user', q);
    appendChat('ai', 'Thinking...');

    // If proxy URL provided use it
    if(OPENAI_PROXY){
      try {
        const resp = await callOpenAIProxy(q);
        replaceLastAiMessage(resp);
      } catch(e){
        replaceLastAiMessage("Error contacting AI proxy: " + e.message);
      }
    } else {
      // fallback simple rule-based helper + web-like answers
      setTimeout(()=>{
        const answer = aiFallbackAnswer(q);
        replaceLastAiMessage(answer);
      }, 700 + Math.random()*600);
    }
  }

  function appendChat(who, text){
    const box = $("chatBox");
    const el = document.createElement('div'); el.className = "chat-msg " + (who==='user' ? 'user' : 'ai');
    el.innerHTML = `<div style="white-space:pre-wrap">${escapeHtml(text)}</div>`;
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
  }
  function replaceLastAiMessage(text){
    const box = $("chatBox");
    const msgs = box.querySelectorAll('.chat-msg.ai');
    if(msgs.length===0) { appendChat('ai', text); return; }
    msgs[msgs.length-1].innerHTML = `<div style="white-space:pre-wrap">${escapeHtml(text)}</div>`;
  }

  function escapeHtml(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  function aiFallbackAnswer(q){
    const lq = q.toLowerCase();
    if(lq.includes('newton')) return 'Newton’s Third Law: For every action there is an equal and opposite reaction. Example: when you jump off a canoe, the canoe moves backward.';
    if(lq.includes('pyt') || lq.includes('python')) return 'Python: It\'s a programming language. Use print("hello") to display text. For functions use def name():';
    if(lq.includes('photosynthesis')) return 'Photosynthesis: plants convert CO2 and water into glucose using sunlight; chlorophyll plays a key role.';
    // fallback generic
    return 'Good question — here is a quick tip: break the problem into smaller subquestions, search for keywords in your notes, and try a short worked example. (To enable advanced AI answers, set up your OpenAI proxy in script.js)';
  }

  async function callOpenAIProxy(question){
    // expected: POST {message: question} -> { reply: "..." }
    const res = await fetch(OPENAI_PROXY, {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({message: question})
    });
    if(!res.ok) throw new Error('Proxy error ' + res.status);
    const data = await res.json();
    return data.reply || JSON.stringify(data);
  }

  // ---------- Notifications ----------
  function enableNotifications(){
    if(!("Notification" in window)){ alert("Notifications not supported"); return; }
    Notification.requestPermission().then(p => {
      if(p === 'granted') alert('Notifications enabled');
      else alert('Notification permission: ' + p);
    });
  }
  function scheduleNotification(title, body, whenMs){
    if(Notification.permission !== 'granted') return;
    const delay = whenMs - Date.now();
    if(delay <= 0) new Notification(title, {body});
    else setTimeout(()=> new Notification(title, {body}), delay);
  }

  // ---------- Helpers ----------
  function uid(prefix='id'){ return prefix + '_' + Math.random().toString(36).slice(2,9); }

  // ---------- Render everything ----------
  function renderAll(){
    renderDashboard();
    renderTimetableGrid(state.timetable);
    renderTodo();
    renderNotesList();
    renderExams();
  }

  // ---------- Event wiring ----------
  function setupEvents(){
    // routing
    $("dashboardBtn").onclick = ()=> showPage('dashboard');
    $("timetableBtn").onclick = ()=> showPage('timetable');
    $("todoBtn").onclick = ()=> showPage('todo');
    $("notesBtn").onclick = ()=> showPage('notes');
    $("examsBtn").onclick = ()=> showPage('exams');
    $("videosBtn").onclick = ()=> showPage('videos');
    $("aiBtn").onclick = ()=> showPage('ai');

    // Notification
    $("notifyPermission").onclick = enableNotifications;

    // clear all
    $("clearAll").onclick = ()=> {
      if(confirm('Clear all data?')) {
        localStorage.clear();
        loadState(); saveState();
      }
    };

    // quick actions
    $("quickAddTask").onclick = ()=> { showPage('todo'); $("todoText").focus(); };
    $("quickAddNote").onclick = ()=> { showPage('notes'); $("createNote").click(); };
    $("quickGenerateTT").onclick = ()=> { showPage('timetable'); $("subjectsInput").focus(); };

    // Timetable form
    $("ttForm").onsubmit = (e) => {
      e.preventDefault();
      const subjText = $("subjectsInput").value;
      const subs = parseSubjects(subjText);
      const checked = qsa('#ttForm .days input:checked').map(i=> i.value);
      if(checked.length < 3) return alert('Select at least 3 study days.');
      const dailyH = Number($("dailyHours").value) || 3;
      const tt = generateTimetable(subs, checked, dailyH);
      state.timetable = tt;
      saveState();
      showPage('timetable');
    };
    $("exportTt").onclick = ()=> {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(state.timetable, null,2)],{type:'application/json'}));
      a.download = 'timetable.json'; a.click();
    }

    // To-do add
    $("todoForm").onsubmit = (e) => {
      e.preventDefault();
      const text = $("todoText").value.trim(); if(!text) return;
      const pr = $("todoPriority").value;
      const newTask = { id: uid('t'), text, priority: pr, done:false, created: new Date().toISOString() };
      state.todos.push(newTask);
      $("todoText").value = '';
      saveState();
    };
    // To-do actions (delegation)
    $("todoList").addEventListener('click', (e) => {
      const id = e.target.dataset.id;
      if(!id) return;
      if(e.target.classList.contains('del')){
        state.todos = state.todos.filter(t => t.id !== id); saveState();
      }
      if(e.target.classList.contains('edit')){
        const t = state.todos.find(x=> x.id===id);
        const newText = prompt('Edit task', t.text);
        if(newText !== null){ t.text = newText; saveState(); }
      }
      if(e.target.classList.contains('todo-check')){}
    });
    // Checkboxes need separate listener
    $("todoList").addEventListener('change', (e) => {
      if(e.target.classList.contains('todo-check')){
        const id = e.target.dataset.id;
        const t = state.todos.find(x=> x.id === id);
        if(t) { t.done = e.target.checked; saveState(); }
      }
    });

    // Notes
    $("createNote").onclick = ()=> { activeNoteId = null; $("noteTitle").value=''; $("noteBody").value = ''; };
    $("saveNote").onclick = ()=> { saveNote(); };
    $("deleteNote").onclick = ()=> { if(confirm('Delete note?')) { deleteNote(); } };
    $("notesList").addEventListener('click', (e)=> {
      if(e.target.classList.contains('openNote')){
        openNote(e.target.dataset.id);
      }
    });
    $("summarizeNote").onclick = ()=> {
      if(!activeNoteId) return alert('Open a note to summarize it');
      const note = state.notes.find(n=> n.id === activeNoteId);
      const summary = summarizeText(note.body);
      alert('Auto-summary:\n\n' + summary);
    };

    // Exams
    $("examForm").onsubmit = (e) => {
      e.preventDefault();
      const title = $("examTitle").value.trim(); const date = $("examDate").value;
      const subject = $("examSubject").value.trim();
      if(!title || !date) return alert('Fill required fields');
      state.exams.push({id: uid('ex'), title, date, subject});
      $("examTitle").value=''; $("examDate").value = todayISO(); $("examSubject").value='';
      saveState();
      // schedule a notification 9am day before (if permission)
      const when = new Date(date);
      when.setDate(when.getDate() - 1);
      when.setHours(9,0,0,0);
      scheduleNotification('Exam tomorrow: ' + title, `${subject || ''} — ${date}`, when.getTime());
    };
    $("examList").addEventListener('click', (e) => {
      if(e.target.classList.contains('delExam')){
        const id = e.target.dataset.id;
        state.exams = state.exams.filter(x=> x.id !== id); saveState();
      }
    });

    // Video search
    $("videoForm").onsubmit = async (e) => {
      e.preventDefault();
      const q = $("videoQuery").value.trim();
      if(!q) return alert('Type a topic');
      try {
        const res = await searchYouTube(q);
        renderVideoResults(res, res.info);
      } catch(err){ alert('Error: ' + err.message); }
    };

    // AI chat
    $("chatForm").onsubmit = (e)=>{
      e.preventDefault();
      const q = $("chatInput").value.trim();
      if(!q) return;
      $("chatInput").value = '';
      handleAIQuestion(q);
    };

    // quick open handlers
    $("quickAddTask").addEventListener('click', ()=> showPage('todo'));
  }

  // ---------- Initialization ----------
  function init(){
    loadState();
    setupEvents();
    renderAll();
    showPage('dashboard');

    // attach some sample data if empty (for demo)
    if(state.todos.length === 0 && state.notes.length===0 && state.exams.length===0){
      state.todos.push({id:uid('t'), text:'Read Chapter 4 - Physics', priority:'high', done:false});
      state.notes.push({id:uid('n'), title:'Photosynthesis', body:'Process of converting light to chemical energy...', created:new Date().toISOString()});
      state.exams.push({id:uid('ex'), title:'Chemistry Test', date: new Date(Date.now()+5*24*3600*1000).toISOString().slice(0,10), subject:'Chemistry'});
      saveState();
    }

    // enable drag & drop or other enhancements later
  }

  // start
  init();

})();
