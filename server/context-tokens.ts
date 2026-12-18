import { Tiktoken } from 'js-tiktoken/lite';
import ranks from 'js-tiktoken/ranks/o200k_base';

// The immutable vocabulary is expensive to index. Keep one private instance per
// process. CLI tools that just import a service never need to allocate the index.
let tokenizer: Tiktoken | undefined;
function current(): Tiktoken {
  return tokenizer ??= new Tiktoken(ranks);
}

export function prepareContextTokens(): void { current(); }

export const contextTokens = Object.freeze({
  encode(text: string): number[] { return current().encode(text); },
  decode(tokens: number[]): string { return current().decode(tokens); },
});
