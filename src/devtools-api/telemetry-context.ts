/* eslint-disable @typescript-eslint/naming-convention */
import { logOutputChannel } from '../log';

export interface TelemetryContextParams {
  'editor-type': string;
  'editor-version': string;
  'extension-version': string;
  'session-id': string;
  internal?: boolean;
  'telemetry-enabled': boolean;
}

const SEND_TIMEOUT_MS = 5000;

export type TelemetryContextProvider = () => TelemetryContextParams | undefined;
export type TelemetryContextSend = (params: TelemetryContextParams) => Promise<unknown>;

export class TelemetryContextSync {
  private provider?: TelemetryContextProvider;
  private send?: TelemetryContextSend;
  private pending: Promise<void> = Promise.resolve();
  private settled = true;

  constructor(private readonly timeoutMs = SEND_TIMEOUT_MS) {}

  setProvider(provider: TelemetryContextProvider | undefined): void {
    this.provider = provider;
    this.push();
  }

  connected(send: TelemetryContextSend): void {
    this.send = send;
    this.reset();
    this.push();
  }

  disconnected(): void {
    this.send = undefined;
    this.reset();
  }

  push(): void {
    const send = this.send;
    if (!send || !this.provider) return;
    const next = this.pending.then(() => this.sendCurrent(send));
    this.pending = next;
    this.settled = false;
    void next.then(() => {
      if (this.pending === next) this.settled = true;
    });
  }

  /** The context in flight to await, or undefined when cs-ide has the latest one already. */
  ready(): Promise<void> | undefined {
    return this.settled ? undefined : this.pending;
  }

  private reset(): void {
    this.pending = Promise.resolve();
    this.settled = true;
  }

  private async sendCurrent(send: TelemetryContextSend): Promise<void> {
    if (send !== this.send) return;
    const params = this.provider?.();
    if (!params) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no response within ${this.timeoutMs}ms`)), this.timeoutMs);
    });
    try {
      await Promise.race([send(params), timeout]);
    } catch (error) {
      logOutputChannel.debug(`[cs-ide] telemetry-context not accepted: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
