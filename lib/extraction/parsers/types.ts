// Parser framework types. Parsers are pure functions: (text, ctx) => ParsedReceipt.
// No network, clock, randomness, or LLM.
import type { DetectedType } from '../detectType';
import type { ParsedReceipt } from '../types';

export interface ParserContext {
  /** Detected document type the text came from. Templates may ignore it. */
  documentType?: DetectedType;
}

export interface ReceiptTemplate {
  readonly name: string;
  /** When present and false, the registry skips this template for the document. Absent means it always applies. */
  applies?(text: string, ctx?: ParserContext): boolean;
  parse(text: string, ctx?: ParserContext): ParsedReceipt;
}
