import type { Metadata } from 'next';
import '../index.css';

export const metadata: Metadata = {
  title: { default: 'Ocean — AI agent for work', template: '%s · Ocean' },
  description: 'Explore Ocean Code, the Ocean workspace, persistent conversations, Skills and MCP integrations. Discover the open-source agent platform.',
  applicationName: 'Ocean',
  icons: { icon: { url: '/favicon.svg?v=3', type: 'image/svg+xml', sizes: 'any' } },
  openGraph: {
    type: 'website',
    title: 'Ocean — AI agent for work',
    description: 'One Agent Core. Multiple Hosts. Persistent Sessions.',
  },
  robots: { index: true, follow: true },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
