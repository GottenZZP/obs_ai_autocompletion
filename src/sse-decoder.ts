export class SseDecoder {
  private buffer = "";

  push(chunk: string): string[] {
    this.buffer = `${this.buffer}${chunk}`.replace(/\r\n/g, "\n");
    return this.readCompleteEvents();
  }

  finish(): string[] {
    const events = this.readCompleteEvents();
    const finalEvent = this.readEvent(this.buffer);
    this.buffer = "";

    if (finalEvent !== null) {
      events.push(finalEvent);
    }

    return events;
  }

  private readCompleteEvents(): string[] {
    const events: string[] = [];
    let boundary = this.buffer.indexOf("\n\n");

    while (boundary >= 0) {
      const event = this.readEvent(this.buffer.slice(0, boundary));
      this.buffer = this.buffer.slice(boundary + 2);
      if (event !== null) {
        events.push(event);
      }
      boundary = this.buffer.indexOf("\n\n");
    }

    return events;
  }

  private readEvent(rawEvent: string): string | null {
    const dataLines = rawEvent
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());

    return dataLines.length > 0 ? dataLines.join("\n") : null;
  }
}
