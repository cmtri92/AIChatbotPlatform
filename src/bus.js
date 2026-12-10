// In-process event bus. Replace with Redis pub/sub to scale horizontally.
const { EventEmitter } = require('events');
const bus = new EventEmitter();
bus.setMaxListeners(1000);

// Helper to open a Server-Sent Events stream on an Express response.
function openSSE(req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders?.();
  res.write(': connected\n\n');
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const cleanups = [() => clearInterval(ping)];
  req.on('close', () => cleanups.forEach((f) => f()));
  return { send, onClose: (f) => cleanups.push(f) };
}

module.exports = { bus, openSSE };
