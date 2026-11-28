/** Minimal local JSDOM declaration for the M-008 test runner; no runtime code is exported. */
declare module "jsdom" {
  export interface JSDOMOptions {
    readonly url?: string;
    readonly pretendToBeVisual?: boolean;
  }

  export class JSDOM {
    constructor(html?: string, options?: JSDOMOptions);
    readonly window: Window & typeof globalThis;
    close(): void;
  }
}
