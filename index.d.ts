export interface Session { token: string; cookies: Record<string, string> }
export interface Options {
  /** How long to wait for a reply, in ms. Default 60000. */
  timeout?: number;
  /** HTTP proxy, e.g. http://user:pass@host:8080. Default: the HTTPS_PROXY variable. */
  proxy?: string | null;
}
export interface ChatOptions extends Options { session?: Session | null }
export interface Chat {
  /** What is needed to continue this chat later. Null until the first reply. */
  readonly session: Session | null;
  ask(message: string): Promise<string>;
  close(): void;
}
export class NationError extends Error {
  status?: number;
  code: 'BAD_INPUT' | 'NETWORK' | 'TIMEOUT' | 'RATE_LIMITED' | 'HTTP' | 'BAD_RESPONSE' | 'SESSION' | 'CLOSED';
}
export function ask(message: string, options?: Options): Promise<string>;
export function createChat(options?: ChatOptions): Chat;
