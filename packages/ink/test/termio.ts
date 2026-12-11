import test from 'node:test';
import assert from 'node:assert/strict';
import {csi} from '../src/termio/ansi.js';
import * as dec from '../src/termio/dec.js';
import * as keyboard from '../src/termio/keyboard.js';

test('terminal private modes preserve wire sequences', () => {
	assert.equal(csi('2J'), '\u{1B}[2J');
	assert.equal(dec.showCursor, '\u{1B}[?25h');
	assert.equal(dec.hideCursor, '\u{1B}[?25l');
	assert.equal(dec.enableBracketedPaste, '\u{1B}[?2004h');
	assert.equal(dec.disableBracketedPaste, '\u{1B}[?2004l');
	assert.equal(dec.beginSynchronizedOutput, '\u{1B}[?2026h');
	assert.equal(dec.endSynchronizedOutput, '\u{1B}[?2026l');
	assert.equal(dec.enterAlternateScreen, '\u{1B}[?1049h');
	assert.equal(dec.exitAlternateScreen, '\u{1B}[?1049l');
});

test('Kitty negotiation and paste delimiters preserve wire sequences', () => {
	assert.equal(keyboard.queryKittyKeyboard, '\u{1B}[?u');
	assert.equal(keyboard.pushKittyKeyboard(17), '\u{1B}[>17u');
	assert.equal(keyboard.popKittyKeyboard, '\u{1B}[<u');
	assert.equal(keyboard.bracketedPasteStart, '\u{1B}[200~');
	assert.equal(keyboard.bracketedPasteEnd, '\u{1B}[201~');
});
