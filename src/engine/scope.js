// Variables available to {{templates}} in flows and tools.
function buildScope(conversation, input = {}, extra = {}) {
  return {
    context: conversation.context,
    input: { ...input, text: input.text || '', data: input.data || {} },
    user: { id: conversation.userId, ...(conversation.profile || {}) },
    conversation: { id: conversation.id, channel: conversation.channel, endpointId: conversation.endpointId },
    system: { baseUrl: process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`, now: new Date().toISOString() },
    ...extra,
  };
}
module.exports = { buildScope };
