import { Onest, Source_Serif_4 } from 'next/font/google';
import './globals.css';

// «Папір» (design-system/paper/tokens.md §2): текст — Onest 400/500/600, заголовки ≥20px — Source Serif 4 (оптичні розміри). Обидва з кирилицею.
const ui = Onest({ subsets: ['latin', 'cyrillic'], weight: ['400', '500', '600'], display: 'swap', variable: '--ff-ui' });
const display = Source_Serif_4({ subsets: ['latin', 'cyrillic'], axes: ['opsz'], display: 'swap', variable: '--ff-display' });

export const metadata = { title: 'Мій помічник', manifest: '/manifest.json', icons: { icon: [{ url: '/icon.svg', type: 'image/svg+xml' }, { url: '/icon-192.png', sizes: '192x192', type: 'image/png' }], apple: '/apple-touch-icon.png' }, appleWebApp: { capable: true, title: 'Помічник', statusBarStyle: 'black-translucent' } };
// Без maximumScale: користувач має змогу збільшувати сторінку (WCAG 1.4.4). Поля вводу 16px+, тож iOS не зумить при фокусі.
// themeColor — пара для світлої й темної системної теми (фон --bg «Папір»).
export const viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: [{ media: '(prefers-color-scheme: light)', color: '#F6F4EF' }, { media: '(prefers-color-scheme: dark)', color: '#161513' }] };
export default function RootLayout({ children }) {
  return (<html lang="uk" data-theme="auto" className={ui.variable + ' ' + display.variable}><body>{children}</body></html>);
}
