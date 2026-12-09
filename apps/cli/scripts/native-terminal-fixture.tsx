import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, measureElement, useApp, type DOMElement } from 'ink';
import { renderTerminal } from '../src/ui/terminal/renderTerminal.js';
import { StatusBar } from '../src/ui/layout/StatusBar.js';
import { MessageInput } from '../src/ui/composer/MessageInput.js';

if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Native terminal required');
function Fixture() {
  const { exit } = useApp();
  const root = useRef<DOMElement>(null);
  const [height, setHeight] = useState(0);
  const [accepted, setAccepted] = useState('');
  useEffect(() => {
    if (root.current) {
      const next = measureElement(root.current).height;
      setHeight(previous => previous === next ? previous : next);
    }
  });
  return <Box ref={root} flexDirection="column">
    <StatusBar userId="tester" workspace="/workspace" model="deepseek" skills={[]} />
    {accepted && <Text>Accepted: {accepted}</Text>}
    <MessageInput isWaiting isThinking={false} frameHeight={height} onSubmit={setAccepted} onEmptyCtrlD={exit} />
  </Box>;
}
await (await renderTerminal(<Fixture />, { patchConsole: false })).waitUntilExit();
