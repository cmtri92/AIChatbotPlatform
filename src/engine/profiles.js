// Contact Profiles — persistent memory about a user across conversations and channels.
const store = require('../store');

function getOrCreate({ projectId, userId, channel, defaults = {} }) {
  if (!userId) return null;
  let p = store.list('profiles', (x) => x.userId === userId && x.projectId === projectId)[0];
  if (!p) {
    p = store.insert('profiles', { projectId, userId, channels: [channel].filter(Boolean), data: { ...clean(defaults) }, conversations: 0, lastSeen: store.now() }, 'prof');
  } else {
    if (channel && !p.channels.includes(channel)) p.channels.push(channel);
    for (const [k, v] of Object.entries(clean(defaults))) if (p.data[k] == null) p.data[k] = v;
    p.lastSeen = store.now(); store.touch(p);
  }
  return p;
}
const clean = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v != null && v !== ''));

function update(profileId, field, value) {
  const p = store.get('profiles', profileId); if (!p || !field) return null;
  if (value === null || value === undefined || value === '') delete p.data[field]; else p.data[field] = value;
  store.touch(p); return p;
}

module.exports = { getOrCreate, update };
