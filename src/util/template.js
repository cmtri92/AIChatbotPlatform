// {{path.to.value}} templating and safe (no-eval) condition evaluation.
function getPath(obj, p) {
  return String(p).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
    .reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function render(str, scope) {
  if (typeof str !== 'string') return str;
  return str.replace(/\{\{\s*([\w.[\]-]+)\s*\}\}/g, (_, p) => {
    const v = getPath(scope, p);
    if (v == null) return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

function renderDeep(val, scope) {
  if (typeof val === 'string') return render(val, scope);
  if (Array.isArray(val)) return val.map((v) => renderDeep(v, scope));
  if (val && typeof val === 'object') {
    const o = {}; for (const [k, v] of Object.entries(val)) o[k] = renderDeep(v, scope); return o;
  }
  return val;
}

function parseValue(v) {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (t === '') return '';
  try { return JSON.parse(t); } catch { return v; }
}

// cond: { left, op, right } — left/right may contain {{templates}}
function evalCondition(cond = {}, scope) {
  const l = render(cond.left ?? '', scope);
  const r = render(cond.right ?? '', scope);
  const ln = Number(l), rn = Number(r);
  switch (cond.op || '==') {
    case '==': return String(l).toLowerCase() === String(r).toLowerCase();
    case '!=': return String(l).toLowerCase() !== String(r).toLowerCase();
    case '>': return ln > rn;
    case '<': return ln < rn;
    case '>=': return ln >= rn;
    case '<=': return ln <= rn;
    case 'contains': return String(l).toLowerCase().includes(String(r).toLowerCase());
    case 'exists': return l !== '' && l !== 'null' && l !== 'undefined';
    case 'empty': return l === '' || l === 'null' || l === 'undefined';
    case 'matches': try { return new RegExp(r, 'i').test(l); } catch { return false; }
    default: return false;
  }
}

module.exports = { getPath, render, renderDeep, parseValue, evalCondition };
