$content = Get-Content 'd:\moonzoro\TNPSC quiz\backend\src\services\tamilLanguageQualityService.ts' -Raw
$oldText = "return { originalText: text, correctedText, detectedErrors, corrections, validationStatus, confidence, validationStage: 'stage2_rules', textbookReferences: [], metadata: { validatedAt: new Date().toISOString(), validatedBy: 'rule-engine', ruleVersion: this.ruleVersion, textbookVersion: this.textbookVersion, processingTimeMs: 0, wordCount: 0, characterCount: 0 } };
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

  private async runStage3TextbookValidation"

$newText = "return { originalText: text, correctedText, detectedErrors, corrections, validationStatus, confidence, validationStage: 'stage2_rules', textbookReferences: [], metadata: { validatedAt: new Date().toISOString(), validatedBy: 'rule-engine', ruleVersion: this.ruleVersion, textbookVersion: this.textbookVersion, processingTimeMs: 0, wordCount: 0, characterCount: 0 } };
  }

  private async runStage3TextbookValidation"

$content = $content -replace [Regex]::Escape($oldText), $newText
Set-Content -Path 'd:\moonzoro\TNPSC quiz\backend\src\services\tamilLanguageQualityService.ts' -Value $content -Encoding UTF8