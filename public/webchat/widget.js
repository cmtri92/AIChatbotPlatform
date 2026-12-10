/*! MyChatBot Webchat widget
 * Embed:
 *   <script src="https://YOUR-HOST/webchat/widget.js" data-endpoint="ep_xxx" async></script>
 * Optional: data-server="https://YOUR-HOST" data-open="true" data-position="left" data-lang="vi"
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
  var LANG = script.getAttribute('data-lang') || '';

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
    '.log>*{flex-shrink:0}' +
    '.btns{display:flex;flex-direction:column;gap:6px;align-self:flex-start;width:78%}.btns button,.cbtn button,.li button,.dp button{border:1px solid var(--c);color:var(--c);background:#fff;border-radius:10px;padding:8px 10px;font-size:13px;cursor:pointer;font-weight:500}.btns button:hover,.cbtn button:hover,.li button:hover,.dp button:hover{background:var(--c);color:#fff}' +
    '.gal{display:flex;gap:8px;overflow-x:auto;align-self:stretch;padding-bottom:6px;scroll-snap-type:x mandatory}.card{flex:0 0 200px;background:#fff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;display:flex;flex-direction:column;scroll-snap-align:start}.card img{width:100%;height:110px;object-fit:cover}.cb{padding:10px 10px 4px}.ct{font-weight:600;font-size:14px}.cs{font-size:12px;color:#6b7280;margin-top:2px}.cbtn{display:flex;flex-direction:column;gap:4px;padding:8px 10px 10px;margin-top:auto}' +
    '.lst{align-self:stretch;background:#fff;border:1px solid #e5e7eb;border-radius:12px}.lh{font-weight:600;padding:10px;border-bottom:1px solid #e5e7eb}.li{display:flex;gap:8px;align-items:center;padding:10px;border-bottom:1px solid #f1f5f9}.li:last-child{border-bottom:0}.lt{flex:1}' +
    '.imgm img{max-width:78%;border-radius:12px;display:block}.dp{display:flex;gap:6px;align-self:flex-start}.dp input{border:1px solid #d1d5db;border-radius:10px;padding:7px;font-size:14px}' +
    '.src{font-size:11px;color:#6b7280;margin-top:6px}.src a{color:var(--c)}' +
    '.xbtn{align-self:flex-start;border:0;background:var(--c);color:#fff;border-radius:10px;padding:9px 14px;font-size:14px;cursor:pointer;font-weight:600}' +
    '.xov{position:absolute;inset:0;background:#fff;display:none;flex-direction:column;z-index:5}.xov.open{display:flex}.xov .xh{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #e5e7eb;font-weight:600}.xov .xh span{flex:1}.xov .xh button{border:0;background:transparent;font-size:20px;cursor:pointer}.xov iframe{flex:1;border:0;width:100%}' +
    '.typing{align-self:flex-start;display:none;gap:4px;padding:12px;background:#fff;border:1px solid #e5e7eb;border-radius:14px}.typing.on{display:flex}.typing i{width:6px;height:6px;border-radius:50%;background:#9ca3af;animation:b 1s infinite}.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}@keyframes b{0%,60%,100%{opacity:.3}30%{opacity:1}}' +
    'form{display:flex;border-top:1px solid #e5e7eb;background:#fff}form input{flex:1;border:0;padding:14px;font-size:14px;outline:none}form button{border:0;background:transparent;color:var(--c);font-weight:600;padding:0 16px;cursor:pointer;font-size:14px}' +
    '.ft{text-align:center;font-size:10px;color:#9ca3af;padding:4px;background:#fff}' +
    '</style>' +
    '<button class="fab" aria-label="Open chat"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2z"/></svg></button>' +
    '<div class="panel" role="dialog" aria-label="Chat"><div class="hd"><div class="logo">A</div><div style="flex:1"><div class="t">Chat</div><div class="s">Typically replies instantly</div></div><button class="x" aria-label="Close">×</button></div>' +
    '<div class="log" aria-live="polite"><div class="typing"><i></i><i></i><i></i></div></div>' +
    '<form><input placeholder="Type a message…" aria-label="Message" maxlength="2000"/><button type="submit">Send</button></form><div class="ft">Powered by MyChatBot</div>' +
    '<div class="xov" role="dialog"><div class="xh"><span></span><button aria-label="Close">×</button></div><iframe title="xApp" sandbox="allow-scripts allow-forms allow-popups"></iframe></div></div>';

  var $ = function (s) { return root.querySelector(s); };
  var panel = $('.panel'), log = $('.log'), typing = $('.typing'), input = $('form input');
  var cfg = {}, started = false, es = null, seen = {};
  host.style.setProperty('--c', '#4f46e5');

  function scroll() { log.scrollTop = log.scrollHeight; }
  function clearQR() { var q = log.querySelectorAll('.qr, .dp'); for (var i = 0; i < q.length; i++) q[i].remove(); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function safeUrl(u) { return /^(https?:|mailto:|tel:)/i.test(String(u || '')) ? u : null; }
  function button(b) {
    var x = el('button', null, b.title || b.payload || 'Select'); x.type = 'button';
    x.onclick = function () {
      if (b.type === 'url') { var u = safeUrl(b.url); if (u) window.open(u, '_blank', 'noopener'); }
      else if (b.type === 'phone') { location.href = 'tel:' + String(b.payload || '').replace(/[^\d+]/g, ''); }
      else send(b.payload || b.title);
    };
    return x;
  }
  function richMedia(rm) {
    var wrap;
    switch (rm.type) {
      case 'buttons':
        wrap = el('div', 'btns'); (rm.buttons || []).forEach(function (b) { wrap.appendChild(button(b)); }); break;
      case 'gallery':
        wrap = el('div', 'gal');
        (rm.items || []).forEach(function (it) {
          var card = el('div', 'card');
          var img = safeUrl(it.imageUrl); if (img) { var i = el('img'); i.src = img; i.alt = it.title || ''; card.appendChild(i); }
          var body = el('div', 'cb'); body.appendChild(el('div', 'ct', it.title || '')); if (it.subtitle) body.appendChild(el('div', 'cs', it.subtitle));
          card.appendChild(body);
          var bs = el('div', 'cbtn'); (it.buttons || []).forEach(function (b) { bs.appendChild(button(b)); }); card.appendChild(bs);
          wrap.appendChild(card);
        });
        break;
      case 'list':
        wrap = el('div', 'lst');
        if (rm.header) wrap.appendChild(el('div', 'lh', rm.header));
        (rm.items || []).forEach(function (it) {
          var row = el('div', 'li'); var tx = el('div', 'lt');
          tx.appendChild(el('div', 'ct', it.title || '')); if (it.subtitle) tx.appendChild(el('div', 'cs', it.subtitle));
          row.appendChild(tx); if (it.button) row.appendChild(button(it.button)); wrap.appendChild(row);
        });
        break;
      case 'image':
        var u = safeUrl(rm.url); if (!u) return null;
        wrap = el('div', 'imgm'); var im = el('img'); im.src = u; im.alt = rm.alt || ''; wrap.appendChild(im); break;
      case 'xapp':
        wrap = el('button', 'xbtn', '🧩 ' + (rm.buttonText || 'Open'));
        wrap.type = 'button';
        wrap.onclick = function () { openXApp(rm.url, rm.title); };
        break;
      case 'datePicker':
        wrap = el('div', 'dp');
        var d = el('input'); d.type = 'date'; if (rm.minDate) d.min = rm.minDate; if (rm.maxDate) d.max = rm.maxDate;
        if (!rm.minDate) d.min = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
        var ok = el('button', null, rm.buttonText || 'Select'); ok.type = 'button';
        ok.onclick = function () { if (d.value) send(d.value); };
        wrap.appendChild(d); wrap.appendChild(ok); break;
      default: return null;
    }
    return wrap;
  }
  var xov = $('.xov');
  function openXApp(url, title) {
    if (!url) return;
    var full = /^https?:/i.test(url) ? url : SERVER + url;
    xov.querySelector('.xh span').textContent = title || 'Form';
    xov.querySelector('iframe').src = full;
    xov.classList.add('open');
  }
  function closeXApp() { xov.classList.remove('open'); xov.querySelector('iframe').src = 'about:blank'; }
  xov.querySelector('.xh button').onclick = closeXApp;
  window.addEventListener('message', function (e) {
    if (e.source !== xov.querySelector('iframe').contentWindow) return;
    var t = e.data && e.data.type;
    if (t === 'xapp:submitted') setTimeout(closeXApp, 1200);
    if (t === 'xapp:close') closeXApp();
  });
  function add(role, text, data) {
    clearQR();
    data = data || {};
    if (role === 'note') { log.insertBefore(el('div', 'note', text), typing); scroll(); return; }
    if (text) {
      var m = el('div', 'm ' + role);
      if (role === 'liveAgent') m.appendChild(el('div', 'who', data.agentName || 'Agent'));
      m.appendChild(document.createTextNode(text));
      if (data.sources && data.sources.length) {
        var src = el('div', 'src', 'Sources: ');
        data.sources.forEach(function (s, i) {
          var u = safeUrl(s.url);
          var a = el(u ? 'a' : 'span', null, s.title || 'source'); if (u) { a.href = u; a.target = '_blank'; a.rel = 'noopener'; }
          if (i) src.appendChild(document.createTextNode(', ')); src.appendChild(a);
        });
        m.appendChild(src);
      }
      log.insertBefore(m, typing);
    }
    if (role !== 'user' && data.richMedia) { var r = richMedia(data.richMedia); if (r) log.insertBefore(r, typing); }
    if (role !== 'user' && data.quickReplies && data.quickReplies.length) {
      var q = el('div', 'qr');
      data.quickReplies.forEach(function (label) { var b = el('button', null, label); b.type = 'button'; b.onclick = function () { send(label); }; q.appendChild(b); });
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
    fetch(BASE + '/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: sessionId, text: text, data: LANG ? { locale: LANG } : undefined }) })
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
      else { if (cfg.greeting) add('note', cfg.greeting); if (cfg.startMessage) { typing.classList.add('on'); fetch(BASE + '/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: sessionId, text: cfg.startMessage, data: LANG ? { locale: LANG } : undefined }) }).then(function (r) { return r.json(); }).then(function (r) { if (!es) (r.outputs || []).forEach(function (o) { add('bot', o.text, o.data); }); }).finally(function () { typing.classList.remove('on'); }); } }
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
