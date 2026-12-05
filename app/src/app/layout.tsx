import "./globals.css";
export const metadata = { title: "OTC Trading Assistant (SIMULATED)" };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
