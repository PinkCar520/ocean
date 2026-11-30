// Initial rules describe the intended host-independent boundary.
module.exports = {
  forbidden: [
    {
      name: 'core-cannot-import-host',
      severity: 'error',
      from: { path: '^packages/shared/core/' },
      to: { path: '^apps/' }
    },
    {
      name: 'contracts-cannot-import-runtime',
      severity: 'error',
      from: { path: '^packages/contracts/' },
      to: { path: '^(apps/|packages/(ui|shared|tools)/|agents/)' }
    },
    {
      name: 'ui-cannot-import-host',
      severity: 'error',
      from: { path: '^packages/ui/src/' },
      to: { path: '^apps/' }
    },
    {
      name: 'hosts-use-chat-public-entry',
      severity: 'error',
      from: { path: '^(apps/|agents/|packages/(?!ui/))' },
      to: { path: '^packages/ui/src/(components/ChatSession[.]tsx$|components/chat/(ChatMessageList|RunInteractionPanel)[.]tsx$|lib/(useChatSession|useChatInput|useIdentityChatHost|useRunInteractions|useMessageActions|run-interaction|display-messages|chat-host)[.]ts$)' }
    }
  ],
  options: {
    doNotFollow: { path: '(^|/)node_modules/' },
    exclude: { path: '(^|/)(node_modules|dist|build|out|\\.next|coverage)/' },
    tsPreCompilationDeps: true
  }
};
