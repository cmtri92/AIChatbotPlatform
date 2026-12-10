// xApps — interactive mini-apps (forms or custom HTML) opened from a conversation.
// The xApp node creates a one-time session; the page submits JSON back, which resumes the flow.
// Pages are served with a CSP sandbox (opaque origin): custom HTML cannot touch the console's storage.
const express = require('express');
const store = require('../store');
const { handleInbound } = require('../engine/conversation');

const router = express.Router();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FIELD_TYPES = ['text', 'email', 'number', 'tel', 'date', 'textarea', 'select', 'checkbox'];

function openSession(token) {
  const s = store.get('xappSessions', token);
  if (!s) return { error: 'This form link is not valid.' };
  if (s.status !== 'open') return { error: 'This form was already submitted.', s };
  if (s.expiresAt < store.now()) return { error: 'This form has expired. Please ask the assistant again.' };
  return { s };
}

const SDK = `(function(){var cs=document.currentScript;var T=cs&&cs.dataset.session;var B=cs?cs.src.replace(/\\/xapp\\/sdk\\.js.*$/,''):'';
window.XApp={session:T,
 submit:function(data){return fetch(B+'/xapp/'+T+'/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({data:data})})
  .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'Submit failed');return j;})})
  .then(function(j){try{parent.postMessage({type:'xapp:submitted'},'*')}catch(e){}document.body.innerHTML='<div class="done"><div class="ok">✓</div><h2>Thank you!</h2><p>You can close this window and continue the chat.</p></div>';return j;});},
 close:function(){try{parent.postMessage({type:'xapp:close'},'*')}catch(e){}}};})();`;

const STYLE = `*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#0f172a;background:#f8fafc}
.wrap{max-width:560px;margin:0 auto;padding:22px}h1{font-size:20px;margin:0 0 4px}.desc{color:#64748b;margin:0 0 18px}
label{display:block;font-weight:600;font-size:13px;margin:0 0 14px}label .req{color:#dc2626}
input,select,textarea{display:block;width:100%;margin-top:5px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:10px;font:inherit;background:#fff}
textarea{min-height:90px}input[type=checkbox]{display:inline;width:auto;margin-right:8px}
button{width:100%;padding:12px;border:0;border-radius:10px;background:#2563eb;color:#fff;font:inherit;font-weight:600;cursor:pointer}button:disabled{opacity:.6}
.err{color:#dc2626;font-size:13px;margin:-6px 0 12px}.done{text-align:center;padding:60px 20px}.ok{font-size:44px;color:#16a34a}`;

function formHtml(s) {
  const field = (f) => {
    const type = FIELD_TYPES.includes(f.type) ? f.type : 'text';
    const req = f.required ? 'required' : '';
    const lbl = `${esc(f.label || f.name)}${f.required ? ' <span class="req">*</span>' : ''}`;
    if (type === 'textarea') return `<label>${lbl}<textarea name="${esc(f.name)}" ${req} placeholder="${esc(f.placeholder || '')}">${esc(f.default || '')}</textarea></label>`;
    if (type === 'select') return `<label>${lbl}<select name="${esc(f.name)}" ${req}><option value="">—</option>${(f.options || []).map((o) => `<option ${String(o) === String(f.default) ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    if (type === 'checkbox') return `<label><input type="checkbox" name="${esc(f.name)}" ${f.default ? 'checked' : ''}>${lbl}</label>`;
    return `<label>${lbl}<input type="${type}" name="${esc(f.name)}" ${req} value="${esc(f.default || '')}" placeholder="${esc(f.placeholder || '')}"></label>`;
  };
  return `<div class="wrap"><h1>${esc(s.title)}</h1>${s.description ? `<p class="desc">${esc(s.description)}</p>` : ''}
    <form id="f">${(s.fields || []).map(field).join('')}<div class="err" id="e"></div><button>${esc(s.submitLabel || 'Submit')}</button></form></div>
    <script>document.getElementById('f').onsubmit=function(ev){ev.preventDefault();var b=this.querySelector('button');b.disabled=true;var d={};
    Array.prototype.forEach.call(this.elements,function(el){if(!el.name)return;d[el.name]=el.type==='checkbox'?el.checked:(el.type==='number'&&el.value!==''?Number(el.value):el.value);});
    XApp.submit(d).catch(function(err){document.getElementById('e').textContent=err.message;b.disabled=false;});};</script>`;
}

router.get('/sdk.js', (req, res) => { res.type('application/javascript').send(SDK); });

router.get('/:token', (req, res) => {
  const { s, error } = openSession(req.params.token);
  res.set({ 'Content-Security-Policy': "sandbox allow-scripts allow-forms allow-popups; default-src 'self' https: data:; script-src 'self' 'unsafe-inline' https:; style-src 'self' 'unsafe-inline' https:", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  const head = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(s?.title || 'Form')}</title><style>${STYLE}</style>`;
  if (error) return res.status(error.includes('valid') ? 404 : 410).send(`${head}</head><body><div class="done"><h2>${esc(error)}</h2></div></body></html>`);
  const sdk = `<script src="${req.protocol}://${req.get('host')}/xapp/sdk.js" data-session="${esc(s.id)}"></script>`;
  // sandboxed (opaque origin) pages need absolute URLs for the SDK + submit endpoint
  const body = s.mode === 'html' ? s.html : formHtml(s);
  res.send(`${head}${sdk}</head><body>${body}</body></html>`);
});

router.options('/:token/submit', (req, res) => { res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'POST' }).sendStatus(204); });
router.post('/:token/submit', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const { s, error } = openSession(req.params.token);
  if (error) return res.status(410).json({ error });
  let data = req.body?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return res.status(400).json({ error: 'data object required' });
  if (JSON.stringify(data).length > 20000) return res.status(413).json({ error: 'Too much data' });
  if (s.mode !== 'html') {
    // form mode: keep declared fields only, validate
    const clean = {};
    for (const f of s.fields || []) {
      let v = data[f.name];
      if (f.type === 'checkbox') v = !!v;
      else v = v == null ? '' : String(v).trim().slice(0, 2000);
      if (f.required && (v === '' || v === false)) return res.status(400).json({ error: `${f.label || f.name} is required` });
      if (v && f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return res.status(400).json({ error: `${f.label || f.name}: invalid email` });
      if (v !== '' && f.type === 'number') { if (isNaN(Number(v))) return res.status(400).json({ error: `${f.label || f.name}: must be a number` }); v = Number(v); }
      if (v && f.type === 'select' && f.options?.length && !f.options.map(String).includes(v)) return res.status(400).json({ error: `${f.label || f.name}: invalid option` });
      clean[f.name] = v;
    }
    data = clean;
  }
  const conv = store.get('conversations', s.conversationId);
  if (!conv) return res.status(410).json({ error: 'Conversation no longer exists' });
  s.status = 'submitted'; s.submittedAt = store.now(); store.touch(s);
  const endpoint = store.get('endpoints', conv.endpointId) || { id: conv.endpointId, projectId: conv.projectId, channel: conv.channel, target: conv.target, snapshotId: conv.snapshotId || null, config: {} };
  try {
    const r = await handleInbound({ endpoint, externalId: conv.externalId, userId: conv.userId, text: s.submitText || '✅ Form submitted', data: { xapp: data, xappSession: s.id } });
    res.json({ ok: true, outputs: r.outputs });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = { router };
