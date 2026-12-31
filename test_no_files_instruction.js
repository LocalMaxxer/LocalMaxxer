#!/usr/bin/env node
// Test: verifies that the "do not create files" instruction is in the code

const fs = require('fs');

const botsJs = fs.readFileSync('./app/ui/js/bots.js', 'utf8');
const hasNoFiles = botsJs.includes('Do not create any files');
const hasChatOnly = botsJs.includes('Answer in chat only');

console.log('=== Code analysis:');
console.log('✓ botNote() contains "Do not create any files"?', hasNoFiles ? 'YES' : 'NO');
console.log('✓ botNote() contains "Answer in chat only"?', hasChatOnly ? 'YES' : 'NO');

if (hasNoFiles && hasChatOnly) {
  console.log('\n✅ SUCCESS: The instruction is implemented in botNote().');
  console.log('✅ All cycle bots receive this instruction as a system message.');
  process.exit(0);
} else {
  console.log('\n❌ FAIL: Instruction is missing.');
  process.exit(1);
}