declare module "highlight.js/lib/core" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export type HljsLanguageFn = (hljs: any) => any;
  export interface HljsApi {
    registerLanguage(name: string, language: HljsLanguageFn): void;
    getLanguage(name: string): unknown;
    highlight(code: string, options: { language: string }): { value: string };
  }
  const hljs: HljsApi;
  export default hljs;
}

declare module "highlight.js/lib/languages/*" {
  import type { HljsLanguageFn } from "highlight.js/lib/core";
  const language: HljsLanguageFn;
  export default language;
}
