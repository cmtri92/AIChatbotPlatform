/*! MyChatBot Webchat widget
 * Embed:
 *   <script src="https://YOUR-HOST/webchat/widget.js" data-endpoint="ep_xxx" async></script>
 * Optional: data-server="https://YOUR-HOST" data-open="true" data-position="left"
 * JS API: window.MyChatBot.open() / .close() / .send(text)
 */
(function () {
  'use strict';
  var script = document.currentScript || document.querySelector('script[data-endpoint]');
  if (!script) return;
  var EP = script.getAttribute('data-endpoint');
  var SERVER = (script.getAttribute('data-server') || new URL(script.src, location.href).origin).replace(/\/$/, '');
  var BASE = SERVER + '/ep/' + encodeURIComponent(EP) + '/webchat';
  var KEY = 'mychatbot_session_' + EP;
  var sessionId = localStorage.getItem(KEY);
  if (!sessionId) { sessionId = 's_' + Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem(KEY, sessionId); }

  var host = document.createElement('div');
  host.id = 'mychatbot-webchat';
  document.body.appendChild(host);
  var root = host.attachShadow({ mode: 'open' });
  var left = script.getAttribute('data-position') === 'left';

  root.innerHTML = '<style>' +
    ':host{all:initial}*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    '.fab{position:fixed;bottom:20px;' + (left ? 'left' : 'right') + ':20px;width:58px;height:58px;border-radius:50%;border:0;cursor:pointer;background:var(--c);color:#fff;box-shadow:0 6px 20px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;z-index:2147483000;transition:transform .15s}' +
    '.fab:hover{transform:scale(1.06)}.fab svg{width:28px;height:28px}' +
    '.panel{position:fixed;bottom:90px;' + (left ? 'left' : 'right') + ':20px;width:370px;max-width:calc(100vw - 24px);height:560px;max-height:calc(100vh - 110px);background:#fff;border-radius:16px;box-shadow:0 12px 40px rgba(0,0,0,.25);display:none;flex-direction:column;overflow:hidden;z-index:2147483000}' +
    '.panel.open{display:flex}' +
    '.hd{background:var(--c);color:#fff;padding:14px 16px;display:flex;align-items:center;gap:10px}.hd .t{font-weight:600;font-size:15px;flex:1}.hd .s{font-size:11px;opacity:.85}' +
    '.hd button{background:transparent;border:0;color:#fff;cursor:pointer;font-size:20px;line-height:1}' +
    '.logo{width:30px;height:30px;border-radius:50%;background:rgba(255,255,255,.25);display:flex;align-items:center;justify-content:center;font-weight:700;overflow:hidden}.logo img{width:100%;height:100%;object-fit:cover}' +
    '.log{flex:1;overflow-y:auto;padding:14px;background:#f6f7f9;display:flex;flex-direction:column;gap:8px}' +
    '.m{max-width:82%;padding:9px 12px;border-radius:14px;font-size:14px;line-height:1.4;white-space:pre-wrap;word-wrap:break-word}' +
    '.m.user{align-self:flex-end;background:var(--c);color:#fff;border-bottom-right-radius:4px}' +
    '.m.bot,.m.liveAgent{align-self:flex-start;background:#fff;color:#111;border:1px solid #e5e7eb;border-bottom-left-radius:4px}' +
    '.m.liveAgent{border-color:#f59e0b}.who{font-size:11px;color:#b45309;margin-bottom:2px;font-weight:600}' +
    '.note{align-self:center;font-size:12px;color:#6b7280}' +
    '.qr{display:flex;flex-wrap:wrap;gap:6px;align-self:flex-start}.qr button{border:1px solid var(--c);color:var(--c);background:#fff;border-radius:999px;padding:6px 12px;font-size:13px;cursor:pointer}.qr button:hover{background:var(--c);color:#fff}' +
    '.typing{align-self:flex-start;display:none;gap:4px;padding:12px;background:#fff;border:1px solid #e5e7eb;border-radius:14px}.typing.on{display:flex}.typing i{width:6px;height:6px;border-radius:50%;background:#9ca3af;animation:b 1s infinite}.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}@keyframes b{0%,60%,100%{opacity:.3}30%{opacity:1}}' +
    'form{display:flex;border-top:1px solid #e5e7eb;background:#fff}form input{flex:1;border:0;padding:14px;font-size:14px;outline:none}form button{border:0;background:transparent;color:var(--c);font-weight:600;padding:0 16px;cursor:pointer;font-size:14px}' +
    '.ft{text-align:center;font-size:10px;color:#9ca3af;padding:4px;background:#fff}' +
    '</style>' +
    '<button class="fab" aria-label="Open chat"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2z"/></svg></button>' +
    '<div class="panel" role="dialog" aria-label="Chat"><div class="hd"><div class="logo">A</div><div style="flex:1"><div class="t">Chat</div><div class="s">Typically replies instantly</div></div><button class="x" aria-label="Close">×</button></div>' +
    '<div class="log" aria-live="polite"><div class="typing"><i></i><i></i><i></i></div></div>' +
    '<form><input placeholder="Type a message…" aria-label="Message" maxlength="2000"/><button type="submit">Send</button></form><div class="ft">Powered by MyChatBot</div></div>';

  var $ = function (s) { return root.querySelector(s); };
  var panel = $('.panel'), log = $('.log'), typing = $('.typing'), input = $('form input');
  var cfg = {}, started = false, es = null, seen = {};
  host.style.setProperty('--c', '#4f46e5');

  function scroll() { log.scrollTop = log.scrollHeight; }
  function clearQR() { var q = log.querySelectorAll('.qr'); for (var i = 0; i < q.length; i++) q[i].remove(); }
  function add(role, text, data) {
    clearQR();
    var el = document.createElement('div');
    if (role === 'note') { el.className = 'note'; el.textContent = text; }
    else {
      el.className = 'm ' + role;
      if (role === 'liveAgent') { var w = document.createElement('div'); w.className = 'who'; w.textContent = (data && data.agentName) || 'Agent'; el.appendChild(w); }
      el.appendChild(document.createTextNode(text));
    }
    log.insertBefore(el, typing);
    if (data && data.quickReplies && data.quickReplies.length && role !== 'user') {
      var q = document.createElement('div'); q.className = 'qr';
      data.quickReplies.forEach(function (label) {
        var b = document.createElement('button'); b.type = 'button'; b.textContent = label;
        b.onclick = function () { send(label); }; q.appendChild(b);
      });
      log.insertBefore(q, typing);
    }
    scroll();
  }
  function connect() {
    if (es || !window.EventSource) return;
    es = new EventSource(BASE + '/stream?sessionId=' + encodeURIComponent(sessionId));
    es.addEventListener('message', function (e) {
      var m = JSON.parse(e.data); if (seen[m.id]) return; seen[m.id] = 1;
      typing.classList.remove('on'); add(m.role, m.text, m.data);
    });
  }
  function send(text) {
    text = String(text || '').trim(); if (!text) return;
    add('user', text); typing.classList.add('on'); scroll();
    fetch(BASE + '/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: sessionId, text: text }) })
      .then(function (r) { return r.json(); })
      .then(function (r) { if (!es) (r.outputs || []).forEach(function (o) { add('bot', o.text, o.data); }); })
      .catch(function () { add('note', 'Connection problem — please try again.'); })
      .finally(function () { setTimeout(function () { typing.classList.remove('on'); }, 300); });
  }
  function start() {
    if (started) return; started = true; connect();
    fetch(BASE + '/history?sessionId=' + encodeURIComponent(sessionId)).then(function (r) { return r.json(); }).then(function (h) {
      var msgs = h.messages || [];
      if (msgs.length) { msgs.forEach(function (m) { add(m.role, m.text, m.data); }); }
      else { if (cfg.greeting) add('note', cfg.greeting); if (cfg.startMessage) { typing.classList.add('on'); fetch(BASE + '/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: sessionId, text: cfg.startMessage }) }).then(function (r) { return r.json(); }).then(function (r) { if (!es) (r.outputs || []).forEach(function (o) { add('bot', o.text, o.data); }); }).finally(function () { typing.classList.remove('on'); }); } }
    }).catch(function () {});
  }
  function open() { panel.classList.add('open'); start(); setTimeout(function () { input.focus(); }, 50); }
  function close() { panel.classList.remove('open'); }

  $('.fab').onclick = function () { panel.classList.contains('open') ? close() : open(); };
  $('.x').onclick = close;
  $('form').onsubmit = function (e) { e.preventDefault(); var t = input.value; input.value = ''; send(t); };

  fetch(BASE + '/config').then(function (r) { return r.json(); }).then(function (c) {
    cfg = c || {};
    host.style.setProperty('--c', cfg.color || '#4f46e5');
    $('.t').textContent = cfg.name || 'Chat';
    input.placeholder = cfg.placeholder || 'Type a message…';
    var logo = $('.logo');
    if (cfg.logoUrl) { var img = document.createElement('img'); img.src = cfg.logoUrl; img.alt = ''; logo.textContent = ''; logo.appendChild(img); }
    else logo.textContent = (cfg.name || 'C').charAt(0).toUpperCase();
    if (script.getAttribute('data-open') === 'true') open();
  }).catch(function () { console.warn('[MyChatBot] endpoint not reachable'); });

  window.MyChatBot = { open: open, close: close, send: function (t) { open(); send(t); }, resetSession: function () { localStorage.removeItem(KEY); location.reload(); } };
})();
