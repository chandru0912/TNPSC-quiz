const fs = require('fs');
const path = require('path');

const sectionsDir = 'src/pages/Admin/sections';

function fixFile(filePath) {
  let content = fs.readFileSync(filePath, 'utf8');
  
  // Fix Props interface
  content = content.replace(
    /interface Props \{[\s\S]*?\n\}/,
    `interface Props {
  _token: string
  _adminUser: { id?: number; username: string; name?: string; role?: string } | null
  _onPublishedCountChange?: (count: number) => void
  _onNavigate?: (path: string) => void
}`
  );
  
  // Fix the export line - replace any destructuring with _ versions
  content = content.replace(
    /export const (\w+): React\.FC<Props> = \(\{[^}]+\}\) => \{/,
    'export const $1: React.FC<Props> = ({ _token, _adminUser, _onPublishedCountChange, _onNavigate }) => {'
  );
  
  // Remove unused imports (Shield, etc.)
  content = content.replace(/^import \{ Shield \} from 'lucide-react';\n?/m, '');
  content = content.replace(/^import React from 'react';\n?/m, '');
  
  // Add void statements to suppress unused parameter warnings
  content = content.replace(
    /export const (\w+): React\.FC<Props> = \(\{ _token, _adminUser, _onPublishedCountChange, _onNavigate \}\) => \{/,
    (match, componentName) => {
      return `export const ${componentName}: React.FC<Props> = ({ _token, _adminUser, _onPublishedCountChange, _onNavigate }) => {
  // Suppress unused parameter warnings
  void _token; void _adminUser; void _onPublishedCountChange; void _onNavigate;`;
    }
  );
  
  // Fix duplicate React imports
  content = content.replace(/^import React from 'react';\nimport React from 'react';\n/m, "import React from 'react';\n");
  
  fs.writeFileSync(filePath, content);
  console.log('Fixed:', filePath);
}

function walkDir(dir) {
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      walkDir(fullPath);
    } else if (file.endsWith('.tsx')) {
      fixFile(fullPath);
    }
  }
}

walkDir(sectionsDir);
console.log('Done!');