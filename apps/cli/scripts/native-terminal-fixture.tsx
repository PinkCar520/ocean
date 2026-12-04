import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, measureElement, render, type DOMElement } from 'ink';
import { StatusBar } from '../src/ui/status-bar.js';
import { MessageInput } from '../src/ui/message-input.js';

if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Native terminal required');
function Fixture() {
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
    <MessageInput isWaiting isThinking={false} frameHeight={height} onSubmit={setAccepted} />
  </Box>;
}
await render(<Fixture />, { patchConsole: false }).waitUntilExit();
