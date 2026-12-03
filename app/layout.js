import { Inter } from 'next/font/google';
import './globals.css';

// «Скло» (ui/glass/screens.md): один шрифт — Inter (рішення власника 03.12), ваги 400/500/600; 700 не використовуємо.
// --ff-ui і --ff-display вказують на той самий Inter, щоб старі імена токенів (--font-body / --font-display) працювали без змін.
const inter = Inter({ subsets: ['latin', 'cyrillic', 'cyrillic-ext'], weight: ['400', '500', '600'], display: 'swap', variable: '--ff-ui' });

export const metadata = { title: 'Мій помічник', manifest: '/manifest.json', icons: { icon: [{ url: '/icon.svg', type: 'image/svg+xml' }, { url: '/icon-192.png', sizes: '192x192', type: 'image/png' }], apple: '/apple-touch-icon.png' }, appleWebApp: { capable: true, title: 'Помічник', statusBarStyle: 'black-translucent' } };
// Без maximumScale: користувач має змогу збільшувати сторінку (WCAG 1.4.4). Поля вводу 16px+, тож iOS не зумить при фокусі.
// themeColor — база градієнта «Скло» для світлої й темної системної теми.
export const viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: [{ media: '(prefers-color-scheme: light)', color: '#E4DCFF' }, { media: '(prefers-color-scheme: dark)', color: '#141129' }] };
export default function RootLayout({ children }) {
  return (<html lang="uk" data-theme="auto" className={inter.variable}><body>{children}</body></html>);
}
