/** Merge persisted and live messages while preserving the existing streaming policy. */
export function mergeDisplayMessages(activeMessages: any[], messages: any[], status: string): any[] {
  const normalizeMessage = (message: any) => ({
    ...message,
    content: typeof message.content === 'string'
      ? message.content
      : (message.parts ?? [])
          .filter((part: any) => part.type === 'text')
          .map((part: any) => part.text ?? '')
          .join(''),
  });
  const normalizedActiveMessages = activeMessages.map(normalizeMessage);
  let base: any[] = [];

  if (status === 'streaming' || status === 'submitted') {
    base = [...normalizedActiveMessages, ...messages.map(normalizeMessage)];
  } else if (messages.length > 0) {
    const filtered = messages.map(normalizeMessage).filter((message: any) => {
      return !normalizedActiveMessages.some(activeMessage =>
        activeMessage.id === message.id || (
          activeMessage.role === message.role && message.content.length > 0 &&
          activeMessage.content === message.content
        )
      );
    });
    base = [...normalizedActiveMessages, ...filtered];
  } else {
    base = normalizedActiveMessages;
  }

  return base;
}
