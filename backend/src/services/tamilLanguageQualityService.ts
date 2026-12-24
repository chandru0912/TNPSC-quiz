/**
 * Tamil Language Quality Engine - Clean UTF-8 Implementation
 * Delegates rule detection & textbook comparison to TamilSyllabusSpellChecker
 * while preserving the public TamilLanguageQualityService interface.
 */

import pool from '../db';
import { AIProviderFactory } from './ai/ai-provider.factory';
import { TamilSyllabusSpellChecker } from './TamilSyllabusSpellChecker';

export interface TamilValidationResult {
  originalText: string;
  correctedText: string;
  detectedErrors: TamilError[];
  corrections: TamilCorrection[];
  validationStatus: 'approved' | 'needs_review' | 'rejected';
  confidence: number;
  validationStage: 'stage1_ai' | 'stage2_rules' | 'stage3_textbook' | 'final';
  textbookReferences: TextbookReference[];
  metadata: ValidationMetadata;
}

export interface TamilError {
  type: 'spelling' | 'grammar' | 'punctuation' | 'spacing' | 'terminology' | 'structure' | 'character';
  severity: 'critical' | 'major' | 'minor' | 'info';
  position: { start: number; end: number };
  originalText: string;
  suggestedCorrection: string;
  explanation: string;
  ruleCode?: string;
  textbookReference?: string;
}

export interface TamilCorrection {
  errorType: string;
  original: string;
  corrected: string;
  position: { start: number; end: number };
  confidence: number;
  source: 'ai' | 'rule_based' | 'textbook' | 'dictionary';
}

export interface TextbookReference {
  standard: number;
  subject: string;
  term: string;
  unitNumber: number;
  unitTitle: string;
  lessonNumber: string;
  lessonTitle: string;
  pageReference?: string;
  matchedText: string;
}

export interface ValidationMetadata {
  validatedAt: string;
  validatedBy: string;
  aiModel?: string;
  ruleVersion: string;
  textbookVersion: string;
  processingTimeMs: number;
  wordCount: number;
  characterCount: number;
}

export interface TamilValidationOptions {
  contentType: 'unit' | 'lesson' | 'topic' | 'subtopic' | 'note_heading' | 'note_content' | 'exam_group' | 'subject' | 'standard';
  targetStandard?: number;
  targetSubject?: string;
  targetUnit?: number;
  strictMode?: boolean;
  requireTextbookMatch?: boolean;
  minConfidenceThreshold?: number;
}

export interface ValidationStageResult {
  stage: 'stage1_ai' | 'stage2_rules' | 'stage3_textbook';
  result: TamilValidationResult;
  passed: boolean;
  disagreements: string[];
}

export class TamilLanguageQualityService {
  private static instance: TamilLanguageQualityService;
  private ruleVersion = '2.0.0';
  private textbookVersion = 'samacheer-kalvi-2025';
  private aiModel = 'nvidia/nemotron-3-ultra-550b-a55b';

  static getInstance(): TamilLanguageQualityService {
    if (!TamilLanguageQualityService.instance) {
      TamilLanguageQualityService.instance = new TamilLanguageQualityService();
    }
    return TamilLanguageQualityService.instance;
  }

  async validateTamilContent(text: string, options: TamilValidationOptions): Promise<TamilValidationResult> {
    const startTime = Date.now();
    const res = await TamilSyllabusSpellChecker.checkAndValidateText({
      tamilText: text,
      fieldType: options.contentType,
      standard: options.targetStandard,
      subject: options.targetSubject,
      useAi: true,
    });

    const detectedErrors: TamilError[] = res.detected_errors.map((e) => ({
      type: e.type === 'word_spacing' ? 'spacing' : e.type === 'terminology' ? 'terminology' : 'spelling',
      severity: e.severity,
      position: { start: 0, end: e.original.length },
      originalText: e.original,
      suggestedCorrection: e.suggestion,
      explanation: e.explanation,
      ruleCode: `TAMIL_${e.type.toUpperCase()}`,
    }));

    const corrections: TamilCorrection[] = res.corrections.map((c) => ({
      errorType: c.source,
      original: c.original,
      corrected: c.corrected,
      position: { start: 0, end: c.original.length },
      confidence: c.confidence / 100,
      source: c.source === 'nvidia_nim' ? 'ai' : c.source === 'textbook_reference' ? 'textbook' : 'rule_based',
    }));

    return {
      originalText: res.original_text,
      correctedText: res.corrected_text,
      detectedErrors,
      corrections,
      validationStatus: res.validation_status === 'clean' ? 'approved' : res.validation_status,
      confidence: Math.round((res.confidence_score / 100) * 100) / 100,
      validationStage: 'final',
      textbookReferences: [],
      metadata: {
        validatedAt: new Date().toISOString(),
        validatedBy: res.provider_used || 'nvidia-nim',
        aiModel: res.model_used || this.aiModel,
        ruleVersion: this.ruleVersion,
        textbookVersion: this.textbookVersion,
        processingTimeMs: Date.now() - startTime,
        wordCount: text.trim().split(/\s+/).filter(Boolean).length,
        characterCount: text.length,
      },
    };
  }

  async validateBatch(
    items: Array<{ id: string; text: string; options: TamilValidationOptions }>
  ): Promise<Map<string, TamilValidationResult>> {
    const results = new Map<string, TamilValidationResult>();
    const mapOut = await TamilSyllabusSpellChecker.validateBatchWithNim(
      items.map((item) => ({
        id: item.id,
        recordType: 'topic_name',
        tamilText: item.text,
        standard: item.options.targetStandard,
        subject: item.options.targetSubject,
      }))
    );

    for (const item of items) {
      const r = mapOut.get(item.id);
      if (!r) continue;
      results.set(item.id, {
        originalText: r.original_text,
        correctedText: r.corrected_text,
        detectedErrors: r.detected_errors.map((e) => ({
          type: 'spelling',
          severity: e.severity,
          position: { start: 0, end: e.original.length },
          originalText: e.original,
          suggestedCorrection: e.suggestion,
          explanation: e.explanation,
        })),
        corrections: r.corrections.map((c) => ({
          errorType: c.source,
          original: c.original,
          corrected: c.corrected,
          position: { start: 0, end: c.original.length },
          confidence: c.confidence / 100,
          source: 'ai',
        })),
        validationStatus: r.validation_status === 'clean' ? 'approved' : r.validation_status,
        confidence: r.confidence_score / 100,
        validationStage: 'final',
        textbookReferences: [],
        metadata: {
          validatedAt: new Date().toISOString(),
          validatedBy: r.provider_used || 'nvidia-nim',
          aiModel: r.model_used || this.aiModel,
          ruleVersion: this.ruleVersion,
          textbookVersion: this.textbookVersion,
          processingTimeMs: 0,
          wordCount: item.text.trim().split(/\s+/).filter(Boolean).length,
          characterCount: item.text.length,
        },
      });
    }
    return results;
  }
}

export const tamilLanguageQualityService = TamilLanguageQualityService.getInstance();
