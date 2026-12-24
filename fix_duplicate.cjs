const fs = require('fs');

const filePath = 'd:\\moonzoro\\TNPSC quiz\\backend\\src\\services\\tamilLanguageQualityService.ts';
const content = fs.readFileSync(filePath, 'utf8');

const oldText = `return { originalText: text, correctedText, detectedErrors, corrections, validationStatus, confidence, validationStage: 'stage2_rules', textbookReferences: [], metadata: { validatedAt: new Date().toISOString(), validatedBy: 'rule-engine', ruleVersion: this.ruleVersion, textbookVersion: this.textbookVersion, processingTimeMs: 0, wordCount: 0, characterCount: 0 } };
  }
    let stage3Result: TamilValidationResult | null = null;
    if (options.requireTextbookMatch && (options.targetStandard || options.targetSubject || options.targetUnit)) {
      stage3Result = await this.runStage3TextbookValidation(stage2Result.correctedText, options);
    }
    const finalResult = this.mergeValidationResults(stage1Result, stage2Result, stage3Result, options);
    finalResult.metadata.processingTimeMs = Date.now() - startTime;
    finalResult.metadata.wordCount = text.trim().split(/\\s+/).length;
    finalResult.metadata.characterCount = text.length;
    return finalResult;
  }

  private async runStage3TextbookValidation`;

const newText = `return { originalText: text, correctedText, detectedErrors, corrections, validationStatus, confidence, validationStage: 'stage2_rules', textbookReferences: [], metadata: { validatedAt: new Date().toISOString(), validatedBy: 'rule-engine', ruleVersion: this.ruleVersion, textbookVersion: this.textbookVersion, processingTimeMs: 0, wordCount: 0, characterCount: 0 } };
  }

  private async runStage3TextbookValidation`;

const newContent = content.replace(oldText, newText);
fs.writeFileSync(filePath, newContent, 'utf8');
console.log('Fixed!');