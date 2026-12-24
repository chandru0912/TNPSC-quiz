$content = Get-Content 'd:\moonzoro\TNPSC quiz\backend\src\services\tamilLanguageQualityService.ts' -Raw -Encoding UTF8

$oldStart = "// TNPSC-specific terminology dictionary"
$oldEnd = "};"

$startIdx = $content.IndexOf($oldStart)
$endIdx = $content.IndexOf($oldEnd, $startIdx)

if ($startIdx -ne -1 -and $endIdx -ne -1) {
    $endIdx = $endIdx + $oldEnd.Length
    $before = $content.Substring(0, $startIdx)
    $after = $content.Substring($endIdx)
    
    $newDict = @"
// TNPSC-specific terminology dictionary
const TNPSC_TERMINOLOGY: Record<string, { correct: string; category: string; alternatives: string[] }> = {
  'இயக்க விதிகள்': { correct: 'இயக்க விதிகள்', category: 'physics', alternatives: ['இயக்க நியமங்கள்'] },
  'விசை மற்றும் இயக்கம்': { correct: 'விசை மற்றும் இயக்கம்', category: 'physics', alternatives: [] },
  'மின்சாரம் மற்றும் கடனையம்': { correct: 'மின்சாரம் மற்றும் கடனையம்', category: 'physics', alternatives: [] },
  'வேதியியல்': { correct: 'வேதியியல்', category: 'chemistry', alternatives: ['ரசாயனம்'] },
  'உயிரியல்': { correct: 'உயிரியல்', category: 'biology', alternatives: ['உயிர்வியல்'] },
  'சிந்து கலவை': { correct: 'சிந்து கலவை', category: 'history', alternatives: ['சிந்து கலாச்சாரம்'] },
  'மௌரியர்': { correct: 'மௌரியர்', category: 'history', alternatives: ['மௌரிய அரசர்'] },
  'குப்தர்': { correct: 'குப்தர்', category: 'history', alternatives: [] },
  'தென்னிந்திய வரலாறு': { correct: 'தென்னிந்திய வரலாறு', category: 'history', alternatives: [] },
  'விடுதலை போராட்டம்': { correct: 'விடுதலை போராட்டம்', category: 'history', alternatives: ['சுதந்திர போராட்டம்'] },
  'மூழ்கி மழை': { correct: 'மூழ்கி மழை', category: 'geography', alternatives: ['காற்று மழை'] },
  'நதிகள்': { correct: 'நதிகள்', category: 'geography', alternatives: ['ஆறுகள்'] },
  'மண் வகைகள்': { correct: 'மண் வகைகள்', category: 'geography', alternatives: [] },
  'இயற்கை விஷயங்கள்': { correct: 'இயற்கை விஷயங்கள்', category: 'geography', alternatives: [] },
  'அரசியலமைப்பு': { correct: 'அரசியலமைப்பு', category: 'polity', alternatives: ['இந்திய அரசியலமைப்பு'] },
  'மூலமந்திரம்': { correct: 'மூலமந்திரம்', category: 'polity', alternatives: ['பிரியாம்பல்'] },
  'அடிமைத்த உரிமைகள்': { correct: 'அடிமைத்த உரிமைகள்', category: 'polity', alternatives: ['அடிப்படை உரிமைகள்'] },
  'நிதிஆணை': { correct: 'நிதிஆணை', category: 'polity', alternatives: [] },
  'உள்ளாட்சி': { correct: 'உள்ளாட்சி', category: 'polity', alternatives: ['பஞ்சாயத்து ராஜ்'] },
  'பொருளாதாரம்': { correct: 'பொருளாதாரம்', category: 'economy', alternatives: ['இந்திய பொருளாதாரம்'] },
  'ஐந்து ஆண்டு திட்டங்கள்': { correct: 'ஐந்து ஆண்டு திட்டங்கள்', category: 'economy', alternatives: [] },
  'ரிஜர்வ் பேங்க்': { correct: 'ரிஜர்வ் பேங்க்', category: 'economy', alternatives: ['இந்திய ரிஜர்வ் பேங்க்'] },
  'ஜிஎஸ்டி': { correct: 'ஜிஎஸ்டி', category: 'economy', alternatives: ['GST', 'சேவை வரி'] },
  'டி.என்.பி.எஸ்.சி': { correct: 'டி.என்.பி.எஸ்.சி', category: 'tnpsc', alternatives: ['TNPSC', 'தமிழ்நாடு ஒழrir சேவை ஆய்வு'] },
  'குரூப் 1': { correct: 'குரூப் 1', category: 'tnpsc', alternatives: ['Group 1'] },
  'குரூப் 2': { correct: 'குரூப் 2', category: 'tnpsc', alternatives: ['Group 2'] },
  'குரூப் 2A': { correct: 'குரூப் 2A', category: 'tnpsc', alternatives: ['Group 2A'] },
  'குரூப் 4': { correct: 'குரூப் 4', category: 'tnpsc', alternatives: ['Group 4'] },
  'விவேகத் திறன்': { correct: 'விவேகத் திறன்', category: 'aptitude', alternatives: ['மனநிலை திறன்'] },
  'கணிதத் திறன்': { correct: 'கணிதத் திறன்', category: 'aptitude', alternatives: ['எண் திறன்'] },
  'இலக்கணம்': { correct: 'இலக்கணம்', category: 'tamil_grammar', alternatives: [] },
  'சொல்லகராதி': { correct: 'சொல்லகராதி', category: 'tamil_vocabulary', alternatives: [] },
  'எழுதும் திறன்': { correct: 'எழுதும் திறன்', category: 'tamil_writing', alternatives: [] },
  'கலைச்சொற்கள்': { correct: 'கலைச்சொற்கள்', category: 'tamil_terms', alternatives: ['தொழில்நுட்பச் சொற்கள்'] },
  'வாசித்தல்': { correct: 'வாசித்தல்', category: 'tamil_comprehension', alternatives: [] },
  'மொழிபெயர்ப்பு': { correct: 'மொழிபெயர்ப்பு', category: 'tamil_translation', alternatives: [] },
  'இலக்கியம்': { correct: 'இலக்கியம்', category: 'tamil_literature', alternatives: [] },
  'திருக்குறள்': { correct: 'திருக்குறள்', category: 'tamil_literature', alternatives: [] },
  'சங்க இலக்கியம்': { correct: 'சங்க இலக்கியம்', category: 'tamil_literature', alternatives: [] },
};
"@

    $newContent = $before + $newDict + $after
    Set-Content -Path 'd:\moonzoro\TNPSC quiz\backend\src\services\tamilLanguageQualityService.ts' -Value $newContent -Encoding UTF8
    Write-Host "Fixed terminology dictionary!"
} else {
    Write-Host "Could not find dictionary bounds"
}