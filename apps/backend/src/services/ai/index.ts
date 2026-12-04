/**
 * AI orchestration layer (Vercel AI SDK).
 *
 * Handover state machine:
 *   ingestion (context) -> gap detection (KnowledgeGap) -> interview (InterviewQuestion) -> HandoverDocument
 */

export * from './ingestion.service';
export * from './gapDetection.service';
export * from './interview.service';
export { isLlmConfigured } from './llm';
