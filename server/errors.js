/** Error with a short machine code (never contains a URL or the API key). */
export class BartError extends Error {
  /**
   * @param {string} code short code such as "timeout", "network", "http_error", "bart_error"
   * @param {{ retryable?: boolean, detail?: string }} [opts]
   */
  constructor(code, { retryable = false, detail } = {}) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'BartError';
    this.code = code;
    this.retryable = retryable;
  }
}
