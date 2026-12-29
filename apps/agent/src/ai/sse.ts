/** The `data:` payloads of a server-sent event stream. */
export async function* sseData(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new Error("The AI provider returned an empty stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        let line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line) {
          if (data.length) {
            const frame = data.join("\n");
            data = [];
            yield frame;
          }
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).trimStart());
        }
        newline = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.startsWith("data:")) data.push(buffer.slice(5).trimStart());
    if (data.length) yield data.join("\n");
  } finally {
    reader.releaseLock();
  }
}
