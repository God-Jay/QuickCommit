/// <reference types="vite/client" />

// Monaco's main-thread JSON tokenizer; the package ships no types for it.
declare module "monaco-editor/languages/features/json/tokenization" {
  import type { languages } from "monaco-editor/editor/editor.api";
  export function createTokenizationSupport(supportComments: boolean): languages.TokensProvider;
}
