// Variables available to {{templates}} in flows and tools.
function buildScope(conversation, input = {}, extra = {}) {
  return {
    context: conversation.context,
    input: { text: input.text || '', data: input.data || {} },
    user: { id: conversation.userId, ...(conversation.profile || {}) },
    conversation: { id: conversation.id, channel: conversation.channel, endpointId: conversation.endpointId },
    system: {
      baseUrl: `http://127.0.0.1:${process.env.PORT || 3000}`, // this server, reached internally (for self-hosted mock/demo APIs)
      publicUrl: process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`,
      now: new Date().toISOString(),
    },
    ...extra,
  };
}
module.exports = { buildScope };
